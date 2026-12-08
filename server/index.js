import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { loadConfig } from "./config.js";
import { SecretBox, randomId, constantTimeEqual } from "./crypto.js";
import { Store } from "./store.js";
import { Engine, GATEWAYS, hasGateway } from "./engine.js";
import { Scheduler, isValidTimeZone, parseClock } from "./scheduler.js";
import { normalizeBaseUrl, CookieJar } from "./http.js";
import { normalizeTotpSecret } from "./totp.js";
import { GatewayError } from "./gateways/common.js";
import { NotificationService } from "./notifications.js";

const VERSION = "2.0.0";
const MAX_BODY = 64 * 1024;
const SESSION_COOKIE = "gc_session";
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".json": "application/json; charset=utf-8",
  ".woff2": "font/woff2",
};
const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; "
    + "connect-src 'self'; font-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
};

class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const bad = (message) => new HttpError(400, "BAD_REQUEST", message);

function send(res, status, body, headers = {}) {
  const payload = typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...headers,
  });
  res.end(payload);
}

async function readBody(req) {
  if (req.method === "GET" || req.method === "HEAD" || req.method === "DELETE") return {};
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw new HttpError(413, "TOO_LARGE", "请求体过大");
    chunks.push(chunk);
  }
  if (!size) return {};
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error();
    return parsed;
  } catch {
    throw bad("请求体必须是 JSON 对象");
  }
}

function text(value, max, label, { required = false } = {}) {
  if (value === undefined || value === null) {
    if (required) throw bad(`请填写${label}`);
    return undefined;
  }
  if (typeof value !== "string") throw bad(`${label}格式不正确`);
  const trimmed = value.trim();
  if (required && !trimmed) throw bad(`请填写${label}`);
  if (trimmed.length > max) throw bad(`${label}过长（最多 ${max} 个字符）`);
  return trimmed;
}

function tokenValue(value, label) {
  if (value === undefined || value === "") return undefined;
  if (value === null) return null;
  if (typeof value !== "string") throw bad(`${label}格式不正确`);
  const cleaned = value.trim().replace(/^(?:Authorization:\s*)?Bearer\s+/i, "").trim();
  if (!cleaned) return undefined;
  if (cleaned.length > 8192 || /\s/.test(cleaned)) throw bad(`${label}格式不正确`);
  return cleaned;
}

function parseCookies(header = "") {
  const out = {};
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index > 0) out[part.slice(0, index).trim()] = part.slice(index + 1).trim();
  }
  return out;
}

function hostName(hostHeader = "") {
  const value = hostHeader.toLowerCase();
  if (value.startsWith("[")) return value.slice(0, value.indexOf("]") + 1);
  return value.split(":")[0];
}

