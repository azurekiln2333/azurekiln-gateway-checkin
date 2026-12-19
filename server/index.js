import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { loadConfig } from "./config.js";
import { ssoSettingsExist } from "./sso-settings.js";
import { SecretBox, randomId, constantTimeEqual } from "./crypto.js";
import { Store } from "./store.js";
import { Engine, GATEWAYS, hasGateway } from "./engine.js";
import { Scheduler, isValidTimeZone, parseClock } from "./scheduler.js";
import { normalizeBaseUrl, CookieJar } from "./http.js";
import { normalizeTotpSecret } from "./totp.js";
import { GatewayError } from "./gateways/common.js";
import { NotificationService } from "./notifications.js";
import { EphemeralSessions } from "./ephemeral-sessions.js";
import { ClusterService, ClusterError, CLUSTER_MAX_BODY, isPlainObject, stripPrototypeKeys } from "./cluster.js";
import { parseTelegramAuth } from "./telegram-auth.js";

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
  const notifications = new NotificationService({
    store, config, fetchImpl: options.fetchImpl, now: options.notificationNow, log,
  });
  const engine = new Engine({ store, config, fetchImpl: options.fetchImpl, log });
  const cluster = options.cluster === false ? null : new ClusterService({
    store, box, config, log, fetchImpl: options.fetchImpl, engine, notifications,
  });
  const scheduler = new Scheduler({ engine, store, config, log, cluster });
  const ephemeralSessions = new EphemeralSessions({ ttlMs: 300000, maxEntries: 64, dispose: ({ ctx }) => ctx.clearSecrets() });
  engine.scheduler = scheduler;
  engine.notifications = notifications;
  notifications.scheduler = scheduler;
  const structureLock = Symbol("account-structure");
  const structuralWrite = (work) => engine.exclusive(structureLock, work);
  const withAccountLocks = (ids, work) => {
    const ordered = [...new Set(ids)].sort();
    const run = (index) => index === ordered.length ? work()
      : engine.exclusive(ordered[index], () => run(index + 1));
    return run(0);
  };
  const sessions = new Set();
  const trustedContexts = new WeakMap();
  const trustedWorkspaceId = options.workspaceId || "";
  const trustedMode = options.requireTrustedAuth === true;
  const workspaceRegistry = options.workspaceRegistry || null;
  const allowedHosts = new Set([...LOOPBACK, ...(process.env.ALLOWED_HOSTS || "").split(",").map((item) => item.trim().toLowerCase()).filter(Boolean)]);

  const authRequired = trustedMode || Boolean(config.adminPassword);
  const isAuthed = (req) => {
    if (trustedMode) {
      const context = trustedContexts.get(req);
      return Boolean(context && Object.isFrozen(context)
        && context.selectedWorkspaceId === trustedWorkspaceId);
    }
    return !authRequired || sessions.has(parseCookies(req.headers.cookie)[SESSION_COOKIE]);
  };

  function meta(req) {
    const result = {
      version: VERSION,
      now: new Date().toISOString(),
      timezone: store.settings.timezone,
      authRequired,
      authed: isAuthed(req),
      renewAheadMinutes: config.renewAheadMinutes,
    };
    if (cluster && result.authed === true) result.cluster = cluster.meta();
    if (trustedMode) {
      const context = trustedContexts.get(req) || null;
      const principal = context?.principal || null;
      const password = config.auth?.passwordEnabled !== false && Boolean(config.adminPassword);
      const oidc = config.auth?.oidc?.enabled === true;
      const isAdmin = context?.authKind === "oidc" && context.isSsoAdmin === true;
      const workspace = context ? workspaceRegistry?.get(context.selectedWorkspaceId) || null : null;
      Object.assign(result, {
        loginMethods: { password, oidc },
        canManageSso: context?.selectedWorkspaceId === "legacy"
          && ((context.authKind === "password" && password) || (isAdmin && oidc)),
        currentUser: principal ? {
          name: principal.name || "",
          email: principal.email || "",
          picture: principal.picture || "",
          provider: "oidc",
        } : context?.authKind === "password" ? { name: "本地管理员", email: "", picture: "", provider: "password" } : null,
        isAdmin,
        workspace: workspace ? { id: workspace.id, kind: workspace.kind } : null,
        canSelectWorkspace: context?.canSelectWorkspace === true,
      });
    }
    if (result.cluster) {
      // Only an authenticated caller sees cluster metadata; an authenticated legacy
      // administrator may additionally change it.
      const context = trustedMode ? trustedContexts.get(req) || null : null;
      const canManage = trustedMode
        ? Boolean(context && context.selectedWorkspaceId === "legacy"
          && ((context.authKind === "password" && Boolean(config.adminPassword))
            || (context.authKind === "oidc" && context.isSsoAdmin === true)))
        : result.authed;
      result.cluster.canManageCluster = canManage;
    }
    return result;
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

  function applyAccountDraft(account, body, { creating, allowTelegram = true }) {
    const site = store.site(account.siteId);
    const previousSecrets = store.secrets(account);
    const previousAuthMode = account.authMode || "password";
    const previousEnabled = account.enabled !== false;
    const previousSchedule = { enabled: account.schedule?.enabled === true, time: account.schedule?.time || "08:00", jitter: account.schedule?.jitter || 0 };
    const label = text(body.label, 60, "备注");
    if (label !== undefined) account.label = label;
    if (body.enabled !== undefined) account.enabled = body.enabled !== false;
    if (body.authMode !== undefined) {
      if (!["password", "token"].includes(body.authMode)) throw bad("凭证方式不正确");
      account.authMode = body.authMode;
    }
    account.authMode ||= "password";
    let identityChanged = account.authMode !== previousAuthMode;
    let verificationChanged = identityChanged;
    let telegramAuth = null;
    let telegramRaw = "";
    if (body.telegramAuth !== undefined && body.telegramAuth !== null) {
      if (typeof body.telegramAuth !== "string") throw bad("Telegram 授权结果格式不正确");
      if (body.telegramAuth !== "") {
        if (!allowTelegram) throw bad("临时操作不支持 Telegram 授权结果");
        if (site?.gateway !== "sub2api") throw bad("只有 Sub2API 站点支持 Telegram 授权登录");
        if (account.authMode !== "token") throw bad("Telegram 授权仅支持「令牌」凭证方式");
        if ((body.accessToken !== undefined && body.accessToken !== "")
          || (body.refreshToken !== undefined && body.refreshToken !== "")) {
          throw bad("Telegram 授权不能与手动令牌同时提交");
        }
        if (body.verify === false) throw bad("使用 Telegram 授权时必须立即验证");
        try {
          telegramAuth = parseTelegramAuth(body.telegramAuth);
        } catch (error) {
          throw bad(error.message);
        }
        telegramRaw = body.telegramAuth.trim();
        identityChanged = true;
        verificationChanged = true;
      }
    }
    const username = site?.gateway === "newapi" && body.username !== undefined && body.username !== null
      ? transferPassword(body.username, "用户名")
      : text(body.username, 254, site?.gateway === "sub2api" ? "邮箱" : "用户名");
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
      if (body.password.length > 8192) throw bad("密码过长");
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
      account.needTurnstile = false;
      account.turnstileKind = null;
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
      } else if (!telegramAuth && !hasAccess && !store.hasSecret(account, "refreshToken")) {
        throw bad("请至少填写 Access Token 或 Refresh Token");
      }
    }
    const nextSchedule = { enabled: account.schedule?.enabled === true, time: account.schedule?.time || "08:00", jitter: account.schedule?.jitter || 0 };
    const accountEnabledChanged = body.enabled !== undefined && previousEnabled !== (account.enabled !== false);
    const scheduleChanged = accountEnabledChanged || (body.schedule !== undefined
      && (previousSchedule.enabled !== nextSchedule.enabled || previousSchedule.time !== nextSchedule.time || previousSchedule.jitter !== nextSchedule.jitter));
    return {
      identityChanged: identityChanged && !creating,
      verificationChanged: verificationChanged && !creating,
      scheduleChanged,
      telegramAuth,
      telegramRaw,
    };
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

  function redactPreview(view, ctx) {
    rememberEphemeralSession(ctx);
    return sanitizeEphemeral(view, ctx);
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

  function ephemeralBinding(req, res, site, account) {
    let actor;
    if (trustedMode) {
      const context = trustedContexts.get(req);
      if (context?.sessionId) actor = `session:${context.sessionId}`;
      else actor = "session:unauthenticated";
    } else if (authRequired) {
      actor = `session:${parseCookies(req.headers.cookie)[SESSION_COOKIE]}`;
    } else {
      const cookies = parseCookies(req.headers.cookie);
      let token = cookies.gc_ephemeral;
      if (!/^[A-Za-z0-9_-]{43}$/.test(token || "")) token = crypto.randomBytes(32).toString("base64url");
      const secure = req.socket?.encrypted ? "; Secure" : "";
      // Refresh only the browser binding's lifetime, not the absolute server
      // context deadline. A newer context must not inherit an expiring cookie.
      res.setHeader("Set-Cookie", `gc_ephemeral=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=300${secure}`);
      actor = `browser:${token}`;
    }
    const secrets = store.secrets(account);
    return JSON.stringify([
      actor, site.gateway, site.baseUrl, account.authMode, account.username || "", account.userId || "",
      secrets.password, secrets.totp, secrets.accessToken, secrets.refreshToken,
    ]);
  }

  function sanitizeEphemeral(value, ctx) {
    if (typeof value === "string") return ctx.safeMessage(value);
    if (Array.isArray(value)) return value.map((item) => sanitizeEphemeral(item, ctx));
    if (value && typeof value === "object") {
      return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, sanitizeEphemeral(item, ctx)]));
    }
    return value;
  }

  function rememberEphemeralSession(ctx) {
    ctx.rememberSecrets(ctx.session.accessToken, ctx.session.refreshToken, ctx.session.sessionId,
      Object.values(ctx.session.cookies.toJSON()));
  }

  function codeValue(value) {
    if (value !== undefined && value !== null && typeof value !== "string") throw bad("验证码或恢复码格式不正确");
    const code = typeof value === "string" ? value.trim() : "";
    if (code && !/^[A-Za-z0-9][A-Za-z0-9-]{3,62}$/.test(code)) throw bad("验证码或恢复码格式不正确");
    return code;
  }

  /** Keep the operation context bound to this caller, canonical site and credentials. */
  async function ephemeralOperation(req, res, body, site, work) {
    const turnstile = actionTurnstile(body);
    const code = codeValue(body.code);
    const account = ephemeralAccount(site);
    applyAccountDraft(account, body, { creating: true, allowTelegram: false });
    const binding = ephemeralBinding(req, res, site, account);
    return ephemeralSessions.run(binding, () => ({
      account,
      ctx: engine.context(account, { ephemeral: true }),
    }), async (value, controls) => {
      const { account: current, ctx } = value;
      ctx.creds.turnstile = turnstile;
      ctx.rememberSecrets(turnstile, code);
      try {
        return await work(current, ctx, code, controls);
      } finally {
        rememberEphemeralSession(ctx);
        ctx.creds.turnstile = "";
        ctx.notes.length = 0;
      }
    });
  }

  function transferAccount(account) {
    const site = store.site(account.siteId);
    const secrets = store.secrets(account);
    const entry = {
      provider: site?.gateway === "newapi" ? "newapi" : "chatflows",
      site: site?.baseUrl || "",
      id: String(account.identity?.userId || account.userId || account.id),
      name: account.label || "",
      email: account.identity?.email || "",
      auth_mode: account.authMode,
      username: account.username || account.identity?.username || "",
    };
    const userId = String(account.identity?.userId || account.userId || "");
    if (/^\d{1,20}$/.test(userId)) entry.user_id = userId;
    // Preserve the whole configured credential capability, not just the primary
    // mode. Cookies, pending challenges and session IDs are not portable inputs.
    if (secrets.password) entry.password = secrets.password;
    if (secrets.accessToken) entry.token = secrets.accessToken;
    if (secrets.refreshToken) entry.refresh_token = secrets.refreshToken;
    if (secrets.totp) entry.totp = secrets.totp;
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

  /** Access/refresh tokens: base64url-ish single tokens, no whitespace. */
  function transferSecret(value, label) {
    if (typeof value !== "string" || !value) throw bad(`${label}格式不正确`);
    if (value.length > 8192 || /\s/.test(value)) throw bad(`${label}格式不正确`);
    return value;
  }

  /**
   * Passwords: any non-empty string up to 8192 characters. The legacy
   * `validatePassword` explicitly allowed spaces, so migration must not become
   * stricter here or an exported account would no longer import.
   */
  function transferPassword(value, label) {
    if (typeof value !== "string" || value.length < 1 || value.length > 8192) {
      throw bad(`${label}必须是 1–8192 个字符的非空字符串`);
    }
    return value;
  }

  /** Normalize one legacy record; only the documented fields survive. */
  function transferEntry(raw, index) {
    const prefix = `导入文件第 ${index + 1} 个账号`;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw bad(`${prefix}格式不正确`);
    if (raw.telegramAuth !== undefined || raw.telegram_auth !== undefined) {
      throw bad(`${prefix}不能包含 Telegram 授权结果`);
    }
    if (raw.provider !== "chatflows" && raw.provider !== "newapi") {
      throw bad(`${prefix}的提供方不受支持（只支持 chatflows 与 newapi）`);
    }
    const provider = raw.provider;
    let baseUrl;
    try {
      const site = raw.site === undefined || raw.site === null || raw.site === "" ? null : raw.site;
      if (!site) {
        if (provider !== "chatflows") throw new TypeError("缺少站点地址");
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
    const optionalSecret = (value, label) => value === undefined || value === null || value === ""
      ? "" : transferSecret(value, label);
    let totp = "";
    if (raw.totp !== undefined && raw.totp !== null && raw.totp !== "") {
      try { totp = normalizeTotpSecret(raw.totp); } catch (error) { throw bad(error.message); }
    }
    const userId = raw.user_id === undefined ? (/^\d{1,20}$/.test(id) ? id : "") : String(raw.user_id);
    if (userId && !/^\d{1,20}$/.test(userId)) throw bad(`${prefix}的用户 ID 应为数字`);
    const entry = {
      provider, baseUrl, transferId: id, userId,
      label: transferText(raw.name ?? "", "账号备注", 60),
      email: transferText(raw.email ?? "", "账号邮箱", 254),
      username: transferText(raw.username ?? (provider === "chatflows" ? raw.email ?? "" : ""), "账号用户名", provider === "newapi" ? 8192 : 254),
      password: raw.password === undefined || raw.password === null || raw.password === ""
        ? "" : transferPassword(raw.password, "账号密码"),
      accessToken: optionalSecret(raw.token, "访问令牌"),
      refreshToken: optionalSecret(raw.refresh_token, "刷新令牌"),
      totp,
    };
    entry.authMode = raw.auth_mode ?? (provider === "newapi" && !entry.password && entry.accessToken ? "token"
      : provider === "newapi" ? "password" : "token");
    if (!["password", "token"].includes(entry.authMode)) throw bad(`${prefix}的凭证方式不正确`);
    const passwordIdentity = entry.username || (entry.provider === "chatflows" ? entry.email : "");
    if (entry.authMode === "password" && (!(provider === "newapi" ? passwordIdentity : passwordIdentity.trim()) || !entry.password)) {
      throw bad(`${prefix}缺少用户名或密码`);
    }
    if (entry.authMode === "token") {
      if (provider === "newapi" && (!entry.accessToken || !entry.userId)) throw bad(`${prefix}缺少系统访问令牌或用户 ID`);
      if (provider === "chatflows" && !entry.accessToken && !entry.refreshToken) throw bad(`${prefix}缺少访问令牌或刷新令牌`);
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
    const names = new Map();
    for (const entry of entries) {
      const identity = JSON.stringify([entry.provider, entry.baseUrl, entry.userId || entry.transferId]);
      const name = JSON.stringify([entry.provider, entry.baseUrl, entry.username]);
      const prior = names.get(name);
      if (seen.has(identity) || (entry.username && prior && (!entry.userId || prior.some((id) => !id)))) {
        throw bad("导入文件包含重复的账号身份（提供方 + 站点 + ID），未导入任何账号");
      }
      seen.add(identity);
      if (entry.username) names.set(name, [...(prior || []), entry.userId]);
    }
    return entries;
  }

  /**
   * Apply the validated import in memory, then persist once. Sites are created
   * on demand; duplicates are matched by site plus username / user ID.
   *
   * Replacing an account must happen under that account's engine lock: a
   * concurrent refresh holds the old object and its `persist()` would otherwise
   * write a rotated credential into an object that no longer is in the store,
   * silently losing the refresh chain. Accounts that are not replaced keep their
   * pending retry (`nextRunAt`), so an import never cancels an in-flight retry.
   */
  async function applyTransfer(entries, policy) {
    // The caller holds structureLock, so account creation/deletion cannot change
    // this list while existing operations drain. Re-plan from the live objects.
    return withAccountLocks(store.accounts.map((account) => account.id), () => commitTransfer(planTransfer(entries, policy)));
  }

  /** Decide what an import would do without mutating anything. */
  function planTransfer(entries, policy) {
    const sites = [...store.sites];
    const accounts = [...store.accounts];
    const now = new Date().toISOString();
    const plan = { now, additions: [], replaced: [], skipped: 0 };
    const replacedIds = new Set();
    for (const entry of entries) {
      const gateway = entry.provider === "newapi" ? "newapi" : "sub2api";
      const site = sites.find((item) => item.gateway === gateway && item.baseUrl === entry.baseUrl);
      const position = accounts.findIndex((account) => {
        if (!site || account.siteId !== site.id) return false;
        const id = String(account.identity?.userId || account.userId || "");
        const ownId = /^\d{1,20}$/.test(id) ? id : "";
        // Conflicting known upstream IDs are distinct even if names coincide.
        if (entry.userId && ownId) return entry.userId === ownId;
        if (account.id === entry.transferId) return true;
        const ownName = account.username || account.identity?.username || account.identity?.email || "";
        return Boolean(entry.username && ownName === entry.username);
      });
      if (position >= 0) {
        const accountId = accounts[position].id;
        if (replacedIds.has(accountId)) throw bad("导入文件包含重复的账号身份，未导入任何账号");
        replacedIds.add(accountId);
        if (policy !== "replace") plan.skipped += 1;
        else plan.replaced.push({ accountId, entry });
      } else {
        plan.additions.push({ entry, gateway });
      }
    }
    if (accounts.length + plan.additions.length > MAX_TRANSFER_ACCOUNTS) {
      throw bad(`账号数量不能超过 ${MAX_TRANSFER_ACCOUNTS} 个`);
    }
    return plan;
  }

  /** Apply the plan and persist once; callers hold the locks of every replaced account. */
  async function commitTransfer(plan) {
    const { now } = plan;
    const sites = [...store.sites];
    const accounts = [...store.accounts];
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
    if (!plan.replaced.length && !plan.additions.length) {
      return { added: 0, updated: 0, skipped: plan.skipped, total: accounts.length };
    }
    let added = 0;
    let updated = 0;
    const createdAccounts = [];
    for (const item of plan.replaced) {
      const position = accounts.findIndex((account) => account.id === item.accountId);
      if (position < 0) continue;
      const entry = item.entry;
      // Clone instead of mutating in place so a later failure changes nothing.
      const replaced = {
        ...accounts[position],
        label: entry.label,
        enabled: true,
        authMode: entry.authMode,
        username: entry.username,
        userId: entry.userId,
        identity: null,
        mark: null,
        secrets: {},
        session: { expiresAt: null, issuedAt: null, lastRefreshAt: null, lastLoginAt: null },
        status: null,
        statusAt: null,
        attention: null,
        needCode: false,
        needTurnstile: false,
        turnstileKind: null,
      };
      sealTransferSecrets(replaced, entry);
      accounts.splice(position, 1, replaced);
      updated += 1;
    }
    for (const item of plan.additions) {
      const { entry, gateway } = item;
      const created = ensureSite(gateway, entry.baseUrl);
      const incoming = {
        id: randomId("acct"),
        siteId: created.id,
        createdAt: now,
        enabled: true,
        label: entry.label,
        authMode: entry.authMode,
        username: entry.username,
        userId: entry.userId,
        identity: entry.email || entry.username || entry.userId
          ? { userId: entry.userId, email: entry.email, username: entry.username }
          : null,
        secrets: {},
        schedule: { enabled: false, time: "08:00", jitter: 0 },
        history: [],
      };
      sealTransferSecrets(incoming, entry);
      accounts.push(incoming);
      createdAccounts.push(incoming);
      added += 1;
    }
    // Initialize only new candidate schedules. No live object is changed before
    // the base Store durably accepts the complete arrays. There is deliberately
    // no swap-before-save fallback for older Store implementations.
    for (const account of createdAccounts) scheduler.reschedule(account, { save: false });
    await store.commitAccounts({ sites, accounts });
    for (const { accountId } of plan.replaced) engine.pending.delete(accountId);
    return { added, updated, skipped: plan.skipped, total: accounts.length };
  }

  function sealTransferSecrets(account, entry) {
    store.setSecrets(account, {
      password: entry.password || null,
      accessToken: entry.accessToken || null,
      refreshToken: entry.refreshToken || null,
      cookies: null,
      totp: entry.totp || null,
    });
  }

  // ---------------------------------------------------------------------------
  // Cluster sync: admin REST + HMAC-signed internal node endpoints
  // ---------------------------------------------------------------------------

  const clusterError = (error) => {
    if (error instanceof ClusterError) return new HttpError(error.status, error.code, error.message);
    return error;
  };

  function requireCluster() {
    if (!cluster) throw new HttpError(503, "CLUSTER_UNAVAILABLE", "集群同步不可用");
    return cluster;
  }

  /** Internal node routes authenticate only through the HMAC signature. */
  async function handleClusterInternal(req, res, url) {
    if (!cluster) return send(res, 404, { error: { code: "NOT_FOUND", message: "接口不存在" } });
    const method = req.method || "GET";
    const remoteIp = req.socket?.remoteAddress || "unknown";
    if (cluster.isRateLimited(remoteIp)) {
      return send(res, 429, { error: { code: "RATE_LIMITED", message: "认证失败次数过多，请稍后重试" } });
    }
    const rejectAuth = async () => {
      await cluster.recordAuthFailure(remoteIp);
      return send(res, 401, { error: { code: "CLUSTER_AUTH_FAILED", message: "集群签名校验失败" } });
    };
    const raw = [];
    let size = 0;
    if (method !== "GET" && method !== "HEAD") {
      for await (const chunk of req) {
        size += chunk.length;
        if (size > CLUSTER_MAX_BODY) return send(res, 413, { error: { code: "TOO_LARGE", message: "请求体过大" } });
        raw.push(chunk);
      }
    }
    const rawBody = Buffer.concat(raw);
    if (!cluster.doc.enabled) {
      return send(res, 403, { error: { code: "CLUSTER_DISABLED", message: "集群未启用或未设置共享密钥" } });
    }
    if (!cluster.secretValue()) {
      return send(res, 401, { error: { code: "CLUSTER_AUTH_REQUIRED", message: "集群尚未设置共享密钥" } });
    }
    const verdict = cluster.verifySignature(req.headers, method, url.pathname, rawBody);
    if (!verdict.ok) return rejectAuth();
    let body = {};
    if (rawBody.length) {
      try {
        const parsed = JSON.parse(rawBody.toString("utf8"));
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error();
        body = stripPrototypeKeys(parsed);
      } catch {
        return send(res, 400, { error: { code: "BAD_REQUEST", message: "请求体必须是 JSON 对象" } });
      }
    }
    // The signature proves possession of the shared secret; the body identity must
    // still match the signing node so a peer cannot speak for another node.
    if (method !== "GET" && body.nodeId !== undefined && body.nodeId !== verdict.nodeId) {
      await cluster.recordAuthFailure(remoteIp);
      return send(res, 403, { error: { code: "NODE_IDENTITY_MISMATCH", message: "请求体节点身份与签名不一致" } });
    }
    try {
      if (method === "POST" && url.pathname === "/api/cluster/internal/join") {
        return send(res, 200, await cluster.handleJoin(body, verdict.nodeId));
      }
      if (method === "POST" && url.pathname === "/api/cluster/internal/heartbeat") {
        return send(res, 200, cluster.handleHeartbeat(body, verdict.nodeId));
      }
      if (method === "GET" && url.pathname === "/api/cluster/internal/snapshot") {
        return send(res, 200, cluster.handleSnapshot(verdict.nodeId));
      }
      if (method === "POST" && url.pathname === "/api/cluster/internal/push") {
        return send(res, 200, await cluster.handlePush(body, verdict.nodeId));
      }
      if (method === "POST" && url.pathname === "/api/cluster/internal/execute-checkin") {
        return send(res, 200, await cluster.handleExecuteCheckin(body, verdict.nodeId));
      }
      return send(res, 404, { error: { code: "NOT_FOUND", message: "接口不存在" } });
    } catch (error) {
      const known = error instanceof ClusterError ? error : null;
      if (!known) log.error(`[cluster] ${method} ${url.pathname}: ${error.stack || error.message}`);
      return send(res, known?.status || 500, { error: { code: known?.code || "INTERNAL", message: known?.message || "服务器内部错误" } });
    }
  }

  const routes = [
    ["GET", /^\/api\/health$/, () => ({ ok: true, version: VERSION })],
    ["GET", /^\/api\/cluster$/, () => requireCluster().view()],
    ["GET", /^\/api\/cluster\/status$/, () => requireCluster().view()],
    ["PUT", /^\/api\/cluster$/, async (req, res, body) => {
      const service = requireCluster();
      try {
        const { cluster: view, generatedSecret } = await service.update(body);
        // ClusterDialog applies the response directly, so the view stays flat.
        return generatedSecret ? { ...view, generatedSecret } : { ...view };
      } catch (error) { throw clusterError(error); }
    }],
    ["POST", /^\/api\/cluster\/peers$/, async (req, res, body) => {
      try { return await requireCluster().addPeer(body); } catch (error) { throw clusterError(error); }
    }],
    ["DELETE", /^\/api\/cluster\/peers\/([^/]+)$/, async (req, res, body, [, nodeId]) => {
      try { return await requireCluster().removePeer(decodeURIComponent(nodeId)); } catch (error) { throw clusterError(error); }
    }],
    ["POST", /^\/api\/cluster\/heartbeat$/, async () => {
      const service = requireCluster();
      await service.heartbeat();
      return { cluster: service.view() };
    }],
    ["POST", /^\/api\/cluster\/sync$/, async () => {
      const service = requireCluster();
      const results = await service.syncAll();
      return { cluster: service.view(), results };
    }],
    ["PUT", /^\/api\/cluster\/core$/, async (req, res, body) => {
      try { return await requireCluster().setCore(body?.coreNodeId); } catch (error) { throw clusterError(error); }
    }],
    ["POST", /^\/api\/auth\/login$/, async (req, res, body) => {
      if (trustedMode) throw new HttpError(404, "NOT_FOUND", "接口不存在");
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
      if (trustedMode) throw new HttpError(404, "NOT_FOUND", "接口不存在");
      sessions.delete(parseCookies(req.headers.cookie)[SESSION_COOKIE]);
      res.setHeader("Set-Cookie", `${SESSION_COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`);
      return { ok: true };
    }, { open: true }],
    ["GET", /^\/api\/state$/, (req) => (isAuthed(req) ? fullState(req) : { meta: meta(req) }), { open: true }],
    ["PUT", /^\/api\/settings$/, (req, res, body) => structuralWrite(async () => {
      if (body.timezone !== undefined) {
        if (typeof body.timezone !== "string" || !isValidTimeZone(body.timezone)) throw bad("时区无效");
        store.settings.timezone = body.timezone;
        scheduler.rescheduleAll({ save: false });
      }
      await store.save();
      return { settings: { ...store.settings } };
    })],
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
    ["POST", /^\/api\/sites$/, (req, res, body) => structuralWrite(async () => {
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
      if (body.loginCheckin !== undefined) detected.info = { ...(detected.info || {}), loginCheckin: body.loginCheckin };
      const site = {
        id: randomId("site"),
        gateway: body.gateway,
        name: text(body.name, 40, "站点名称") || detected.name || new URL(baseUrl).hostname,
        baseUrl,
        info: detected.info || {},
        createdAt: new Date().toISOString(),
      };
      await store.commitAccounts({ sites: [...store.sites, site], accounts: [...store.accounts] });
      return { site: siteView(store.site(site.id)) };
    })],
    ["PUT", /^\/api\/sites\/([\w-]+)$/, (req, res, body, [, id]) => structuralWrite(async () => {
      const live = store.site(id);
      if (!live) throw new HttpError(404, "NOT_FOUND", "站点不存在");
      const site = structuredClone(live);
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
          const chosen = site.info?.loginCheckin;
          site.info = { ...detected.info, ...(chosen !== undefined ? { loginCheckin: chosen } : {}) };
        }
      }
      return withAccountLocks(store.accounts.filter((account) => account.siteId === id).map((account) => account.id), async () => {
        await store.commitAccounts({ sites: store.sites.map((item) => item === live ? site : item), accounts: [...store.accounts] });
        return { site: siteView(store.site(id)) };
      });
    })],
    ["POST", /^\/api\/sites\/([\w-]+)\/telegram-auth\/start$/, async (req, res, body, [, id]) => {
      const liveSite = store.site(id);
      if (!liveSite) throw new HttpError(404, "NOT_FOUND", "站点不存在");
      if (liveSite.gateway !== "sub2api") throw bad("只有 Sub2API 站点支持 Telegram 授权登录");
      const site = structuredClone(liveSite);
      const ctx = {
        site,
        timeoutMs: config.requestTimeoutMs,
        fetch: options.fetchImpl || globalThis.fetch,
        session: { cookies: new CookieJar() },
        creds: {},
        mark: {},
      };
      try {
        return await GATEWAYS.sub2api.telegramStart(ctx);
      } catch (error) {
        if (error instanceof GatewayError) {
          throw new HttpError(error.kind === "transient" ? 503 : 422, "TELEGRAM_UNAVAILABLE", error.message);
        }
        throw error;
      }
    }],
    ["DELETE", /^\/api\/sites\/([\w-]+)$/, (req, res, body, [, id]) => structuralWrite(async () => {
      if (!store.site(id)) throw new HttpError(404, "NOT_FOUND", "站点不存在");
      const ids = store.accounts.filter((account) => account.siteId === id).map((account) => account.id);
      return withAccountLocks(ids, async () => {
        await store.commitAccounts({
          sites: store.sites.filter((site) => site.id !== id),
          accounts: store.accounts.filter((account) => account.siteId !== id),
        });
        for (const accountId of ids) engine.pending.delete(accountId);
        return { ok: true };
      });
    })],
    ["POST", /^\/api\/accounts\/preview$/, async (req, res, body) => {
      const site = store.site(body.siteId);
      if (!site) throw bad("请选择站点");
      try {
        return await ephemeralOperation(req, res, body, site, async (account, ctx, code, { discard }) => {
          let message = "查询成功";
          try {
            await engine.readStatus(account, ctx, engine.adapter(ctx.site), { code });
            engine.clearAttention(account);
            return redactPreview(previewView(account, true, message), ctx);
          } catch (error) {
            message = ctx.safeMessage(error.message);
            engine.setAttention(account, error, ctx);
            if (!account.needCode && !account.needTurnstile) discard();
            return redactPreview(previewView(account, false, message), ctx);
          }
        });
      } catch (error) {
        if (error.code === "EPHEMERAL_CAPACITY" || error.code === "EPHEMERAL_CLOSED") {
          throw new HttpError(503, error.code, error.message);
        }
        throw error;
      }
    }],
    ["POST", /^\/api\/accounts\/checkin-once$/, async (req, res, body) => {
      const site = store.site(body.siteId);
      if (!site) throw bad("请选择站点");
      try {
        return await ephemeralOperation(req, res, body, site, async (account, ctx, code, { discard }) => {
          const adapter = engine.adapter(ctx.site);
          let ok = true;
          let message = "签到成功";
          let rewardText = null;
          let checkedInAt = null;
          try {
            const before = await engine.readStatus(account, ctx, adapter, { code });
            if (before.checkedIn) {
              message = "今天已签到";
              rewardText = before.todayRewardText || null;
              discard();
            } else if (!before.canCheckin) {
              ok = false;
              message = before.message || "当前不可签到";
              discard();
            } else {
              try {
                const done = await engine.authed(ctx, adapter, () => adapter.checkin(ctx), { retryAuth: false });
                rewardText = done.rewardText || null;
                message = rewardText ? `签到成功 ${rewardText}` : "签到成功";
                checkedInAt = new Date().toISOString();
                const confirmed = await engine.readStatus(account, ctx, adapter).catch(() => null);
                account.status = confirmed?.checkedIn
                  ? confirmed
                  : { ...before, checkedIn: true, canCheckin: false, checkedInAt };
                account.status.checkedInAt ||= checkedInAt;
                discard();
              } catch (error) {
                if (error.kind === "already") {
                  message = "今天已签到";
                  checkedInAt = new Date().toISOString();
                  const after = await engine.readStatus(account, ctx, adapter).catch(() => null);
                  account.status = after?.checkedIn ? after : { ...before, checkedIn: true, canCheckin: false };
                  discard();
                } else if (error.kind === "transient") {
                  const after = await engine.readStatus(account, ctx, adapter).catch(() => null);
                  if (after?.checkedIn) {
                    account.status = after;
                    rewardText = after.todayRewardText || null;
                    checkedInAt = after.checkedInAt || new Date().toISOString();
                    message = "签到请求超时，但状态确认已签到";
                    discard();
                  } else {
                    throw error;
                  }
                } else {
                  throw error;
                }
              }
            }
            engine.clearAttention(account);
          } catch (error) {
            ok = false;
            message = ctx.safeMessage(error.message);
            engine.setAttention(account, error, ctx);
            if (!account.needCode && !account.needTurnstile) discard();
          }
          return redactPreview({
            ...previewView(account, ok, message), rewardText, checkedInAt,
          }, ctx);
        });
      } catch (error) {
        if (error.code === "EPHEMERAL_CAPACITY" || error.code === "EPHEMERAL_CLOSED") {
          throw new HttpError(503, error.code, error.message);
        }
        throw error;
      }
    }],
    ["POST", /^\/api\/accounts$/, (req, res, body) => structuralWrite(async () => {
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
      const turnstile = actionTurnstile(body);
      const code = codeValue(body.code);
      const draft = applyAccountDraft(account, body, { creating: true });
      const { account: saved, verify } = await engine.exclusive(account.id, async () => {
        scheduler.reschedule(account, { save: false });
        await store.commitAccounts({ sites: [...store.sites], accounts: [...store.accounts, account] });
        const verify = body.verify === false ? null
          : await engine.verifyUnlocked(account.id, { turnstile, code, telegramAuth: draft.telegramAuth, telegramRaw: draft.telegramRaw });
        return { account: store.account(account.id), verify };
      });
      return { account: engine.view(saved), verify };
    })],
    ["PUT", /^\/api\/accounts\/([\w-]+)$/, (req, res, body, [, id]) => structuralWrite(async () => {
      const turnstile = actionTurnstile(body);
      const code = codeValue(body.code);
      const { account: saved, verify } = await engine.exclusive(id, async () => {
        const live = store.account(id);
        if (!live) throw new HttpError(404, "NOT_FOUND", "账号不存在");
        const account = structuredClone(live);
        const changes = applyAccountDraft(account, body, { creating: false });
        if (changes.scheduleChanged) scheduler.reschedule(account, { save: false });
        await store.commitAccounts({ sites: [...store.sites], accounts: store.accounts.map((item) => item === live ? account : item) });
        if (changes.identityChanged) engine.pending.delete(id);
        const verify = body.verify === true || (body.verify !== false && changes.verificationChanged)
          ? await engine.verifyUnlocked(account.id, { turnstile, code, telegramAuth: changes.telegramAuth, telegramRaw: changes.telegramRaw }) : null;
        return { account: store.account(id), verify };
      });
      return { account: engine.view(saved), verify };
    })],
    ["DELETE", /^\/api\/accounts\/([\w-]+)$/, (req, res, body, [, id]) => structuralWrite(async () => {
      return engine.exclusive(id, async () => {
        if (!store.account(id)) throw new HttpError(404, "NOT_FOUND", "账号不存在");
        await store.commitAccounts({ sites: [...store.sites], accounts: store.accounts.filter((account) => account.id !== id) });
        engine.pending.delete(id);
        return { ok: true };
      });
    })],
    ["POST", /^\/api\/accounts\/([\w-]+)\/reveal-token$/, (req, res, body, [, id]) => {
      if (body.field !== "accessToken" && body.field !== "refreshToken") {
        throw bad("只能显示 Access Token 或 Refresh Token");
      }
      return engine.exclusive(id, () => {
        const account = store.account(id);
        if (!account) throw new HttpError(404, "NOT_FOUND", "账号不存在");
        return { value: store.secrets(account)[body.field] || "" };
      });
    }],
    ["POST", /^\/api\/accounts\/([\w-]+)\/status$/, async (req, res, body, [, id]) => {
      if (!store.account(id)) throw new HttpError(404, "NOT_FOUND", "账号不存在");
      let ok = true;
      let message = "状态已更新";
      await engine.status(id).catch((error) => {
        ok = false;
        message = error.message;
      });
      return { account: engine.view(store.account(id)), ok, message, serverNow: new Date().toISOString() };
    }],
    ["POST", /^\/api\/accounts\/([\w-]+)\/checkin$/, async (req, res, body, [, id]) => {
      const account = store.account(id);
      if (!account) throw new HttpError(404, "NOT_FOUND", "账号不存在");
      const turnstile = actionTurnstile(body);
      if (cluster && !cluster.isCheckinCore()) {
        const reply = await cluster.forwardCheckin({ kind: "single", accountId: id, turnstile }).catch((error) => { throw clusterError(error); });
        const local = store.account(id);
        return { account: local ? engine.view(local) : reply.account, serverNow: reply.serverNow || new Date().toISOString() };
      }
      return { account: engine.view(await engine.checkin(id, "manual", { turnstile })), serverNow: new Date().toISOString() };
    }],
    ["POST", /^\/api\/accounts\/([\w-]+)\/login$/, async (req, res, body, [, id]) => {
      const account = store.account(id);
      if (!account) throw new HttpError(404, "NOT_FOUND", "账号不存在");
      const code = codeValue(body.code);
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
    ["POST", /^\/api\/checkin-all$/, async (req, res, body) => {
      res.statusCode = 202;
      if (cluster && !cluster.isCheckinCore()) {
        const reply = await cluster.forwardCheckin({ kind: "all", turnstile: actionTurnstile(body) }).catch((error) => { throw clusterError(error); });
        return { batch: reply?.batch ?? engine.batch };
      }
      return { batch: engine.checkinAll() };
    }],
    ["GET", /^\/api\/export$/, (req, res) => {
      // Portable credentials are included only in this explicit export request.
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
      if (body.telegramAuth !== undefined || body.telegram_auth !== undefined) {
        throw bad("导入接口不支持 Telegram 授权结果");
      }
      const policy = body.policy === "replace" ? "replace" : body.policy === undefined || body.policy === "skip" ? "skip" : null;
      if (!policy) throw bad("重复账号处理策略必须是 skip 或 replace");
      const entries = parseTransfer(body);
      return structuralWrite(() => applyTransfer(entries, policy));
    }, { limit: MAX_IMPORT_BODY }],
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

  async function handle(req, res, authContext = null) {
    const earlyUrl = new URL(req.url || "/", "http://local");
    if (earlyUrl.pathname.startsWith("/api/cluster/internal/")) {
      return handleClusterInternal(req, res, earlyUrl);
    }
    if (trustedMode && authContext) {
      const validPasswordContext = authContext.authKind !== "password"
        || (authContext.workspaceId === "legacy" && authContext.selectedWorkspaceId === "legacy"
          && authContext.isSsoAdmin === false && authContext.canSelectWorkspace === false);
      const validOidcContext = authContext.authKind !== "oidc"
        || (workspaceRegistry?.get(authContext.workspaceId)?.kind === "user"
          && (authContext.canSelectWorkspace === true
            ? authContext.isSsoAdmin === true && Boolean(workspaceRegistry?.get(authContext.selectedWorkspaceId))
            : authContext.isSsoAdmin !== true && authContext.selectedWorkspaceId === authContext.workspaceId));
      if (!Object.isFrozen(authContext) || authContext.selectedWorkspaceId !== trustedWorkspaceId
          || !["password", "oidc"].includes(authContext.authKind)
          || typeof authContext.sessionId !== "string" || !authContext.sessionId
          || !validPasswordContext || !validOidcContext) {
        return send(res, 403, { error: { code: "WORKSPACE_FORBIDDEN", message: "工作区访问被拒绝" } });
      }
      trustedContexts.set(req, authContext);
    }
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
    const clusterRoute = url.pathname === "/api/cluster" || url.pathname.startsWith("/api/cluster/");
    if (clusterRoute) {
      if (trustedMode && trustedWorkspaceId !== "legacy") {
        return send(res, 403, { error: { code: "WORKSPACE_FORBIDDEN", message: "工作区访问被拒绝" } });
      }
      if (trustedMode) {
        const context = trustedContexts.get(req) || null;
        // Only a legacy-workspace administrator may manage the cluster.
        const canManageCluster = Boolean(context && context.selectedWorkspaceId === "legacy"
          && ((context.authKind === "password" && Boolean(config.adminPassword))
            || (context.authKind === "oidc" && context.isSsoAdmin === true)));
        if (!canManageCluster) return send(res, 403, { error: { code: "FORBIDDEN", message: "需要管理员权限管理集群同步" } });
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

  const close = async () => {
    if (cluster) await cluster.close().catch(() => {});
    await ephemeralSessions.close();
  };
  server.on("close", () => { void close(); });
  return {
    server, store, engine, scheduler, notifications, config, cluster,
    workspaceId: trustedWorkspaceId || null,
    handle: (req, res, authContext = null) => handle(req, res, authContext),
    close,
  };
}

async function main() {
  const runtimeConfig = loadConfig(process.env, process.argv.slice(2), { ignoreOidcEnvironment: true });
  const hasSavedSsoSettings = ssoSettingsExist(runtimeConfig.dataDir);
  const config = hasSavedSsoSettings ? runtimeConfig : loadConfig();
  let panel = null;
  let app;
  if (config.adminPassword || config.auth?.oidc?.enabled || hasSavedSsoSettings) {
    const { createPanel } = await import("./panel.js");
    panel = await createPanel({ config });
  } else {
    app = createApp({ config });
  }
  const runtime = panel || app;
  const { server } = runtime;
  const scheduler = app?.scheduler;
  const store = app?.store;
  if (!panel && !LOOPBACK.has(config.host)) {
    console.warn("[warn] HOST 不是本机地址且未设置 ADMIN_PASSWORD：只有 Host 为 localhost/127.0.0.1 的请求会被接受。");
  }
  server.listen(config.port, config.host, () => {
    console.log(`网关签到 v${VERSION}  http://${LOOPBACK.has(config.host) ? config.host : "127.0.0.1"}:${config.port}`);
    if (store) console.log(`数据目录 ${config.dataDir} · ${store.sites.length} 个站点 · ${store.accounts.length} 个账号 · 时区 ${store.settings.timezone}`);
    else console.log(`数据目录 ${config.dataDir} · 面板工作区已恢复`);
  });
  if (panel) await panel.start();
  else {
    scheduler.start();
    app.cluster?.start();
  }
  let shuttingDown = false;
  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    scheduler?.stop();
    panel?.supervisor.stop();
    const closeGraphs = () => (panel ? panel.close() : app.close());
    server.close(() => closeGraphs().then(() => process.exit(0), (error) => {
      console.error(`[shutdown] ${error.message}`);
      process.exit(1);
    }));
    // Multi-workspace shutdown drains active credential checkpoints and jobs.
    if (!panel) setTimeout(() => process.exit(0), 3000).unref();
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
