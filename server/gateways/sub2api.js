import { requestJson, cleanMessage, originOf } from "../http.js";
import { GatewayError, fromUpstream, finiteNumber, formatAmount, isoOrNull } from "./common.js";
import { totp } from "../totp.js";

/**
 * Sub2API gateway (e.g. ChatflowsAI).
 *
 * Verified protocol (public login bundle + live probes):
 *   POST /api/v1/auth/login       {email,password}           -> {code:0,data:{access_token,refresh_token,expires_in,user}}
 *                                                              or data {requires_2fa:true,temp_token,user_email_masked}
 *   POST /api/v1/auth/login/2fa   {temp_token,totp_code}     -> same as login
 *   POST /api/v1/auth/refresh     {refresh_token}            -> {code:0,data:{access_token,refresh_token,expires_in}}
 *   GET  /api/v1/auth/me          Bearer                     -> {code:0,data:user}
 *   GET  /api/v1/settings/public                             -> {code:0,data:{site_name,turnstile_enabled,...}}
 *   GET  /api/checkin/status      Bearer                     -> {code:0,data:{can_checkin,checked_in,balance,...}}
 *   POST /api/checkin             Bearer                     -> {code:0,data:{amount}} | 409 already
 * Refresh tokens rotate: every successful refresh returns a new pair that must be stored at once.
 */

const API = "/api/v1";
const TWO_FA_WINDOW_MS = 5 * 60 * 1000;

function jwtExpiry(token) {
  const part = String(token || "").split(".")[1];
  if (!part) return 0;
  try {
    const payload = JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
    return Number.isFinite(payload.exp) ? payload.exp * 1000 : 0;
  } catch {
    return 0;
  }
}

async function call(ctx, method, path, { body, auth = false } = {}) {
  const headers = {
    Origin: originOf(ctx.site.baseUrl),
    Referer: `${ctx.site.baseUrl}/`,
    "X-User-UI-Request": "1",
  };
  if (auth) headers.Authorization = `Bearer ${ctx.session.accessToken}`;
  try {
    return await requestJson(ctx.site.baseUrl + path, {
      method, headers, body, timeoutMs: ctx.timeoutMs, fetchImpl: ctx.fetch,
    });
  } catch (error) {
    throw fromUpstream(error);
  }
}

/** Unwrap {code:0,data}; map failures to GatewayError kinds. */
function unwrap(res, fallback) {
  const { status, data } = res;
  if (data && data.code === 0) return data.data && typeof data.data === "object" ? data.data : {};
  const message = cleanMessage(data?.message, `${fallback}（HTTP ${status}）`);
  const code = data?.code;
  if (status === 401 || code === 401) throw new GatewayError("auth", message, { status: 401 });
  if (status === 409 || code === 409) throw new GatewayError("already", message);
  if (status === 429 || code === 429 || status >= 500) throw new GatewayError("transient", message);
  if (status === 404 && !data) throw new GatewayError("missing", `${fallback}：站点没有这个接口（HTTP 404）`);
  throw new GatewayError("upstream", message, { status });
}

function loginFailure(error) {
  if (error.kind === "transient") return error;
  if (/turnstile|captcha|人机|验证码校验/i.test(error.message)) {
    return new GatewayError("attention", `站点要求人机验证，无法自动登录：${error.message}`);
  }
  return new GatewayError("attention", `登录失败：${error.message}`);
}

function adopt(ctx, data) {
  const s = ctx.session;
  const access = typeof data.access_token === "string" ? data.access_token.trim() : "";
  if (!access) throw new GatewayError("upstream", "站点响应缺少访问令牌");
  s.accessToken = access;
  s.issuedAt = Date.now();
  if (typeof data.refresh_token === "string" && data.refresh_token.trim()) s.refreshToken = data.refresh_token.trim();
  const expiresIn = finiteNumber(data.expires_in);
  s.expiresAt = expiresIn && expiresIn > 0 ? Date.now() + expiresIn * 1000 : jwtExpiry(access);
  const user = data.user && typeof data.user === "object" ? data.user : null;
  if (user) {
    if (user.id !== undefined && user.id !== null) s.userId = String(user.id);
    if (typeof user.email === "string") s.email = user.email;
    if (typeof user.username === "string") s.username = user.username;
  }
}

async function finishTwoFactor(ctx, tempToken, code) {
  const res = await call(ctx, "POST", `${API}/auth/login/2fa`, { body: { temp_token: tempToken, totp_code: code } });
  try {
    return unwrap(res, "两步验证失败");
  } catch (error) {
    throw loginFailure(error);
  }
}

