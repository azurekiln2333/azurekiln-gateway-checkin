import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { loadConfig } from "./config.js";
import { SecretBox, randomId, constantTimeEqual } from "./crypto.js";
import { Store } from "./store.js";
import { Engine, GATEWAYS } from "./engine.js";
import { Scheduler, isValidTimeZone, parseClock } from "./scheduler.js";
import { normalizeBaseUrl, CookieJar } from "./http.js";
import { normalizeTotpSecret } from "./totp.js";
import { GatewayError } from "./gateways/common.js";

const VERSION = "2.0.0";
const MAX_BODY = 64 * 1024;
const MAX_IMPORT_BODY = 4 * 1024 * 1024;
const MAX_TRANSFER_ACCOUNTS = 1000;
const MAX_IMPORT_BYTES = 2 * 1024 * 1024;
const EXPORT_FORMAT = "gateway-checkin-accounts";
const EXPORT_VERSION = 2;
const CHATFLOWS_SITE = "https://ai.chatflowsai.com";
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

/** Optional one-shot Turnstile response; never stored, forwarded once. */
function turnstileValue(value) {
  if (value === undefined || value === null || value === "") return "";
  if (typeof value !== "string") throw bad("人机验证结果格式不正确");
  const cleaned = value.trim();
  if (!cleaned) return "";
  if (cleaned.length > 4096 || /\s/.test(cleaned) || /[\u0000-\u001f\u007f]/.test(cleaned)) {
    throw bad("人机验证结果格式不正确");
  }
  return cleaned;
}

/**
 * Turnstile answers are forwarded for every auth mode. The New API check-in
 * middleware (`middleware/turnstile-check.go`) guards check-in too, so a token
 * account provably still needs the one-shot result; refusing it here would
 * remove a capability the previous page had.
 */
function actionTurnstile(body) {
  return turnstileValue(body.turnstile);
}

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

