import crypto from "node:crypto";
import { performance } from "node:perf_hooks";
import { requestJson, cleanMessage, originOf, CookieJar } from "../http.js";
import { POW_LIMITS, PowError, solvePow } from "../pow.js";
import { GatewayError, fromUpstream, finiteNumber, formatAmount } from "./common.js";
import { dayKey as zonedDayKey } from "../scheduler.js";
import { totp } from "../totp.js";

/**
 * New API gateway. Two deployment families are supported:
 *
 * Standard (QuantumNous/new-api):
 *   POST /api/user/login {username,password} -> {success,data:user} + `session` cookie
 *        data.require_2fa -> POST /api/user/login/2fa {code} on the same cookie
 *   Authenticated calls: `session` cookie (or Authorization access token) + New-Api-User: <id>
 *
 * Session-token fork (reference D:/My2KProjects/new-api):
 *   GET  /api/user/login/encryption-key -> {enabled,kid,public_key}; then login with
 *        password_encrypted = v2.<RSA-OAEP(SHA-256,label "password-v2") key>.<nonce>.<AES-GCM(AAD "password-v2:<kid>")>
 *   POST /api/user/login -> {access_token,access_expires_at,session:{sid},user} + new_api_refresh cookie
 *        or {require_verification,flow_token,methods} -> POST /api/user/login/verify {flow_token,method:"2fa",code}
 *   POST /api/user/auth/refresh (cookie new_api_refresh, X-Auth-Session: sid, Origin) -> new access token
 *
 * Check-in: GET /api/user/checkin?month=YYYY-MM -> {enabled,min_quota,max_quota,stats:{checked_in_today,records}}
 *           POST /api/user/checkin -> {quota_awarded,checkin_date}; duplicates answer success:false.
 *
 * Login-as-check-in sites (e.g. agentrouter.org) have no usable check-in controller: the
 * standard route answers success:false "无权进行此操作，权限不足", and the daily credit is
 * granted by a *fresh password login*. Detection is public (no credentials): the standard
 * route's permission-denied answer is the signal. For such a site the adapter clears the
 * old session, logs in once, and derives the reward from the /api/user/self quota delta.
 */

const DUPLICATE = /already checked in|已经签到|已签到|今日已签/i;
const DISABLED = /not enabled|未启用|未开启|功能已关闭/i;
const TURNSTILE = /turnstile/i;
const PERMISSION_DENIED = /无权进行此操作|权限不足|permission denied|forbidden/i;
const FLOW_WINDOW_MS = 5 * 60 * 1000;

function toMs(value) {
  const number = finiteNumber(value);
  if (!number || number <= 0) return 0;
  return number < 1e12 ? number * 1000 : number;
}

/** Test/DI seam for the clock; production always uses the current time. */
function nowMs(ctx) {
  const value = ctx?.now;
  if (typeof value === "function") return Number(value()) || Date.now();
  if (value instanceof Date) return value.getTime();
  if (typeof value === "number" && Number.isFinite(value)) return value;
  return Date.now();
}

/**
 * Read the one-shot answer from the single shared `ctx.creds.turnstile` field.
 * Each protected POST remembers and clears it before constructing its request,
 * so failures and later auth/check-in steps cannot reuse it. GETs and refresh
 * leave the answer untouched; this helper only reads it.
 */
function turnstileOf(ctx) {
  const value = ctx?.creds?.turnstile;
  return typeof value === "string" ? value.trim() : "";
}

/** Append the one-time Turnstile result as the upstream query parameter. */
function withTurnstile(path, turnstile) {
  const value = typeof turnstile === "string" ? turnstile.trim() : "";
  if (!value) return path;
  const separator = path.includes("?") ? "&" : "?";
  return `${path}${separator}turnstile=${encodeURIComponent(value)}`;
}

/** Ask the operator for a fresh Turnstile answer instead of failing silently. */
function turnstileAttention(kind) {
  return new GatewayError(
    "attention",
    kind === "checkin"
      ? "站点要求签到人机验证（Turnstile）：请在站点页面完成验证，填入验证结果后重试"
      : "站点要求登录人机验证（Turnstile）：请在站点页面完成验证，填入验证结果后重试",
    { needTurnstile: true, turnstileKind: kind },
  );
}