export const sub2api = {
  id: "sub2api",
  label: "Sub2API",

  hasSession(ctx) {
    return Boolean(ctx.session.accessToken);
  },

  canRefresh(ctx) {
    return Boolean(ctx.session.refreshToken);
  },

  canLogin(ctx) {
    return Boolean(ctx.creds.username && ctx.creds.password);
  },

  clearAccess(ctx) {
    ctx.session.accessToken = "";
    ctx.session.expiresAt = 0;
  },

  async probe(ctx) {
    const info = { checkin: null };
    let name = "";
    const res = await call(ctx, "GET", `${API}/settings/public`);
    if (res.data?.code !== 0) {
      throw new GatewayError("upstream", "这不像是 Sub2API 站点（/api/v1/settings/public 无效）");
    }
    const data = res.data.data || {};
    name = typeof data.site_name === "string" ? data.site_name.slice(0, 40) : "";
    info.systemName = name;
    info.turnstile = data.turnstile_enabled === true;
    try {
      const status = await call(ctx, "GET", "/api/checkin/status");
      info.checkin = status.status === 401 || status.data?.code === 401 || status.data?.code === 0;
    } catch {
      info.checkin = null;
    }
    return { name, info };
  },

  async login(ctx, { code = "" } = {}) {
    const pending = ctx.takePending();
    let data;
    if (code && pending?.token) {
      data = await finishTwoFactor(ctx, pending.token, code);
    } else {
      if (!this.canLogin(ctx)) throw new GatewayError("attention", "未保存邮箱和密码，无法自动登录");
      const res = await call(ctx, "POST", `${API}/auth/login`, {
        body: { email: ctx.creds.username, password: ctx.creds.password },
      });
      try {
        data = unwrap(res, "登录失败");
      } catch (error) {
        throw loginFailure(error);
      }
      if (data.requires_2fa === true) {
        const temp = typeof data.temp_token === "string" ? data.temp_token : "";
        if (!temp) throw new GatewayError("upstream", "两步验证响应缺少临时凭据");
        const otp = code || (ctx.creds.totp ? totp(ctx.creds.totp) : "");
        if (!otp) {
          ctx.setPending({ token: temp, expiresAt: Date.now() + TWO_FA_WINDOW_MS });
          throw new GatewayError("attention", "该账号开启了两步验证：填写 2FA 密钥可全自动登录，或输入一次验证码", { needCode: true });
        }
        data = await finishTwoFactor(ctx, temp, otp);
      }
    }
    adopt(ctx, data);
    ctx.note("login", true, "账号密码登录成功");
  },

  async refresh(ctx) {
    if (!ctx.session.refreshToken) throw new GatewayError("auth", "没有 Refresh Token");
    const res = await call(ctx, "POST", `${API}/auth/refresh`, { body: { refresh_token: ctx.session.refreshToken } });
    let data;
    try {
      data = unwrap(res, "续期失败");
    } catch (error) {
      if (error.kind === "auth" || (error.kind === "upstream" && [400, 403].includes(res.status))) {
        ctx.session.refreshToken = "";
        ctx.note("refresh", false, `Refresh Token 已失效：${error.message}`);
        throw new GatewayError("auth", "Refresh Token 已失效");
      }
      throw error;
    }
    adopt(ctx, data);
    ctx.note("refresh", true, "已用 Refresh Token 续期");
  },

  async identify(ctx) {
    const res = await call(ctx, "GET", `${API}/auth/me`, { auth: true });
    const user = unwrap(res, "读取账号信息失败");
    if (user.id !== undefined && user.id !== null) ctx.session.userId = String(user.id);
    if (typeof user.email === "string") ctx.session.email = user.email;
    if (typeof user.username === "string") ctx.session.username = user.username;
    return user;
  },

  async status(ctx) {
    const res = await call(ctx, "GET", "/api/checkin/status", { auth: true });
    let data;
    try {
      data = unwrap(res, "查询签到状态失败");
    } catch (error) {
      if (error.kind === "missing") throw new GatewayError("disabled", "该站点没有签到功能");
      throw error;
    }
    if (typeof data.can_checkin !== "boolean") throw new GatewayError("upstream", "签到状态数据不完整");
    if (data.user_id !== undefined && data.user_id !== null) ctx.session.userId = String(data.user_id);
    if (typeof data.email === "string" && data.email) ctx.session.email = data.email;
    const checkedIn = typeof data.checked_in === "boolean" ? data.checked_in : !data.can_checkin;
    const min = finiteNumber(data.reward_min);
    const max = finiteNumber(data.reward_max);
    return {
      enabled: true,
      checkedIn,
      canCheckin: data.can_checkin === true && !checkedIn,
      balanceText: formatAmount(data.balance),
      todayRewardText: checkedIn && finiteNumber(data.amount) !== null ? `+${formatAmount(data.amount)}` : null,
      rewardRangeText: min !== null && max !== null && min !== max
        ? `${formatAmount(min)} – ${formatAmount(max)}` : formatAmount(max ?? min),
      periodKey: typeof data.period_key === "string" ? data.period_key.slice(0, 32) : null,
      checkedInAt: isoOrNull(data.checked_in_at),
      nextResetAt: isoOrNull(data.next_reset_at),
      // Sub2API exposes no per-day list; the locally recorded timeline fills the
      // calendar and `periodKey` is the current cycle key.
      monthRecords: [],
      lastCheckinDate: checkedIn && isoOrNull(data.checked_in_at)
        ? isoOrNull(data.checked_in_at).slice(0, 10)
        : (typeof data.period_key === "string" ? data.period_key.slice(0, 10) : null),
      message: typeof data.message === "string" ? cleanMessage(data.message) : null,
    };
  },

  async checkin(ctx) {
    const res = await call(ctx, "POST", "/api/checkin", { auth: true });
    const data = unwrap(res, "签到失败");
    const amount = finiteNumber(data.amount);
    return { rewardText: amount === null ? null : `+${formatAmount(amount)}` };
  },
};