export function createApp(options = {}) {
  const config = options.config || loadConfig();
  const log = options.log || console;
  const box = SecretBox.load(config.dataDir, config.secretKey);
  const store = new Store(config.dataDir, box, { timezone: config.timezone });
  const notifications = new NotificationService({
    store, config, fetchImpl: options.fetchImpl, now: options.notificationNow, log,
  });
  const engine = new Engine({ store, config, fetchImpl: options.fetchImpl, log });
  const scheduler = new Scheduler({ engine, store, config, log });
  engine.scheduler = scheduler;
  engine.notifications = notifications;
  notifications.scheduler = scheduler;
  const sessions = new Set();
  const allowedHosts = new Set([...LOOPBACK, ...(process.env.ALLOWED_HOSTS || "").split(",").map((item) => item.trim().toLowerCase()).filter(Boolean)]);

  const authRequired = Boolean(config.adminPassword);
  const isAuthed = (req) => !authRequired || sessions.has(parseCookies(req.headers.cookie)[SESSION_COOKIE]);

  function meta(req) {
    return {
      version: VERSION,
      now: new Date().toISOString(),
      timezone: store.settings.timezone,
      authRequired,
      authed: isAuthed(req),
      renewAheadMinutes: config.renewAheadMinutes,
    };
  }

  function siteView(site) {
    return {
      id: site.id, gateway: site.gateway, name: site.name, baseUrl: site.baseUrl,
      createdAt: site.createdAt, info: site.info || {},
    };
  }

  function fullState(req) {
    return {
      meta: meta(req),
      settings: { ...store.settings },
      sites: store.sites.map(siteView),
      accounts: store.accounts.map((account) => engine.view(account)),
      activity: store.state.activity.slice(0, 60),
      batch: engine.batch,
    };
  }

  async function probe(gateway, baseUrl) {
    const site = { baseUrl, info: {} };
    const ctx = {
      site, timeoutMs: config.requestTimeoutMs, fetch: options.fetchImpl || globalThis.fetch,
      session: { cookies: new CookieJar() }, creds: {},
    };
    const order = gateway === "auto" ? ["sub2api", "newapi"] : [gateway];
    let lastError = null;
    for (const id of order) {
      try {
        const result = await GATEWAYS[id].probe(ctx);
        return { gateway: id, baseUrl, name: result.name || new URL(baseUrl).hostname, info: result.info };
      } catch (error) {
        lastError = error;
      }
    }
    if (gateway === "auto") throw new HttpError(422, "PROBE_FAILED", "无法识别站点类型：既不像 Sub2API 也不像 New API");
    throw new HttpError(422, "PROBE_FAILED", lastError?.message || "站点检测失败");
  }

  function applyAccountInput(account, body, options) {
    const draft = structuredClone(account);
    const changes = applyAccountDraft(draft, body, options);
    Object.assign(account, draft);
    if (changes.identityChanged) engine.pending.delete(account.id);
    return changes;
  }

  /** Validate the complete edit on detached state before touching a live account. */
  function applyAccountDraft(account, body, { creating }) {
    const site = store.site(account.siteId);
    const previousSecrets = store.secrets(account);
    const previousAuthMode = account.authMode || "password";
    const previousEnabled = account.enabled !== false;
    const previousSchedule = { enabled: account.schedule?.enabled === true, time: account.schedule?.time || "08:00", jitter: account.schedule?.jitter || 0 };
    const label = text(body.label, 40, "备注");
    if (label !== undefined) account.label = label;
    if (body.enabled !== undefined) account.enabled = body.enabled !== false;
    if (body.authMode !== undefined) {
      if (!["password", "token"].includes(body.authMode)) throw bad("凭证方式不正确");
      account.authMode = body.authMode;
    }
    account.authMode ||= "password";
    let identityChanged = account.authMode !== previousAuthMode;
    let verificationChanged = identityChanged;
    const username = text(body.username, 254, site?.gateway === "sub2api" ? "邮箱" : "用户名");
    if (username !== undefined && username !== account.username) {
      account.username = username;
      identityChanged = true;
      verificationChanged = true;
    }
    if (body.userId !== undefined && body.userId !== null && body.userId !== "") {
      const userId = String(body.userId).trim();
      if (!/^\d{1,20}$/.test(userId)) throw bad("用户 ID 应为数字");
      if (userId !== account.userId) {
        identityChanged = true;
        verificationChanged = true;
      }
      account.userId = userId;
    }
    const patch = {};
    if (body.password === null) patch.password = null;
    else if (typeof body.password === "string" && body.password !== "") {
      if (body.password.length > 1024) throw bad("密码过长");
      patch.password = body.password;
    }
    if (patch.password !== undefined && (patch.password || "") !== (previousSecrets.password || "")) {
      identityChanged = true;
      verificationChanged = true;
    }
    if (body.totp === null) patch.totp = null;
    else if (typeof body.totp === "string" && body.totp.trim()) {
      try {
        patch.totp = normalizeTotpSecret(body.totp);
      } catch (error) {
        throw bad(error.message);
      }
    }
    if (patch.totp !== undefined && (patch.totp || "") !== (previousSecrets.totp || "")) verificationChanged = true;
    const access = tokenValue(body.accessToken, site?.gateway === "newapi" ? "系统访问令牌" : "Access Token");
    const refresh = tokenValue(body.refreshToken, "Refresh Token");
    if (access !== undefined) patch.accessToken = access;
    if (refresh !== undefined) patch.refreshToken = refresh;
    if (access !== undefined && (access || "") !== (previousSecrets.accessToken || "")) {
      identityChanged = true;
      verificationChanged = true;
    }
    // A null refreshToken explicitly clears only that field. A non-empty replacement
    // starts a new identity boundary; an omitted/empty value preserves the pair.
    if (refresh !== undefined && (refresh || "") !== (previousSecrets.refreshToken || "")) {
      verificationChanged = true;
      if (refresh) identityChanged = true;
    }
    if (body.schedule !== undefined) {
      if (!body.schedule || typeof body.schedule !== "object" || Array.isArray(body.schedule)) throw bad("签到计划格式不正确");
      const schedule = { ...(account.schedule || { enabled: false, time: "08:00", jitter: 0 }) };
      if (body.schedule.enabled !== undefined) schedule.enabled = body.schedule.enabled === true;
      if (body.schedule.time !== undefined) {
        if (!parseClock(body.schedule.time)) throw bad("签到时间格式应为 HH:MM");
        schedule.time = body.schedule.time;
      }
      if (body.schedule.jitter !== undefined) {
        const jitter = Number(body.schedule.jitter);
        if (!Number.isInteger(jitter) || jitter < 0 || jitter > 120) throw bad("随机延后应为 0–120 分钟");
        schedule.jitter = jitter;
      }
      account.schedule = schedule;
    }
    account.schedule ||= { enabled: false, time: "08:00", jitter: 0 };
    if (identityChanged && !creating) {
      // A new identity must not inherit another account's refresh chain or grant.
      store.setSecrets(account, {
        cookies: null,
        ...(access === undefined ? { accessToken: null } : {}),
        ...(refresh === undefined ? { refreshToken: null } : {}),
        sessionId: null,
      });
      account.session = { expiresAt: null, issuedAt: null, sessionId: "" };
      account.identity = null;
      account.status = null;
      account.statusAt = null;
      account.attention = null;
      account.attentionAt = null;
      account.needCode = false;
      // The validated draft is assigned onto the live object; deletion would not apply.
      account.mark = null;
    }
    store.setSecrets(account, patch);
    if (account.authMode === "password" && creating) {
      if (!account.username) throw bad(site?.gateway === "sub2api" ? "请填写邮箱" : "请填写用户名");
      if (!patch.password) throw bad("请填写密码");
    }
    if (account.authMode === "token") {
      const hasAccess = store.hasSecret(account, "accessToken");
      if (site?.gateway === "newapi") {
        if (!hasAccess) throw bad("请填写系统访问令牌");
        if (!account.userId) throw bad("请填写用户 ID（个人设置页可以看到）");
      } else if (!hasAccess && !store.hasSecret(account, "refreshToken")) {
        throw bad("请至少填写 Access Token 或 Refresh Token");
      }
    }
    const nextSchedule = { enabled: account.schedule?.enabled === true, time: account.schedule?.time || "08:00", jitter: account.schedule?.jitter || 0 };
    const accountEnabledChanged = body.enabled !== undefined && previousEnabled !== (account.enabled !== false);
    const scheduleChanged = accountEnabledChanged || (body.schedule !== undefined
      && (previousSchedule.enabled !== nextSchedule.enabled
        || previousSchedule.time !== nextSchedule.time
        || previousSchedule.jitter !== nextSchedule.jitter));
    return { identityChanged: identityChanged && !creating, verificationChanged: verificationChanged && !creating, scheduleChanged };
  }

  const routes = [
    ["GET", /^\/api\/health$/, () => ({ ok: true, version: VERSION })],
    ["POST", /^\/api\/auth\/login$/, async (req, res, body) => {
      if (!authRequired) return { ok: true };
      if (typeof body.password !== "string" || !constantTimeEqual(body.password, config.adminPassword)) {
        await new Promise((resolve) => setTimeout(resolve, 600));
        throw new HttpError(401, "BAD_PASSWORD", "管理密码不正确");
      }
      const token = crypto.randomBytes(24).toString("base64url");
      sessions.add(token);
      res.setHeader("Set-Cookie", `${SESSION_COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=2592000`);
      return { ok: true };
    }, { open: true }],
    ["POST", /^\/api\/auth\/logout$/, (req, res) => {
      sessions.delete(parseCookies(req.headers.cookie)[SESSION_COOKIE]);
      res.setHeader("Set-Cookie", `${SESSION_COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`);
      return { ok: true };
    }, { open: true }],
    ["GET", /^\/api\/state$/, (req) => (isAuthed(req) ? fullState(req) : { meta: meta(req) }), { open: true }],
    ["PUT", /^\/api\/settings$/, async (req, res, body) => {
      if (body.timezone !== undefined) {
        if (typeof body.timezone !== "string" || !isValidTimeZone(body.timezone)) throw bad("时区无效");
        store.settings.timezone = body.timezone;
        scheduler.rescheduleAll({ save: false });
      }
      await store.save();
      return { settings: { ...store.settings } };
    }],
    ["GET", /^\/api\/notifications$/, () => notifications.view()],
    ["PUT", /^\/api\/notifications$/, async (req, res, body) => {
      try {
        return await notifications.update(body);
      } catch (error) {
        if (error instanceof TypeError) throw bad(error.message);
        throw error;
      }
    }],
    ["POST", /^\/api\/notifications\/test$/, async (req, res, body) => {
      try {
        return await notifications.test(body.channel);
      } catch (error) {
        if (error instanceof TypeError) throw bad(error.message);
        throw error;
      }
    }],
    ["POST", /^\/api\/sites\/probe$/, async (req, res, body) => {
      const gateway = body.gateway === "auto" ? "auto" : body.gateway;
      if (gateway !== "auto" && !hasGateway(gateway)) throw bad("网关类型不正确");
      let baseUrl;
      try {
        baseUrl = normalizeBaseUrl(body.baseUrl);
      } catch (error) {
        throw bad(error.message);
      }
      return probe(gateway, baseUrl);
    }],
    ["POST", /^\/api\/sites$/, async (req, res, body) => {
      if (!hasGateway(body.gateway)) throw bad("网关类型不正确");
      let baseUrl;
      try {
        baseUrl = normalizeBaseUrl(body.baseUrl);
      } catch (error) {
        throw bad(error.message);
      }
      if (store.sites.some((site) => site.gateway === body.gateway && site.baseUrl === baseUrl)) {
        throw new HttpError(409, "DUPLICATE", "这个站点已经添加过了");
      }
      if (body.loginCheckin !== undefined) {
        if (body.gateway !== "newapi") throw bad("只有 New API 站点支持「登录即签到」");
        if (typeof body.loginCheckin !== "boolean") throw bad("「登录即签到」取值不正确");
      }
      let detected = { name: "", info: {} };
      try {
        detected = await probe(body.gateway, baseUrl);
      } catch (error) {
        if (body.force !== true) throw error;
      }
      if (body.loginCheckin !== undefined) {
        detected.info = { ...(detected.info || {}), loginCheckin: body.loginCheckin };
      }
      const site = {
        id: randomId("site"),
        gateway: body.gateway,
        name: text(body.name, 40, "站点名称") || detected.name || new URL(baseUrl).hostname,
        baseUrl,
        info: detected.info || {},
        createdAt: new Date().toISOString(),
      };
      store.sites.push(site);
      await store.save();
      return { site: siteView(site) };
    }],
    ["PUT", /^\/api\/sites\/([\w-]+)$/, async (req, res, body, [, id]) => {
      const site = store.site(id);
      if (!site) throw new HttpError(404, "NOT_FOUND", "站点不存在");
      const name = text(body.name, 40, "站点名称");
      if (name) site.name = name;
      if (body.baseUrl !== undefined) {
        try {
          site.baseUrl = normalizeBaseUrl(body.baseUrl);
        } catch (error) {
          throw bad(error.message);
        }
      }
      if (body.loginCheckin !== undefined) {
        if (site.gateway !== "newapi") throw bad("只有 New API 站点支持「登录即签到」");
        if (typeof body.loginCheckin !== "boolean") throw bad("「登录即签到」取值不正确");
        site.info = { ...(site.info || {}), loginCheckin: body.loginCheckin };
      }
      if (body.reprobe === true) {
        const detected = await probe(site.gateway, site.baseUrl).catch(() => null);
        if (detected) {
          // Keep an explicit login-as-check-in choice made in the site dialog.
          const chosen = site.info?.loginCheckin;
          site.info = { ...detected.info, ...(chosen !== undefined ? { loginCheckin: chosen } : {}) };
        }
      }
      await store.save();
      return { site: siteView(site) };
    }],
    ["DELETE", /^\/api\/sites\/([\w-]+)$/, async (req, res, body, [, id]) => {
      if (!store.site(id)) throw new HttpError(404, "NOT_FOUND", "站点不存在");
      store.state.sites = store.sites.filter((site) => site.id !== id);
      store.state.accounts = store.accounts.filter((account) => account.siteId !== id);
      await store.save();
      return { ok: true };
    }],
    ["POST", /^\/api\/accounts$/, async (req, res, body) => {
      const site = store.site(body.siteId);
      if (!site) throw bad("请选择站点");
      const account = {
        id: randomId("acct"),
        siteId: site.id,
        createdAt: new Date().toISOString(),
        enabled: true,
        username: "",
        userId: "",
        secrets: {},
        history: [],
      };
      applyAccountInput(account, body, { creating: true });
      store.accounts.push(account);
      scheduler.reschedule(account, { save: false });
      await store.save();
      const verify = body.verify === false ? null : await engine.verify(account.id);
      return { account: engine.view(account), verify };
    }],
    ["PUT", /^\/api\/accounts\/([\w-]+)$/, async (req, res, body, [, id]) => {
      const { account, verify } = await engine.exclusive(id, async () => {
        const account = store.account(id);
        if (!account) throw new HttpError(404, "NOT_FOUND", "账号不存在");
        const changes = applyAccountInput(account, body, { creating: false });
        if (changes.scheduleChanged) scheduler.reschedule(account, { save: false });
        await store.save();
        const verify = body.verify === true || (body.verify !== false && changes.verificationChanged) ? await engine.verifyUnlocked(account.id) : null;
        return { account, verify };
      });
      return { account: engine.view(account), verify };
    }],
    ["DELETE", /^\/api\/accounts\/([\w-]+)$/, async (req, res, body, [, id]) => {
      if (!store.account(id)) throw new HttpError(404, "NOT_FOUND", "账号不存在");
      store.state.accounts = store.accounts.filter((account) => account.id !== id);
      engine.pending.delete(id);
      await store.save();
      return { ok: true };
    }],
    ["POST", /^\/api\/accounts\/([\w-]+)\/status$/, async (req, res, body, [, id]) => {
      if (!store.account(id)) throw new HttpError(404, "NOT_FOUND", "账号不存在");
      let ok = true;
      let message = "状态已更新";
      await engine.status(id).catch((error) => {
        ok = false;
        message = error.message;
      });
      return { account: engine.view(store.account(id)), ok, message };
    }],
    ["POST", /^\/api\/accounts\/([\w-]+)\/checkin$/, async (req, res, body, [, id]) => {
      if (!store.account(id)) throw new HttpError(404, "NOT_FOUND", "账号不存在");
      return { account: engine.view(await engine.checkin(id, "manual")) };
    }],
    ["POST", /^\/api\/accounts\/([\w-]+)\/login$/, async (req, res, body, [, id]) => {
      if (!store.account(id)) throw new HttpError(404, "NOT_FOUND", "账号不存在");
      const code = typeof body.code === "string" ? body.code.trim() : "";
      if (code && !/^\d{6,8}$/.test(code)) throw bad("验证码应为 6–8 位数字");
      let message = "登录成功";
      let ok = true;
      await engine.login(id, { code }).catch((error) => {
        ok = false;
        message = error.message;
      });
      return { account: engine.view(store.account(id)), ok, message };
    }],
    ["POST", /^\/api\/accounts\/([\w-]+)\/refresh$/, async (req, res, body, [, id]) => {
      if (!store.account(id)) throw new HttpError(404, "NOT_FOUND", "账号不存在");
      let message = "凭证已续期";
      let ok = true;
      await engine.renew(id).catch((error) => {
        ok = false;
        message = error.message;
      });
      return { account: engine.view(store.account(id)), ok, message };
    }],
    ["POST", /^\/api\/checkin-all$/, (req, res) => {
      res.statusCode = 202;
      return { batch: engine.checkinAll() };
    }],
  ];

  function serveStatic(req, res, pathname) {
    const indexFile = path.join(config.webDir, "index.html");
    if (!fs.existsSync(indexFile)) {
      return send(res, 503, "<!doctype html><meta charset=utf-8><title>网关签到</title>"
        + "<p style='font:16px system-ui;padding:2rem'>前端尚未构建：请先运行 <code>npm run build</code>，或使用 Docker 镜像。</p>",
      { "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'" });
    }
    const webRoot = fs.realpathSync(config.webDir);
    const contained = (target) => {
      const relative = path.relative(webRoot, target);
      return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
    };
    let file = path.normalize(path.join(webRoot, decodeURIComponent(pathname)));
    if (!contained(file) || (fs.existsSync(file) && !contained(fs.realpathSync(file)))) {
      return send(res, 403, { error: { code: "FORBIDDEN", message: "禁止访问" } });
    }
    if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = indexFile;
    const ext = path.extname(file);
    const immutable = file.includes(`${path.sep}assets${path.sep}`);
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      "Content-Type": MIME[ext] || "application/octet-stream",
      "Cache-Control": immutable ? "public, max-age=31536000, immutable" : "no-cache",
    });
    if (req.method === "HEAD") return res.end();
    return fs.createReadStream(file).pipe(res);
  }

  async function handle(req, res) {
    const host = hostName(req.headers.host);
    if (!authRequired && !allowedHosts.has(host)) {
      return send(res, 403, { error: { code: "HOST_FORBIDDEN", message: "未设置 ADMIN_PASSWORD 时只允许通过 localhost / 127.0.0.1 访问" } });
    }
    const url = new URL(req.url, "http://local");
    if (!url.pathname.startsWith("/api/")) {
      if (req.method !== "GET" && req.method !== "HEAD") return send(res, 405, { error: { code: "METHOD", message: "不支持的请求方法" } });
      return serveStatic(req, res, url.pathname);
    }
    const origin = req.headers.origin;
    if (origin && req.method !== "GET") {
      let originHost = "";
      try {
        originHost = new URL(origin).host.toLowerCase();
      } catch {
        originHost = "";
      }
      if (originHost !== String(req.headers.host || "").toLowerCase()) {
        return send(res, 403, { error: { code: "ORIGIN_FORBIDDEN", message: "跨站请求被拒绝" } });
      }
    }
    for (const [method, pattern, handler, opts = {}] of routes) {
      const match = pattern.exec(url.pathname);
      if (!match) continue;
      if (req.method !== method) continue;
      try {
        if (!opts.open && !isAuthed(req)) throw new HttpError(401, "AUTH_REQUIRED", "请先输入管理密码");
        const body = await readBody(req);
        const result = await handler(req, res, body, match);
        return send(res, res.statusCode && res.statusCode !== 200 ? res.statusCode : 200, result);
      } catch (error) {
        if (error instanceof HttpError) return send(res, error.status, { error: { code: error.code, message: error.message } });
        if (error instanceof GatewayError) {
          const status = error.kind === "missing" ? 404 : error.kind === "transient" ? 503 : 422;
          return send(res, status, { error: { code: error.kind.toUpperCase(), message: error.message } });
        }
        log.error(`[api] ${req.method} ${url.pathname}: ${error.stack || error.message}`);
        return send(res, 500, { error: { code: "INTERNAL", message: "服务器内部错误" } });
      }
    }
    return send(res, 404, { error: { code: "NOT_FOUND", message: "接口不存在" } });
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((error) => {
      log.error(`[http] ${error.stack || error.message}`);
      if (!res.headersSent) send(res, 500, { error: { code: "INTERNAL", message: "服务器内部错误" } });
    });
  });

  return { server, store, engine, scheduler, notifications, config };
}

async function main() {
  const app = createApp();
  const { server, scheduler, config, store } = app;
  if (!LOOPBACK.has(config.host) && !config.adminPassword) {
    console.warn("[warn] HOST 不是本机地址且未设置 ADMIN_PASSWORD：只有 Host 为 localhost/127.0.0.1 的请求会被接受。");
  }
  server.listen(config.port, config.host, () => {
    console.log(`网关签到 v${VERSION}  http://${LOOPBACK.has(config.host) ? config.host : "127.0.0.1"}:${config.port}`);
    console.log(`数据目录 ${config.dataDir} · ${store.sites.length} 个站点 · ${store.accounts.length} 个账号 · 时区 ${store.settings.timezone}`);
  });
  scheduler.start();
  const shutdown = () => {
    scheduler.stop();
    server.close(() => store.save().then(() => process.exit(0), (error) => {
      console.error(`[shutdown] ${error.message}`);
      process.exit(1);
    }));
    setTimeout(() => process.exit(0), 3000).unref();
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