function headers(ctx, { refresh = false } = {}) {
  const s = ctx.session;
  const out = {
    Origin: originOf(ctx.site.baseUrl),
    Referer: `${ctx.site.baseUrl}/`,
    "X-Requested-With": "XMLHttpRequest",
    "Cache-Control": "no-store",
  };
  if (refresh) {
    if (s.sessionId) out["X-Auth-Session"] = s.sessionId;
    return out;
  }
  if (s.accessToken) {
    out.Authorization = `Bearer ${s.accessToken}`;
    if (s.sessionId) out["X-Auth-Session"] = s.sessionId;
  }
  if (s.userId) out["New-Api-User"] = String(s.userId);
  return out;
}

async function call(ctx, method, path, { body, refresh = false, timeoutMs = ctx.timeoutMs } = {}) {
  try {
    return await requestJson(ctx.site.baseUrl + path, {
      method, headers: headers(ctx, { refresh }), body, jar: ctx.session.cookies,
      timeoutMs, fetchImpl: ctx.fetch,
    });
  } catch (error) {
    throw fromUpstream(error);
  }
}

// Only inspect a bounded prefix. Never put a site's HTML into logs or the panel.
function htmlPage(res) {
  const type = res.headers.get("content-type") || "";
  const prefix = res.text.slice(0, 2048).trimStart();
  return /^(?:<\?xml[\s\S]{0,200}?\?>\s*)?<(!doctype\s+html[\s>]|html[\s>])/i.test(prefix)
    || (/^(?:text\/html|application\/xhtml\+xml)\s*(?:;|$)/i.test(type) && /<html[\s>]/i.test(prefix));
}

/** Unwrap {success:true,data}; map failures to GatewayError kinds. */
function unwrap(res, fallback) {
  const { status, data } = res;
  if (data && data.success === true) return data.data && typeof data.data === "object" ? data.data : {};
  const raw = typeof data?.message === "string" ? data.message : "";
  const message = cleanMessage(raw, `${fallback}（HTTP ${status}）`);
  if (status === 401) throw new GatewayError("auth", message, { status, raw });
  if (status === 429 || status >= 500) throw new GatewayError("transient", message, { raw });
  if (!data) {
    if (status === 404) throw new GatewayError("missing", `${fallback}：站点没有这个接口（HTTP 404）`);
    if (htmlPage(res)) {
      throw new GatewayError("upstream", `${fallback}：站点返回了 HTML 页面（HTTP ${status}），请在浏览器中确认站点是否要求登录或验证`, { status });
    }
    throw new GatewayError("upstream", `${fallback}：站点没有返回 JSON（HTTP ${status}）`);
  }
  if (/未登录|access token|not logged|无权进行此操作|New-Api-User/i.test(raw)) {
    throw new GatewayError("auth", message, { status, raw });
  }
  throw new GatewayError("upstream", message, { status, raw });
}

function loginFailure(error) {
  if (error.kind === "transient") return error;
  if (TURNSTILE.test(error.raw || error.message)) return turnstileAttention("login");
  if (/invalid parameters/i.test(error.raw || "")) {
    return new GatewayError("attention", "站点拒绝了登录参数（可能要求加密密码或已关闭密码登录）");
  }
  return new GatewayError("attention", `登录失败：${error.message}`);
}

function factorFailure(ctx, error) {
  const failure = loginFailure(error);
  // Manual codes are never retained; a retry needs both the current code and B.
  if (!ctx.creds.totp) failure.needCode = true;
  return failure;
}

/** Sites whose daily credit comes from a fresh password login instead of /api/user/checkin. */
function loginCheckin(ctx) {
  return ctx.site.info?.loginCheckin === true;
}

/** Only the inspected modes authorize a proof flow; unknown policy fails closed. */
function needsPow(ctx) {
  const info = ctx.site.info || {};
  if (info.powEnabled !== true) return false;
  if (info.powMode === "replace" || info.powMode === "supplement") return true;
  if (info.powMode === "fallback" && typeof info.turnstile === "boolean") return !info.turnstile;
  throw powFailure(new PowError("POW_INVALID"));
}

function powFailure(error) {
  const messages = {
    POW_INVALID: "站点 PoW 挑战参数无效或超出安全上限",
    POW_BUSY: "PoW 计算繁忙，请稍后重试",
    POW_ABORTED: "已取消本次 PoW 验证",
    POW_TIMEOUT: "本次 PoW 验证超时，请重新操作",
    POW_EXHAUSTED: "PoW 验证达到计算上限，请重新操作",
    POW_WORKER_FAILED: "PoW 验证计算失败，请重新操作",
  };
  return new GatewayError("attention", messages[error.code] || messages.POW_WORKER_FAILED, { code: error.code });
}