async function readBody(req, limit = MAX_BODY) {
  if (req.method === "GET" || req.method === "HEAD" || req.method === "DELETE") return {};
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new HttpError(413, "TOO_LARGE", "请求体过大");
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
  const engine = new Engine({ store, config, fetchImpl: options.fetchImpl, log });
  const scheduler = new Scheduler({ engine, store, config, log });
  engine.scheduler = scheduler;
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

  function applyAccountInput(account, body, { creating }) {
    const site = store.site(account.siteId);
    const label = text(body.label, 40, "备注");
    if (label !== undefined) account.label = label;
    if (body.enabled !== undefined) account.enabled = body.enabled !== false;
    if (body.authMode !== undefined) {
      if (!["password", "token"].includes(body.authMode)) throw bad("凭证方式不正确");
      account.authMode = body.authMode;
    }
    account.authMode ||= "password";
    let credentialsChanged = false;
    const username = text(body.username, 254, site?.gateway === "sub2api" ? "邮箱" : "用户名");
    if (username !== undefined && username !== account.username) {
      account.username = username;
      credentialsChanged = true;
    }
    if (body.userId !== undefined && body.userId !== null && body.userId !== "") {
      const userId = String(body.userId).trim();
      if (!/^\d{1,20}$/.test(userId)) throw bad("用户 ID 应为数字");
      if (userId !== account.userId) credentialsChanged = true;
      account.userId = userId;
    }
    const patch = {};
    if (body.password === null) patch.password = null;
    else if (typeof body.password === "string" && body.password !== "") {
      if (body.password.length > 1024) throw bad("密码过长");
      patch.password = body.password;
      credentialsChanged = true;
    }
    if (body.totp === null) patch.totp = null;
    else if (typeof body.totp === "string" && body.totp.trim()) {
      try {
        patch.totp = normalizeTotpSecret(body.totp);
      } catch (error) {
        throw bad(error.message);
      }
    }
    const access = tokenValue(body.accessToken, site?.gateway === "newapi" ? "系统访问令牌" : "Access Token");
    const refresh = tokenValue(body.refreshToken, "Refresh Token");
    if (access !== undefined) {
      patch.accessToken = access;
      credentialsChanged = true;
    }
    if (refresh !== undefined) patch.refreshToken = refresh;
    if (body.schedule !== undefined) {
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
    if (credentialsChanged && !creating) {
      // New credentials invalidate the old session; the next call logs in fresh.
      store.setSecrets(account, { cookies: null, ...(access === undefined ? { accessToken: null } : {}) });
      account.session = { ...(account.session || {}), expiresAt: null, sessionId: "" };
      account.identity = null;
      account.status = null;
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
  }

  /** A throwaway account used only by the one-off preview / check-in endpoints. */
  function ephemeralAccount(site) {
    return {
      id: `preview_${randomId("acct")}`,
      siteId: site.id,
      createdAt: new Date().toISOString(),
      enabled: true,
      username: "",
      userId: "",
      secrets: {},
      history: [],
    };
  }

  /** Public shape shared by the one-off endpoints; never includes secrets. */
  function previewView(account, ok, message) {
    return {
      status: account.status || null,
      needCode: Boolean(account.needCode),
      needTurnstile: Boolean(account.needTurnstile),
      turnstileKind: account.turnstileKind || null,
      ok,
      message,
    };
  }

  // ---------------------------------------------------------------------------
  // Import / export of the portable account document (legacy v2 compatible)
  // ---------------------------------------------------------------------------

  function transferAccount(account) {
    const site = store.site(account.siteId);
    const secrets = store.secrets(account);
    const entry = {
      provider: site?.gateway === "newapi" ? "newapi" : "chatflows",
      site: site?.baseUrl || "",
      // Prefer the upstream-verified account ID; the local id is only a fallback
      // for an account that was never verified.
      id: String(account.identity?.userId || account.userId || account.id),
      name: account.label || "",
      email: account.identity?.email || "",
    };
    if (entry.provider === "newapi") {
      entry.username = account.username || account.identity?.username || "";
      entry.password = secrets.password;
    } else {
      entry.token = secrets.accessToken;
      if (secrets.refreshToken) entry.refresh_token = secrets.refreshToken;
    }
    return entry;
  }

  /** UTF-8 byte length of the import text, bounded so a large file is refused early. */
  function utf8Length(text) {
    let bytes = 0;
    for (let index = 0; index < text.length; index += 1) {
      const code = text.charCodeAt(index);
      if (code < 0x80) bytes += 1;
      else if (code < 0x800) bytes += 2;
      else if (code >= 0xd800 && code <= 0xdbff && index + 1 < text.length
        && text.charCodeAt(index + 1) >= 0xdc00 && text.charCodeAt(index + 1) <= 0xdfff) {
        bytes += 4;
        index += 1;
      } else bytes += 3;
      if (bytes > MAX_IMPORT_BYTES) return bytes;
    }
    return bytes;
  }

  function transferText(value, label, max, { required = false } = {}) {
    if (typeof value !== "string") throw bad(`${label}格式不正确`);
    if (value.length > max) throw bad(`${label}过长（最多 ${max} 个字符）`);
    if (required && !value.trim()) throw bad(`请填写${label}`);
    return value;
  }

  function transferSecret(value, label) {
    if (typeof value !== "string" || !value) throw bad(`${label}格式不正确`);
    if (value.length > 8192 || /\s/.test(value)) throw bad(`${label}格式不正确`);
    return value;
  }

  /** Normalize one legacy record; only the documented fields survive. */
  function transferEntry(raw, index) {
    const prefix = `导入文件第 ${index + 1} 个账号`;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw bad(`${prefix}格式不正确`);
    if (raw.provider !== "chatflows" && raw.provider !== "newapi") {
      throw bad(`${prefix}的提供方不受支持（只支持 chatflows 与 newapi）`);
    }
    let baseUrl;
    try {
      // The legacy `chatflows` provider is the Sub2API gateway; its canonical
      // site is chatflowsai, used when a record omits `site`. Explicit sites
      // (gogo, omniai, ...) stay as given so exports round-trip.
      const site = raw.site === undefined || raw.site === null || raw.site === "" ? null : raw.site;
      if (!site) {
        if (raw.provider !== "chatflows") throw new TypeError("缺少站点地址");
        baseUrl = CHATFLOWS_SITE;
      } else {
        baseUrl = normalizeBaseUrl(site);
      }
    } catch (error) {
      throw bad(`${prefix}的站点无效：${error.message}`);
    }
    const id = typeof raw.id === "number" ? String(raw.id) : raw.id;
    // Legacy exports use the upstream numeric ID. Local ids are accepted too so
    // our own export round-trips for an account that was never verified.
    if (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(id) || id === "0") {
      throw bad(`${prefix}的账号 ID 格式不正确`);
    }
    const entry = {
      provider: raw.provider,
      baseUrl,
      userId: id,
      label: transferText(raw.name ?? "", "账号备注", 40),
      email: transferText(raw.email ?? "", "账号邮箱", 254),
    };
    if (raw.provider === "newapi") {
      entry.username = transferText(raw.username, "账号用户名", 254, { required: true });
      entry.password = transferSecret(raw.password, "账号密码");
      if (!entry.username.trim()) throw bad(`${prefix}缺少用户名`);
    } else {
      entry.accessToken = transferSecret(raw.token, "访问令牌");
      entry.refreshToken = raw.refresh_token === undefined || raw.refresh_token === null || raw.refresh_token === ""
        ? "" : transferSecret(raw.refresh_token, "刷新令牌");
    }
    return entry;
  }

  /** Validate the whole document; nothing is written before this succeeds. */
  function parseTransfer(body) {
    if (typeof body.file !== "string") throw bad("导入内容必须是 JSON 字符串");
    if (utf8Length(body.file) > MAX_IMPORT_BYTES) throw bad("导入文件超过 2 MiB 上限，未导入任何账号");
    let document;
    try {
      document = JSON.parse(body.file);
    } catch {
      throw bad("导入文件不是有效的 JSON，未导入任何账号");
    }
    if (!document || typeof document !== "object" || Array.isArray(document)) {
      throw bad("导入文件结构无效，未导入任何账号");
    }
    if (document.format !== EXPORT_FORMAT) {
      throw bad(`导入文件格式不受支持（需要 format "${EXPORT_FORMAT}"），未导入任何账号`);
    }
    if (document.version !== EXPORT_VERSION) {
      throw bad(`导入文件版本不受支持（需要 version ${EXPORT_VERSION}），未导入任何账号`);
    }
    if (!Array.isArray(document.accounts)) throw bad("导入文件缺少账号数组，未导入任何账号");
    if (document.accounts.length > MAX_TRANSFER_ACCOUNTS) {
      throw bad(`导入文件不能超过 ${MAX_TRANSFER_ACCOUNTS} 个账号，未导入任何账号`);
    }
    const entries = document.accounts.map((raw, index) => {
      try {
        return transferEntry(raw, index);
      } catch (error) {
        if (error instanceof HttpError) throw bad(`${error.message}，未导入任何账号`);
        throw error;
      }
    });
    const seen = new Set();
    for (const entry of entries) {
      const identity = JSON.stringify([entry.provider, entry.baseUrl, entry.userId]);
      if (seen.has(identity)) throw bad("导入文件包含重复的账号身份（提供方 + 站点 + ID），未导入任何账号");
      seen.add(identity);
    }
    return entries;
  }

  /**
   * Apply the validated import in memory, then persist once. Sites are created
   * on demand; duplicates are matched by site plus username / user ID.
   */
  async function applyTransfer(entries, policy) {
    const sites = [...store.sites];
    const accounts = [...store.accounts];
    const now = new Date().toISOString();
    const findSite = (gateway, baseUrl) => sites.find((site) => site.gateway === gateway && site.baseUrl === baseUrl) || null;
    const ensureSite = (gateway, baseUrl) => {
      const existing = findSite(gateway, baseUrl);
      if (existing) return existing;
      const site = {
        id: randomId("site"), gateway, baseUrl,
        name: new URL(baseUrl).hostname.slice(0, 40), info: {}, createdAt: now,
      };
      sites.push(site);
      return site;
    };
    /** Duplicate identity: gateway + base URL + username / user ID. */
    const identityOf = (siteId, username, userId) => {
      const site = sites.find((item) => item.id === siteId);
      const key = site?.gateway === "newapi" ? (username || userId) : userId;
      return JSON.stringify([site?.gateway || "", site?.baseUrl || "", String(key || "")]);
    };
    let added = 0;
    let updated = 0;
    let skipped = 0;
    for (const entry of entries) {
      const gateway = entry.provider === "newapi" ? "newapi" : "sub2api";
      const site = findSite(gateway, entry.baseUrl);
      const username = gateway === "newapi" ? entry.username : entry.email;
      const identity = entry.email || entry.username
        ? { userId: entry.userId, email: entry.email, username: entry.username || "" }
        : null;
      const key = identityOf(site?.id || "", username, entry.userId);
      // Compare without creating a site so a skipped duplicate leaves no trace.
      const position = accounts.findIndex((account) => identityOf(account.siteId, account.username, account.userId) === key);
      if (position >= 0) {
        if (policy !== "replace") {
          skipped += 1;
          continue;
        }
        // Clone instead of mutating in place: a later failure must not leave the
        // live state half-updated.
        const replaced = {
          ...accounts[position],
          label: entry.label,
          enabled: true,
          authMode: gateway === "newapi" ? "password" : "token",
          username,
          userId: entry.userId,
          identity,
          secrets: {},
          session: { expiresAt: null, issuedAt: null, sessionId: "", lastRefreshAt: null, lastLoginAt: null },
          status: null,
          attention: null,
          needCode: false,
          needTurnstile: false,
          turnstileKind: null,
        };
        sealTransferSecrets(replaced, entry);
        accounts.splice(position, 1, replaced);
        updated += 1;
        continue;
      }
      if (accounts.length >= MAX_TRANSFER_ACCOUNTS) throw bad(`账号数量不能超过 ${MAX_TRANSFER_ACCOUNTS} 个`);
      const created = ensureSite(gateway, entry.baseUrl);
      const incoming = {
        id: randomId("acct"),
        siteId: created.id,
        createdAt: now,
        enabled: true,
        label: entry.label,
        authMode: gateway === "newapi" ? "password" : "token",
        username,
        userId: entry.userId,
        identity,
        secrets: {},
        schedule: { enabled: false, time: "08:00", jitter: 0 },
        history: [],
      };
      sealTransferSecrets(incoming, entry);
      accounts.push(incoming);
      added += 1;
    }
    // Only now, with everything validated and applied in memory, replace state.
    store.state.sites = sites;
    store.state.accounts = accounts;
    for (const account of accounts) scheduler.reschedule(account, { save: false });
    await store.save();
    return { added, updated, skipped, total: accounts.length };
  }

  function sealTransferSecrets(account, entry) {
    store.setSecrets(account, entry.provider === "newapi"
      ? { password: entry.password, accessToken: null, refreshToken: null, cookies: null }
      : { password: null, accessToken: entry.accessToken, refreshToken: entry.refreshToken || null, cookies: null });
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
    ["PUT", /^\/api\/settings$/, (req, res, body) => {
      if (body.timezone !== undefined) {
        if (typeof body.timezone !== "string" || !isValidTimeZone(body.timezone)) throw bad("时区无效");
        store.settings.timezone = body.timezone;
        scheduler.rescheduleAll();
      }
      store.save();
      return { settings: { ...store.settings } };
    }],
    ["POST", /^\/api\/sites\/probe$/, async (req, res, body) => {
      const gateway = body.gateway === "auto" ? "auto" : body.gateway;
      if (gateway !== "auto" && !GATEWAYS[gateway]) throw bad("网关类型不正确");
      let baseUrl;
      try {
        baseUrl = normalizeBaseUrl(body.baseUrl);
      } catch (error) {
        throw bad(error.message);
      }
      return probe(gateway, baseUrl);
    }],
    ["POST", /^\/api\/sites$/, async (req, res, body) => {
      if (!GATEWAYS[body.gateway]) throw bad("网关类型不正确");
      let baseUrl;
      try {
        baseUrl = normalizeBaseUrl(body.baseUrl);
      } catch (error) {
        throw bad(error.message);
      }
      if (store.sites.some((site) => site.gateway === body.gateway && site.baseUrl === baseUrl)) {
        throw new HttpError(409, "DUPLICATE", "这个站点已经添加过了");
      }
      let detected = { name: "", info: {} };
      try {
        detected = await probe(body.gateway, baseUrl);
      } catch (error) {
        if (body.force !== true) throw error;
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
      if (body.reprobe === true) {
        const detected = await probe(site.gateway, site.baseUrl).catch(() => null);
        if (detected) site.info = detected.info;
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
    ["POST", /^\/api\/accounts\/preview$/, async (req, res, body) => {
      // One-off query: nothing is written to state.json, the account is never
      // stored, and only the public status view is returned. The legacy page
      // offered this so a token could be checked before saving it.
      const site = store.site(body.siteId);
      if (!site) throw bad("请选择站点");
      const account = ephemeralAccount(site);
      applyAccountInput(account, body, { creating: true });
      const ctx = engine.context(account);
      ctx.creds.turnstile = actionTurnstile(body);
      const adapter = engine.adapter(ctx.site);
      let ok = true;
      let message = "查询成功";
      try {
        await engine.readStatus(account, ctx, adapter);
      } catch (error) {
        ok = false;
        message = error.message;
        engine.setAttention(account, error);
      }
      // Intentionally no engine.persist / store.save: the rotated credentials and
      // this account are discarded with the request.
      return previewView(account, ok, message);
    }],
    ["POST", /^\/api\/accounts\/checkin-once$/, async (req, res, body) => {
      // One-off manual check-in on unsaved credentials. Like `preview`, nothing
      // reaches state.json: the legacy page could sign in and check in without
      // storing an account, and that path must stay available.
      const site = store.site(body.siteId);
      if (!site) throw bad("请选择站点");
      const account = ephemeralAccount(site);
      applyAccountInput(account, body, { creating: true });
      const ctx = engine.context(account);
      ctx.creds.turnstile = actionTurnstile(body);
      const adapter = engine.adapter(ctx.site);
      let ok = true;
      let message = "签到成功";
      let rewardText = null;
      try {
        const before = await engine.readStatus(account, ctx, adapter);
        if (before.checkedIn) {
          message = "今天已签到";
          rewardText = before.todayRewardText || null;
        } else if (!before.canCheckin) {
          ok = false;
          message = before.message || "当前不可签到";
        } else {
          const done = await adapter.checkin(ctx);
          rewardText = done.rewardText || null;
          message = rewardText ? `签到成功 ${rewardText}` : "签到成功";
          // Confirm by reading status, exactly like the stored-account path.
          await engine.readStatus(account, ctx, adapter).catch(() => null);
        }
      } catch (error) {
        ok = false;
        message = error.message;
        engine.setAttention(account, error);
      }
      return { ...previewView(account, ok, message), rewardText, checkedInAt: account.status?.checkedInAt || null };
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
      const account = store.account(id);
      if (!account) throw new HttpError(404, "NOT_FOUND", "账号不存在");
      const before = JSON.stringify([account.username, account.userId, account.secrets?.password, account.secrets?.accessToken, account.secrets?.refreshToken, account.authMode]);
      applyAccountInput(account, body, { creating: false });
      scheduler.reschedule(account, { save: false });
      await store.save();
      const after = JSON.stringify([account.username, account.userId, account.secrets?.password, account.secrets?.accessToken, account.secrets?.refreshToken, account.authMode]);
      const verify = body.verify === true || (body.verify !== false && before !== after) ? await engine.verify(account.id) : null;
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
      const account = store.account(id);
      if (!account) throw new HttpError(404, "NOT_FOUND", "账号不存在");
      return { account: engine.view(await engine.checkin(id, "manual", { turnstile: actionTurnstile(body) })) };
    }],
    ["POST", /^\/api\/accounts\/([\w-]+)\/login$/, async (req, res, body, [, id]) => {
      const account = store.account(id);
      if (!account) throw new HttpError(404, "NOT_FOUND", "账号不存在");
      const code = typeof body.code === "string" ? body.code.trim() : "";
      // Accept a 6–8 digit code or an alphanumeric recovery code (the New API
      // reference accepts `VerifyTwoFactorCode()` recovery codes such as ABCD-EF12).
      if (code && !/^[A-Za-z0-9][A-Za-z0-9-]{3,62}$/.test(code)) throw bad("验证码或恢复码格式不正确");
      const turnstile = actionTurnstile(body);
      let message = "登录成功";
      let ok = true;
      await engine.login(id, { code, turnstile }).catch((error) => {
        ok = false;
        message = error.message;
      });
      return { account: engine.view(store.account(id)), ok, message };
    }],
    ["POST", /^\/api\/accounts\/([\w-]+)\/refresh$/, async (req, res, body, [, id]) => {
      const account = store.account(id);
      if (!account) throw new HttpError(404, "NOT_FOUND", "账号不存在");
      const turnstile = actionTurnstile(body);
      let message = "凭证已续期";
      let ok = true;
      await engine.renew(id, { turnstile }).catch((error) => {
        ok = false;
        message = error.message;
      });
      return { account: engine.view(store.account(id)), ok, message };
    }],
    ["POST", /^\/api\/checkin-all$/, (req, res) => {
      res.statusCode = 202;
      return { batch: engine.checkinAll() };
    }],
    ["GET", /^\/api\/export$/, (req, res) => {
      // The only endpoint that returns secrets, and only on explicit request.
      const document = {
        format: EXPORT_FORMAT,
        version: EXPORT_VERSION,
        exportedAt: new Date().toISOString(),
        accounts: store.accounts.map(transferAccount),
      };
      const stamp = new Date().toISOString().slice(0, 10);
      res.setHeader("Content-Disposition", `attachment; filename="gateway-checkin-accounts-${stamp}.json"`);
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      return `${JSON.stringify(document, null, 2)}\n`;
    }],
    ["POST", /^\/api\/import$/, async (req, res, body) => {
      const policy = body.policy === "replace" ? "replace" : body.policy === undefined || body.policy === "skip" ? "skip" : null;
      if (!policy) throw bad("重复账号处理策略必须是 skip 或 replace");
      const entries = parseTransfer(body);
      return applyTransfer(entries, policy);
    }, { limit: MAX_IMPORT_BODY }],
  ];

  function serveStatic(req, res, pathname) {
    const indexFile = path.join(config.webDir, "index.html");
    if (!fs.existsSync(indexFile)) {
      return send(res, 503, "<!doctype html><meta charset=utf-8><title>网关签到</title>"
        + "<p style='font:16px system-ui;padding:2rem'>前端尚未构建：请先运行 <code>npm run build</code>，或使用 Docker 镜像。</p>",
      { "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'" });
    }
    let file = path.normalize(path.join(config.webDir, decodeURIComponent(pathname)));
    if (!file.startsWith(config.webDir)) return send(res, 403, { error: { code: "FORBIDDEN", message: "禁止访问" } });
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
        const body = await readBody(req, opts.limit);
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

  return { server, store, engine, scheduler, config };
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
    server.close(() => store.save().then(() => process.exit(0)));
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
