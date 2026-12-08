import crypto from "node:crypto";
import { requestJson, cleanMessage, originOf, CookieJar } from "../http.js";
import { GatewayError, fromUpstream, finiteNumber, formatAmount } from "./common.js";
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
 * The one-shot Turnstile answer for this operation. The agreed cross-branch
 * contract puts it on `ctx.creds.turnstile`: engine writes it right after
 * building the context and the persist step never copies it, so it stays
 * inside this single operation.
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

async function call(ctx, method, path, { body, refresh = false } = {}) {
  try {
    return await requestJson(ctx.site.baseUrl + path, {
      method, headers: headers(ctx, { refresh }), body, jar: ctx.session.cookies,
      timeoutMs: ctx.timeoutMs, fetchImpl: ctx.fetch,
    });
  } catch (error) {
    throw fromUpstream(error);
  }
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

/** Sites whose daily credit comes from a fresh password login instead of /api/user/checkin. */
function loginCheckin(ctx) {
  return ctx.site.info?.loginCheckin === true;
}

function dayKey(timezone, now = Date.now()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: timezone || "Asia/Shanghai" })
    .format(new Date(now));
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
    if (typeof user.checked_in === "boolean") ctx.mark.granted = user.checked_in;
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

function currentMonth(timezone, now = Date.now()) {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit" })
    .formatToParts(new Date(now));
  const get = (type) => parts.find((item) => item.type === type)?.value;
  return `${get("year")}-${get("month")}`;
}

/**
 * The upstream day may differ from the panel day by one, so a check-in record for
 * "today" can live in the panel's previous or next month. Return the panel month
 * first so the common case needs a single request.
 */
function candidateMonths(ctx) {
  const now = nowMs(ctx);
  const months = [];
  for (const offset of [0, -1, 1]) {
    const month = currentMonth(ctx.timezone, now + offset * 86400000);
    if (!months.includes(month)) months.push(month);
  }
  return months;
}

/** Date keys the upstream could call "today" when it runs on another clock. */
function todayWindow(ctx) {
  const now = nowMs(ctx);
  const days = new Set();
  for (const offset of [-1, 0, 1]) days.add(dayKey(ctx.timezone, now + offset * 86400000));
  return days;
}

async function completeFlow(ctx, flowToken, code) {
  const res = await call(ctx, "POST", withTurnstile("/api/user/login/verify", turnstileOf(ctx)), { body: { flow_token: flowToken, method: "2fa", code } });
  try {
    return unwrap(res, "两步验证失败");
  } catch (error) {
    throw loginFailure(error);
  }
}