function powRemaining(ctx, timing) {
  if (ctx.signal?.aborted) throw new PowError("POW_ABORTED");
  const remaining = Math.floor(Math.min(
    timing.deadline - Date.now(), timing.budget - (performance.now() - timing.started),
  ));
  if (remaining <= 0) throw new PowError("POW_TIMEOUT");
  return remaining;
}

/** Real proof on this server's retained upstream session; never reuse/cache it. */
async function checkinProof(ctx) {
  const budget = Math.min(
    Number.isSafeInteger(ctx.timeoutMs) && ctx.timeoutMs > 0 ? ctx.timeoutMs : POW_LIMITS.defaultTimeoutMs,
    POW_LIMITS.maxTimeoutMs,
  );
  const timing = { budget, started: performance.now(), deadline: Date.now() + budget };
  try {
    if (ctx.signal !== undefined && !(ctx.signal instanceof AbortSignal)) throw new PowError("POW_INVALID");
    const response = await call(ctx, "GET", "/api/user/pow/challenge?action=checkin", {
      timeoutMs: powRemaining(ctx, timing),
    });
    const fields = response.data?.data;
    // Register the complete fields before validation/formatting can shorten them.
    ctx.rememberSecrets?.(fields?.challenge_id, fields?.prefix);
    powRemaining(ctx, timing);
    if (response.status < 200 || response.status >= 300) {
      const kind = response.status === 401 ? "auth"
        : response.status === 429 || response.status >= 500 ? "transient" : "upstream";
      throw new GatewayError(kind, `读取站点 PoW 挑战失败（HTTP ${response.status}）`);
    }
    if (response.data?.success !== true || !fields || typeof fields !== "object" || Array.isArray(fields)) {
      throw new PowError("POW_INVALID");
    }
    const { challenge_id: challengeId, prefix, difficulty } = fields;
    if (typeof challengeId !== "string" || !challengeId || challengeId.length > 256
        || /\s|[\u0000-\u001f\u007f]/.test(challengeId)) throw new PowError("POW_INVALID");
    // No upstream expiry field is assumed: this deadline starts before the GET.
    const proof = await solvePow({ prefix, difficulty }, {
      deadlineMs: timing.deadline,
      timeoutMs: Math.min(powRemaining(ctx, timing), POW_LIMITS.defaultTimeoutMs),
      ...(ctx.signal ? { signal: ctx.signal } : {}),
    });
    ctx.rememberSecrets?.(proof.nonce);
    powRemaining(ctx, timing);
    return { challengeId, nonce: proof.nonce, timing };
  } catch (error) {
    if (error instanceof PowError) throw powFailure(error);
    throw error;
  }
}

// `en-CA` was a fast path for YYYY-MM-DD, but it silently falls back to M/D/YYYY on
// runtimes without full ICU data (the Alpine `icu-data-en` runtime image). The scheduler's
// `en-US` formatToParts projection yields the same key from data every runtime ships.
function dayKey(timezone, now = Date.now()) {
  return zonedDayKey(now, timezone || "Asia/Shanghai");
}

export function encryptPassword(password, { kid, publicKey }) {
  const rawKey = crypto.randomBytes(32);
  const nonce = crypto.randomBytes(12);
  const wrapped = crypto.publicEncrypt({
    key: publicKey,
    padding: crypto.constants.RSA_PKCS1_OAEP_PADDING,
    oaepHash: "sha256",
    oaepLabel: Buffer.from("password-v2"),
  }, rawKey);
  const cipher = crypto.createCipheriv("aes-256-gcm", rawKey, nonce);
  cipher.setAAD(Buffer.from(`password-v2:${kid}`));
  const sealed = Buffer.concat([cipher.update(String(password), "utf8"), cipher.final(), cipher.getAuthTag()]);
  rawKey.fill(0);
  return {
    password_encrypted: `v2.${wrapped.toString("base64")}.${nonce.toString("base64")}.${sealed.toString("base64")}`,
    encryption_key_id: kid,
  };
}

async function encryptionKey(ctx) {
  const res = await call(ctx, "GET", "/api/user/login/encryption-key");
  // Only a genuinely missing capability endpoint permits a plaintext login.
  if (res.status === 404 || res.status === 405) return null;
  // Check the transport failure before the body shape: an HTML 5xx page must not be
  // mistaken for "no encryption support" and trigger a plaintext downgrade.
  if (res.status >= 500) {
    throw new GatewayError(res.status === 503 ? "transient" : "upstream", `读取密码加密公钥失败（HTTP ${res.status}）`);
  }
  if (!res.data || typeof res.data !== "object") {
    throw new GatewayError("upstream", `密码加密能力响应不是 JSON（HTTP ${res.status}）`);
  }
  if (res.data.success !== true) {
    throw new GatewayError("upstream", cleanMessage(res.data.message, "站点密码加密能力响应无效"));
  }
  const data = res.data.data && typeof res.data.data === "object" ? res.data.data : {};
  if (data.enabled === false) return null;
  if (data.enabled !== true) {
    throw new GatewayError("upstream", "密码加密能力响应缺少 enabled 布尔字段");
  }
  if (typeof data.kid !== "string" || !data.kid || typeof data.public_key !== "string"
      || !data.public_key.includes("BEGIN PUBLIC KEY")) {
    throw new GatewayError("upstream", "站点提供的密码加密公钥无效");
  }
  return { kid: data.kid, publicKey: data.public_key };
}

function adopt(ctx, data) {
  const s = ctx.session;
  if (typeof data.access_token === "string" && data.access_token.trim()) {
    s.accessToken = data.access_token.trim();
    s.issuedAt = Date.now();
    s.expiresAt = toMs(data.access_expires_at);
    const sid = data.session && typeof data.session.sid === "string" ? data.session.sid : "";
    if (sid) s.sessionId = sid;
  }
  const user = data.user && typeof data.user === "object" ? data.user : data;
  if (user.id !== undefined && user.id !== null && typeof user.id !== "boolean") s.userId = String(user.id);
  if (typeof user.username === "string" && user.username) s.username = user.username;
  if (typeof user.email === "string" && user.email) s.email = user.email;
  // Login-as-check-in deployments answer the grant on the login response itself and may
  // later refuse /api/user/self; keep that snapshot so status stays readable without it.
  if (ctx.site?.info?.loginCheckin === true && ctx.mark) {
    const quota = finiteNumber(user.quota);
    // Some deployments answer quota:0 on login and only the profile carries the balance;
    // never overwrite a known balance with a zero placeholder.
    if (quota !== null && quota > 0) {
      ctx.mark.quota = quota;
      ctx.mark.quotaAt = new Date().toISOString();
    }
    if (typeof user.checked_in === "boolean") {
      ctx.mark.granted = user.checked_in;
      // The grant is today-only: stamp the day so a later status read reports the account
      // as already checked in instead of offering another reward login.
      if (user.checked_in === true) {
        const day = dayKey(ctx.timezone, nowMs(ctx));
        // A previous day's reward amount must never survive into today's mark: only a value
        // measured for this grant may be shown.
        if (ctx.mark.day !== day) ctx.mark.rewardText = null;
        ctx.mark.day = day;
        ctx.mark.at = new Date().toISOString();
      }
    }
  }
  if (!s.accessToken && !s.cookies.size) throw new GatewayError("upstream", "登录成功，但站点没有返回会话");
}

function quotaText(quota, info = {}) {
  const value = finiteNumber(quota);
  if (value === null) return null;
  const perUnit = finiteNumber(info.quotaPerUnit) || 500000;
  const type = String(info.quotaDisplayType || (info.displayInCurrency === false ? "TOKENS" : "USD")).toUpperCase();
  if (type === "TOKENS") return formatAmount(value, 0);
  const usd = value / perUnit;
  if (type === "CNY") return `¥${formatAmount(usd * (finiteNumber(info.usdExchangeRate) || 7.3))}`;
  if (type === "CUSTOM") {
    return `${info.customCurrencySymbol || "¤"}${formatAmount(usd * (finiteNumber(info.customCurrencyRate) || 1))}`;
  }
  return `$${formatAmount(usd)}`;
}

/**
 * The upstream computes `month` itself (`time.Now().Format("2006-01")`) and
 * derives `checked_in_today` from an exact date match on its own clock. Asking
 * without `month` therefore returns the very month that holds upstream-today,
 * so no panel-side month guessing is needed.
 */