async function completeLegacy2fa(ctx, code) {
  const res = await call(ctx, "POST", withTurnstile("/api/user/login/2fa", turnstileOf(ctx)), { body: { code } });
  try {
    return unwrap(res, "两步验证失败");
  } catch (error) {
    throw loginFailure(error);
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
  // trustworthy post-login balance, otherwise re-read the profile.
  const reported = finiteNumber(loginData?.quota);
  const after = reported !== null && reported > 0 ? reported : await quotaOf(ctx).catch(() => null);
  const delta = before !== null && after !== null ? after - before : null;
  const rewardText = delta !== null && delta > 0 ? `+${quotaText(delta, ctx.site.info)}` : null;
  const at = new Date().toISOString();
  const granted = loginData?.checked_in;
  // Report a login that earned nothing before recording the mark, so a failure can never
  // look like today's check-in on the next status read.
  if (granted === false && rewardText === null) {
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
      passwordLogin: d.password_login_enabled !== false,
      encryption: d.password_login_encryption_enabled === true,
      quotaPerUnit: finiteNumber(d.quota_per_unit),
      quotaDisplayType: typeof d.quota_display_type === "string" ? d.quota_display_type : (d.display_in_currency === false ? "TOKENS" : "USD"),
      usdExchangeRate: finiteNumber(d.usd_exchange_rate),
      customCurrencySymbol: typeof d.custom_currency_symbol === "string" ? d.custom_currency_symbol.slice(0, 4) : "",
      customCurrencyRate: finiteNumber(d.custom_currency_exchange_rate),
      checkinEnabled: d.checkin_enabled === true,
      powEnabled: d.pow_enabled === true,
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
    let data;
    if (code && pending?.type === "flow") {
      data = await completeFlow(ctx, pending.token, code);
    } else if (code && pending?.type === "legacy") {
      data = await completeLegacy2fa(ctx, code);
    } else {
      if (!this.canLogin(ctx)) throw new GatewayError("attention", "未保存用户名和密码，无法自动登录");
      const s = ctx.session;
      s.cookies = new CookieJar();
      s.accessToken = "";
      s.sessionId = "";
      s.expiresAt = 0;
      const key = await encryptionKey(ctx);
      const body = { username: ctx.creds.username, ...(key ? encryptPassword(ctx.creds.password, key) : { password: ctx.creds.password }) };
      const res = await call(ctx, "POST", withTurnstile("/api/user/login", turnstileOf(ctx)), { body });
      try {
        data = unwrap(res, "登录失败");
      } catch (error) {
        throw loginFailure(error);
      }
      const otp = () => code || (ctx.creds.totp ? totp(ctx.creds.totp) : "");
      if (data.require_verification === true) {
        const flow = typeof data.flow_token === "string" ? data.flow_token : "";
        const methods = Array.isArray(data.methods) ? data.methods : [];
        const twoFa = methods.some((item) => item?.method === "2fa" && item.available !== false);
        if (!flow) throw new GatewayError("upstream", "登录验证响应缺少 flow_token");
        if (!twoFa) throw new GatewayError("attention", "站点只允许 Passkey 验证，无法自动登录；请改用「令牌」方式添加");
        const value = otp();
        if (!value) {
          ctx.setPending({ type: "flow", token: flow, expiresAt: Date.now() + FLOW_WINDOW_MS });
          throw new GatewayError("attention", "该账号开启了两步验证：填写 2FA 密钥可全自动登录，或输入一次验证码", { needCode: true });
        }
        data = await completeFlow(ctx, flow, value);
      } else if (data.require_2fa === true) {
        const value = otp();
        if (!value) {
          ctx.setPending({ type: "legacy", token: "cookie", expiresAt: Date.now() + FLOW_WINDOW_MS });
          throw new GatewayError("attention", "该账号开启了两步验证：填写 2FA 密钥可全自动登录，或输入一次验证码", { needCode: true });
        }
        data = await completeLegacy2fa(ctx, value);
      }
    }
    adopt(ctx, data);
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
    const months = candidateMonths(ctx);
    const today = todayWindow(ctx);
    const records = [];
    let data = null;
    let disabledMessage = "";
    // The upstream computes `checked_in_today` from an exact date match, and a
    // record only ever carries the upstream's own day. So the newest record is
    // today's reward *only if every month that could hold that day was read*.
    let complete = true;
    for (let index = 0; index < months.length; index += 1) {
      const res = await call(ctx, "GET", `/api/user/checkin?month=${months[index]}`);
      let page;
      try {
        page = unwrap(res, "查询签到状态失败");
      } catch (error) {
        const unavailable = error.kind === "missing" || (error.kind === "upstream" && DISABLED.test(error.raw || ""));
        if (unavailable) {
          if (index === 0) {
            disabledMessage = error.kind === "missing" ? "该站点版本没有签到功能" : "站点未开启签到功能";
            data = null;
          }
          break;
        }
        // Only the panel month is authoritative for existence; any other failure
        // makes today's record unverified, so we must not attribute an old one.
        if (index === 0) throw error;
        complete = false;
        break;
      }
      if (index === 0) data = page;
      const stats = page.stats && typeof page.stats === "object" ? page.stats : {};
      if (Array.isArray(stats.records)) {
        for (const item of stats.records) if (item && typeof item === "object") records.push(item);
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
        rewardRangeText: null, periodKey: null, checkedInAt: null, nextResetAt: null, message: disabledMessage,
      };
    }
    const stats = data.stats && typeof data.stats === "object" ? data.stats : {};
    const enabled = data.enabled !== false;
    const checkedIn = stats.checked_in_today === true;
    const latest = records.reduce((best, item) => (String(item.checkin_date || "") > String(best?.checkin_date || "") ? item : best), null);
    const latestDate = latest ? String(latest.checkin_date || "") : "";
    // Trust the newest record only when every candidate month was read and its
    // date can be the upstream "today"; otherwise it may be an older day's reward.
    const todayRecord = checkedIn && complete && latest && today.has(latestDate) ? latest : null;
    const min = finiteNumber(data.min_quota);
    const max = finiteNumber(data.max_quota);
    return {
      enabled,
      checkedIn,
      canCheckin: enabled && !checkedIn,
      balanceText,
      todayRewardText: checkedIn && todayRecord ? `+${quotaText(todayRecord.quota_awarded, ctx.site.info)}` : null,
      rewardRangeText: min !== null && max !== null
        ? (min === max ? quotaText(min, ctx.site.info) : `${quotaText(min, ctx.site.info)} – ${quotaText(max, ctx.site.info)}`)
        : null,
      periodKey: checkedIn && todayRecord?.checkin_date ? String(todayRecord.checkin_date).slice(0, 32) : null,
      checkedInAt: null,
      nextResetAt: null,
      message: enabled ? null : "站点未开启签到功能",
    };
  },

  async checkin(ctx) {
    if (loginCheckin(ctx)) return loginCheckinSubmit(ctx);
    const res = await call(ctx, "POST", withTurnstile("/api/user/checkin", turnstileOf(ctx)), { body: {} });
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
    return { rewardText: amount === null ? null : `+${quotaText(amount, ctx.site.info)}` };
  },
};