async function readCheckin(ctx) {
  const res = await call(ctx, "GET", "/api/user/checkin");
  return unwrap(res, "查询签到状态失败");
}

async function completeFlow(ctx, flowToken, code) {
  const answer = turnstileOf(ctx);
  ctx.rememberSecrets?.(answer);
  ctx.creds.turnstile = "";
  const res = await call(ctx, "POST", withTurnstile("/api/user/login/verify", answer), { body: { flow_token: flowToken, method: "2fa", code } });
  try {
    return unwrap(res, "两步验证失败");
  } catch (error) {
    throw factorFailure(ctx, error);
  }
}

async function completeLegacy2fa(ctx, code) {
  const answer = turnstileOf(ctx);
  ctx.rememberSecrets?.(answer);
  ctx.creds.turnstile = "";
  const res = await call(ctx, "POST", withTurnstile("/api/user/login/2fa", answer), { body: { code } });
  try {
    return unwrap(res, "两步验证失败");
  } catch (error) {
    throw factorFailure(ctx, error);
  }
}

/** Quota of the signed-in account, used to measure the login reward. */
async function quotaOf(ctx) {
  const res = await call(ctx, "GET", "/api/user/self");
  const data = unwrap(res, "读取账号信息失败");
  const user = data.user && typeof data.user === "object" ? data.user : data;
  if (user.id !== undefined && user.id !== null) ctx.session.userId = String(user.id);
  const quota = finiteNumber(user.quota);
  // Remember the last seen quota so the next fresh login can still measure its delta even
  // when /api/user/self is unavailable afterwards.
  if (quota !== null && ctx.mark) {
    ctx.mark.quota = quota;
    ctx.mark.quotaAt = new Date().toISOString();
  }
  return quota;
}
/**
 * Status of a login-as-check-in site. The day's result is the persisted mark written by
 * the last successful fresh login, so reading status never logs in or consumes a reward.
 */
async function loginCheckinStatus(ctx) {
  const mark = ctx.mark || {};
  const today = dayKey(ctx.timezone, nowMs(ctx));
  const doneToday = mark.day === today;
  let balanceText = null;
  try {
    balanceText = quotaText(await quotaOf(ctx), ctx.site.info);
  } catch (error) {
    if (error.kind === "auth") throw error;
  }
  if (balanceText === null && finiteNumber(mark.quota) !== null) balanceText = quotaText(mark.quota, ctx.site.info);
  return {
    enabled: true,
    checkedIn: doneToday,
    canCheckin: !doneToday,
    balanceText,
    todayRewardText: doneToday ? (mark.rewardText || null) : null,
    rewardRangeText: null,
    periodKey: doneToday ? today : null,
    checkedInAt: doneToday ? (mark.at || null) : null,
    nextResetAt: null,
    message: doneToday ? null : "该站点以重新登录作为签到，点击签到会强制重新登录一次",
  };
}

/**
 * Perform the site's check-in: clear every cached session, log in once, and compare quota.
 * The mark is written only after a successful login so a failure cannot look like a win.
 */
async function loginCheckinSubmit(ctx) {
  // quotaOf records the value it reads, so `before` is known even if the next read fails.
  const before = await quotaOf(ctx).catch(() => finiteNumber(ctx.mark?.quota));
  const s = ctx.session;
  s.cookies = new CookieJar();
  s.accessToken = "";
  s.refreshToken = "";
  s.sessionId = "";
  s.expiresAt = 0;
  s.issuedAt = 0;
  const loginData = await newapi.login(ctx);
  // The session is now adopted but not yet durable. Flush it before any follow-up
  // profile/status read, so a rotated cookie cannot be lost mid-operation.
  await ctx.checkpoint?.();
  // A login answer may carry a real quota or a zero placeholder; only a positive value is a
  // trustworthy post-login balance, otherwise re-read the profile. A failed re-read leaves
  // `after` unknown, which cannot prove a reward.
  const reported = finiteNumber(loginData?.quota);
  const after = reported !== null && reported > 0 ? reported : await quotaOf(ctx).catch(() => null);
  const delta = before !== null && after !== null ? after - before : null;
  const grew = delta !== null && delta > 0;
  const rewardText = grew ? `+${quotaText(delta, ctx.site.info)}` : null;
  const at = new Date().toISOString();
  // A successful login is not itself a reward. Require the site's explicit grant flag or a
  // real quota increase; otherwise report a human step so the day mark is never stamped.
  const granted = loginData?.checked_in === true;
  if (!granted && !grew) {
    throw new GatewayError("attention", "重新登录没有带来今日奖励：站点可能要求网页端登录或人机验证，请手动签到");
  }
  if (ctx.mark) {
    ctx.mark.day = dayKey(ctx.timezone, nowMs(ctx));
    ctx.mark.at = at;
    ctx.mark.rewardText = rewardText;
    delete ctx.mark.granted;
  }
  return { rewardText };
}

export const newapi = {
  id: "newapi",
  label: "New API",
  quotaText,

  hasSession(ctx) {
    const s = ctx.session;
    return Boolean(s.accessToken || s.cookies.get("session") || s.cookies.get("new_api_refresh"));
  },

  canRefresh(ctx) {
    const s = ctx.session;
    return Boolean(s.cookies.get("new_api_refresh") && s.sessionId && s.userId);
  },

  canLogin(ctx) {
    return Boolean(ctx.creds.username && ctx.creds.password);
  },

  clearAccess(ctx) {
    const s = ctx.session;
    if (ctx.creds.authMode === "token") return;
    s.accessToken = "";
    s.expiresAt = 0;
    s.cookies.cookies.delete("session");
  },

  async probe(ctx) {
    const res = await call(ctx, "GET", "/api/status");
    if (res.data?.success !== true || !res.data.data || typeof res.data.data !== "object") {
      throw new GatewayError("upstream", "这不像是 New API 站点（/api/status 无效）");
    }
    const d = res.data.data;
    const info = {
      systemName: typeof d.system_name === "string" ? d.system_name.slice(0, 40) : "",
      turnstile: d.turnstile_check === true,
      // A public identifier, not proof that this panel's hostname is authorized.
      turnstileSiteKey: typeof d.turnstile_site_key === "string" ? d.turnstile_site_key.trim().slice(0, 256) : "",
      passwordLogin: d.password_login_enabled !== false,
      encryption: d.password_login_encryption_enabled === true,
      quotaPerUnit: finiteNumber(d.quota_per_unit),
      quotaDisplayType: typeof d.quota_display_type === "string" ? d.quota_display_type : (d.display_in_currency === false ? "TOKENS" : "USD"),
      usdExchangeRate: finiteNumber(d.usd_exchange_rate),
      customCurrencySymbol: typeof d.custom_currency_symbol === "string" ? d.custom_currency_symbol.slice(0, 4) : "",
      customCurrencyRate: finiteNumber(d.custom_currency_exchange_rate),
      checkinEnabled: d.checkin_enabled === true,
      powEnabled: d.pow_enabled === true,
      powMode: ["replace", "supplement", "fallback"].includes(d.pow_mode) ? d.pow_mode : "",
      loginCheckin: false,
    };
    // Public probe of the standard check-in route: an anonymous denial that names missing
    // permission (rather than a credential) identifies a login-as-check-in deployment.
    const probe = await call(ctx, "GET", "/api/user/checkin");
    const raw = typeof probe.data?.message === "string" ? probe.data.message : "";
    const denied = probe.data?.success === false && PERMISSION_DENIED.test(raw);
    if (denied) info.loginCheckin = true;
    return { name: info.systemName, info };
  },

  async login(ctx, { code = "" } = {}) {
    const pending = ctx.takePending();
    const otp = () => code || (ctx.creds.totp ? totp(ctx.creds.totp) : "");
    let data;
    if (pending?.type === "flow" || pending?.type === "legacy") {
      const value = otp();
      if (!value) throw new GatewayError("attention", "该账号开启了两步验证：请输入一次验证码", { needCode: true });
      data = pending.type === "flow"
        ? await completeFlow(ctx, pending.token, value)
        : await completeLegacy2fa(ctx, value);
    } else {
      if (!this.canLogin(ctx)) throw new GatewayError("attention", "未保存用户名和密码，无法自动登录");
      const s = ctx.session;
      s.cookies = new CookieJar();
      s.accessToken = "";
      s.sessionId = "";
      s.expiresAt = 0;
      const key = await encryptionKey(ctx);
      const body = { username: ctx.creds.username, ...(key ? encryptPassword(ctx.creds.password, key) : { password: ctx.creds.password }) };
      const answer = turnstileOf(ctx);
      ctx.rememberSecrets?.(answer);
      ctx.creds.turnstile = "";
      const res = await call(ctx, "POST", withTurnstile("/api/user/login", answer), { body });
      try {
        data = unwrap(res, "登录失败");
      } catch (error) {
        throw loginFailure(error);
      }
      if (data.require_verification === true) {
        const flow = typeof data.flow_token === "string" ? data.flow_token : "";
        const methods = Array.isArray(data.methods) ? data.methods : [];
        const twoFa = methods.some((item) => item?.method === "2fa" && item.available !== false);
        if (!flow) throw new GatewayError("upstream", "登录验证响应缺少 flow_token");
        if (!twoFa) throw new GatewayError("attention", "站点只允许 Passkey 验证，无法自动登录；请改用「令牌」方式添加");
        // Save before the inline POST too: its own challenge answer may be needed.
        ctx.setPending({ type: "flow", token: flow, expiresAt: Date.now() + FLOW_WINDOW_MS });
        const value = otp();
        if (!value) {
          throw new GatewayError("attention", "该账号开启了两步验证：填写 2FA 密钥可全自动登录，或输入一次验证码", { needCode: true });
        }
        data = await completeFlow(ctx, flow, value);
      } else if (data.require_2fa === true) {
        ctx.setPending({ type: "legacy", token: "cookie", expiresAt: Date.now() + FLOW_WINDOW_MS });
        const value = otp();
        if (!value) {
          throw new GatewayError("attention", "该账号开启了两步验证：填写 2FA 密钥可全自动登录，或输入一次验证码", { needCode: true });
        }
        data = await completeLegacy2fa(ctx, value);
      }
    }
    adopt(ctx, data);
    if (ctx.clearPending) ctx.clearPending();
    else ctx.takePending(); // Legacy contexts consume on read and have no clear hook.
    ctx.note("login", true, "账号密码登录成功");
    return data;
  },

  async refresh(ctx) {
    if (!this.canRefresh(ctx)) throw new GatewayError("auth", "没有可续期的会话");
    const expectedSid = ctx.session.sessionId;
    const expectedUser = String(ctx.session.userId);
    const res = await call(ctx, "POST", "/api/user/auth/refresh", { body: {}, refresh: true });
    let data;
    try {
      data = unwrap(res, "续期失败");
    } catch (error) {
      if (error.kind === "auth" || (error.kind === "upstream" && [400, 403].includes(res.status))) {
        ctx.session.cookies.cookies.delete("new_api_refresh");
        ctx.note("refresh", false, `会话续期失败：${error.message}`);
        throw new GatewayError("auth", "会话已失效");
      }
      throw error;
    }
    const sid = data.session && typeof data.session.sid === "string" ? data.session.sid : expectedSid;
    const userId = data.user && data.user.id !== undefined ? String(data.user.id) : expectedUser;
    if (sid !== expectedSid || userId !== expectedUser) {
      throw new GatewayError("auth", "续期后的会话身份不一致");
    }
    adopt(ctx, data);
    ctx.note("refresh", true, "已自动续期登录会话");
  },

  async identify(ctx) {
    let res;
    try {
      res = await call(ctx, "GET", "/api/user/self");
    } catch (error) {
      throw error;
    }
    let data;
    try {
      data = unwrap(res, "读取账号信息失败");
    } catch (error) {
      // Login-as-check-in sites may front /api/user/self with a WAF that answers HTML;
      // the login snapshot already carries the identity and quota.
      if (loginCheckin(ctx) && ctx.session.userId && (error.kind === "upstream" || error.kind === "missing")) {
        return {
          id: ctx.session.userId,
          username: ctx.session.username,
          email: ctx.session.email,
          quota: finiteNumber(ctx.mark?.quota),
        };
      }
      throw error;
    }
    const user = data.user && typeof data.user === "object" ? data.user : data;
    if (user.id !== undefined && user.id !== null) ctx.session.userId = String(user.id);
    if (typeof user.username === "string" && user.username) ctx.session.username = user.username;
    if (typeof user.email === "string" && user.email) ctx.session.email = user.email;
    return user;
  },

  async status(ctx) {
    if (loginCheckin(ctx)) return loginCheckinStatus(ctx);
    let data = null;
    let disabledMessage = "";
    try {
      data = await readCheckin(ctx);
    } catch (error) {
      if (error.kind === "missing" || (error.kind === "upstream" && DISABLED.test(error.raw || ""))) {
        disabledMessage = error.kind === "missing" ? "该站点版本没有签到功能" : "站点未开启签到功能";
      } else {
        throw error;
      }
    }
    let balanceText = null;
    try {
      const user = await this.identify(ctx);
      balanceText = quotaText(user.quota, ctx.site.info);
    } catch (error) {
      if (error.kind === "auth") throw error;
    }
    if (!data) {
      return {
        enabled: false, checkedIn: false, canCheckin: false, balanceText, todayRewardText: null,
        rewardRangeText: null, periodKey: null, checkedInAt: null, nextResetAt: null,
        monthRecords: [], lastCheckinDate: null, message: disabledMessage,
      };
    }
    const stats = data.stats && typeof data.stats === "object" ? data.stats : {};
    const enabled = data.enabled !== false;
    const checkedIn = stats.checked_in_today === true;
    const records = Array.isArray(stats.records) ? stats.records.filter((item) => item && typeof item === "object") : [];
    // The list is the upstream's own current month and `checked_in_today` is an exact
    // date match, so when it is true the newest record *is* today's reward.
    const latest = records.reduce((best, item) => (String(item.checkin_date || "") > String(best?.checkin_date || "") ? item : best), null);
    const todayRecord = checkedIn ? latest : null;
    const min = finiteNumber(data.min_quota);
    const max = finiteNumber(data.max_quota);
    const monthRecords = records.filter((item) => typeof item.checkin_date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(item.checkin_date))
      .map((item) => ({ date: item.checkin_date, rewardText: finiteNumber(item.quota_awarded) === null ? null : `+${quotaText(item.quota_awarded, ctx.site.info)}` }))
      .sort((a, b) => a.date < b.date ? 1 : a.date > b.date ? -1 : 0).slice(0, 62);
    return {
      enabled,
      checkedIn,
      canCheckin: enabled && !checkedIn,
      balanceText,
      todayRewardText: todayRecord ? `+${quotaText(todayRecord.quota_awarded, ctx.site.info)}` : null,
      rewardRangeText: min !== null && max !== null
        ? (min === max ? quotaText(min, ctx.site.info) : `${quotaText(min, ctx.site.info)} – ${quotaText(max, ctx.site.info)}`)
        : null,
      periodKey: todayRecord?.checkin_date ? String(todayRecord.checkin_date).slice(0, 32) : null,
      checkedInAt: null,
      nextResetAt: null,
      monthRecords,
      lastCheckinDate: typeof latest?.checkin_date === "string" ? latest.checkin_date.slice(0, 32) : null,
      message: enabled ? null : "站点未开启签到功能",
    };
  },

  async checkin(ctx) {
    if (loginCheckin(ctx)) return loginCheckinSubmit(ctx);
    const proof = needsPow(ctx) ? await checkinProof(ctx) : null;
    let path = "/api/user/checkin";
    const options = { body: {} };
    if (proof) {
      try {
        options.timeoutMs = powRemaining(ctx, proof.timing);
      } catch (error) {
        throw powFailure(error);
      }
      path += `?${new URLSearchParams({ pow_challenge: proof.challengeId, pow_nonce: proof.nonce })}`;
    }
    const answer = turnstileOf(ctx);
    ctx.rememberSecrets?.(answer);
    ctx.creds.turnstile = "";
    const res = await call(ctx, "POST", withTurnstile(path, answer), options);
    let data;
    try {
      data = unwrap(res, "签到失败");
    } catch (error) {
      const raw = error.raw || "";
      if (error.kind === "upstream" && DUPLICATE.test(raw)) throw new GatewayError("already", "今天已经签到过了");
      if (error.kind === "upstream" && DISABLED.test(raw)) throw new GatewayError("disabled", "站点未开启签到功能");
      if (TURNSTILE.test(raw)) throw turnstileAttention("checkin");
      throw error;
    }
    const amount = finiteNumber(data.quota_awarded ?? data.amount);
    const result = { rewardText: amount === null ? null : `+${quotaText(amount, ctx.site.info)}` };
    if (typeof data.checkin_date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(data.checkin_date)) result.periodKey = data.checkin_date;
    return result;
  },
};
