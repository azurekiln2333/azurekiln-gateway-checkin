import { requestJson, cleanMessage, originOf } from "../http.js";
import { GatewayError, fromUpstream, finiteNumber, formatAmount, isoOrNull } from "./common.js";
import { totp } from "../totp.js";
import { BOT_USERNAME, botIdFromEmbed, telegramAuthUrl, telegramEmbedUrl } from "../telegram-auth.js";

/**
 * Sub2API gateway (e.g. ChatflowsAI).
 *
 * Verified protocol (public login bundle + live probes):
 *   POST /api/v1/auth/login          {email,password}            -> {code:0,data:{access_token,refresh_token,expires_in,user}}
 *                                                                   or data {requires_2fa:true,temp_token,user_email_masked}
 *   POST /api/v1/auth/telegram/login {id,first_name,...,hash}    -> same as login (ChatflowsAI Telegram fork)
 *   POST /api/v1/auth/login/2fa      {temp_token,totp_code}      -> same as login
 *   POST /api/v1/auth/refresh        {refresh_token}             -> {code:0,data:{access_token,refresh_token,expires_in}}
 *   GET  /api/v1/auth/me             Bearer                      -> {code:0,data:user}
 *   GET  /api/v1/settings/public                                 -> {code:0,data:{site_name,turnstile_enabled,tg_login_enabled,tg_bot_username,...}}
 *   GET  https://oauth.telegram.org/embed/<bot>?origin=<origin>&request_access=write -> public embed HTML carrying numeric bot_id
 * Refresh tokens rotate: every successful refresh returns a new pair that must be stored at once.
 *
 * Check-in is capability-selected per site, because Sub2API deployments differ:
 *   legacy  GET  /api/checkin/status  -> {can_checkin,checked_in,balance,amount,reward_min,reward_max,period_key}
 *           POST /api/checkin         -> {amount} | 409 already
 *   v1      GET  /api/v1/check-in/status -> {enabled,checked_in_today,today_reward,current_streak,balance}
 *           POST /api/v1/check-in        -> {today_reward} | duplicate answer
 *   redeem  GET/POST /api/v1/redeem/checkin -> {checked_in,reward,date?,balance?}
 * A site whose public bundle keeps check-in on an external page has neither route; the
 * adapter then reports `disabled` with the site's own wording instead of guessing a POST.
 */

const API = "/api/v1";
const TWO_FA_WINDOW_MS = 5 * 60 * 1000;
const CHECKIN_VARIANTS = {
  legacy: { status: "/api/checkin/status", submit: "/api/checkin", shape: "legacy" },
  v1: { status: `${API}/check-in/status`, submit: `${API}/check-in`, shape: "v1" },
  user: { status: `${API}/user/checkin`, submit: `${API}/user/checkin`, shape: "user" },
  redeem: { status: `${API}/redeem/checkin`, submit: `${API}/redeem/checkin`, shape: "redeem" },
};
const DUPLICATE = /already|已签到|重复|今日已/i;
const DISABLED = /not enabled|未启用|未开启|已关闭|没有签到/i;
const TURNSTILE = /turnstile|captcha|人机|验证码/i;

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
  if (/turnstile/i.test(error.message)) {
    return new GatewayError("attention", "站点要求登录人机验证（Turnstile）：请完成验证后重试", {
      needTurnstile: true, turnstileKind: "login",
    });
  }
  if (/captcha|人机|验证码校验/i.test(error.message)) {
    return new GatewayError("attention", `站点要求人机验证，无法自动登录：${error.message}。请在站点网页登录后，用「令牌」方式添加账号`);
  }
  return new GatewayError("attention", `登录失败：${error.message}`);
}

/** Which check-in route family a site speaks, from `site.info` or a live detection. */
function checkinVariant(ctx) {
  const info = ctx.site.info || {};
  const stored = info.checkin;
  if (stored === null) return null;
  if (stored && CHECKIN_VARIANTS[stored.variant]) return CHECKIN_VARIANTS[stored.variant];
  return CHECKIN_VARIANTS.legacy;
}

function rememberVariant(ctx, variant) {
  const info = ctx.site.info || {};
  if (info.checkin?.variant === variant) return;
  info.checkin = { variant };
  ctx.site.info = info;
  if (ctx.mark) ctx.mark.siteInfo = true;
}

/** Public settings control which site-hosted sign-in links to show. */
function loginProviders(data) {
  const telegram = data.tg_login_enabled === true;
  const bot = typeof data.tg_bot_username === "string" ? data.tg_bot_username.trim() : "";
  return {
    telegram: { enabled: telegram, botUsername: telegram && BOT_USERNAME.test(bot) ? bot : "" },
    linuxdo: { enabled: data.linuxdo_oauth_enabled === true },
  };
}

/** Ask every known route family which one this site speaks (no credentials needed). */
async function detectCheckin(ctx) {
  for (const [variant, routes] of Object.entries(CHECKIN_VARIANTS)) {
    const res = await call(ctx, "GET", routes.status);
    if (res.status === 404 || res.status === 405) continue;
    if (res.data?.code === 0 || res.status === 401 || res.data?.code === 401) return { variant };
  }
  return null;
}

async function readStatus(ctx, routes) {
  const res = await call(ctx, "GET", routes.status, { auth: true });
  if (routes.shape === "redeem" && (res.status === 404 || res.status === 405)) {
    throw new GatewayError("missing", "站点没有 redeem 签到接口");
  }
  return unwrap(res, "查询签到状态失败");
}

function emptyStatus(message, enabled) {
  return {
    enabled, checkedIn: false, canCheckin: false, balanceText: null, todayRewardText: null,
    rewardRangeText: null, periodKey: null, checkedInAt: null, nextResetAt: null, message,
  };
}

function legacyStatus(data) {
  if (typeof data.can_checkin !== "boolean" && typeof data.checked_in !== "boolean") {
    throw new GatewayError("upstream", "签到状态数据不完整");
  }
  const checkedIn = typeof data.checked_in === "boolean" ? data.checked_in : !data.can_checkin;
  const min = finiteNumber(data.reward_min);
  const max = finiteNumber(data.reward_max);
  const amount = finiteNumber(data.amount);
  // The legacy status may publish a single fixed round amount instead of a range;
  // keep that visible rather than collapsing it to null.
  const rangeText = min !== null && max !== null
    ? (min !== max ? `${formatAmount(min)} – ${formatAmount(max)}` : formatAmount(max))
    : formatAmount(max ?? min ?? amount);
  return {
    enabled: data.enabled !== false,
    checkedIn,
    canCheckin: data.can_checkin === true && !checkedIn,
    balanceText: formatAmount(data.balance),
    todayRewardText: checkedIn && amount !== null ? `+${formatAmount(amount)}` : null,
    rewardRangeText: rangeText,
    periodKey: typeof data.period_key === "string" ? data.period_key.slice(0, 32) : null,
    checkedInAt: isoOrNull(data.checked_in_at),
    nextResetAt: isoOrNull(data.next_reset_at),
    monthRecords: [],
    lastCheckinDate: checkedIn && isoOrNull(data.checked_in_at) ? isoOrNull(data.checked_in_at).slice(0, 10)
      : typeof data.period_key === "string" ? data.period_key.slice(0, 10) : null,
    message: typeof data.message === "string" ? cleanMessage(data.message) : null,
  };
}

function v1Status(data) {
  if (typeof data.checked_in_today !== "boolean") throw new GatewayError("upstream", "签到状态数据不完整");
  const checkedIn = data.checked_in_today;
  const reward = finiteNumber(data.today_reward);
  const base = finiteNumber(data.base_reward);
  return {
    enabled: data.enabled !== false,
    checkedIn,
    canCheckin: data.enabled !== false && !checkedIn,
    balanceText: formatAmount(data.balance),
    todayRewardText: checkedIn && reward !== null ? `+${formatAmount(reward)}` : null,
    rewardRangeText: formatAmount(reward ?? base),
    periodKey: typeof data.check_in_date === "string" ? data.check_in_date.slice(0, 32) : null,
    checkedInAt: null,
    nextResetAt: null,
    message: typeof data.message === "string" ? cleanMessage(data.message) : null,
  };
}

function rawMessage(res) {
  return typeof res.data?.message === "string" ? res.data.message : "";
}

/** Sub2API fork that keeps a single /api/v1/user/checkin route for status and claim. */
function userStatus(data) {
  const checkedIn = data.claimed_today === true || data.checked_in === true;
  const amount = finiteNumber(data.amount);
  const total = finiteNumber(data.total_amount);
  return {
    enabled: data.enabled !== false,
    checkedIn,
    canCheckin: data.enabled !== false && !checkedIn,
    balanceText: formatAmount(data.balance),
    todayRewardText: checkedIn && amount !== null ? `+${formatAmount(amount)}` : null,
    rewardRangeText: formatAmount(amount),
    periodKey: null,
    checkedInAt: null,
    nextResetAt: null,
    message: checkedIn && total !== null ? `累计已领 ${formatAmount(total)}` : null,
  };
}

/** The redeem page exposes a Boolean claim flag and a configured daily reward. */
function redeemStatus(data) {
  const reward = finiteNumber(data.reward);
  const balance = finiteNumber(data.balance);
  let date = null;
  if (data.date !== undefined && data.date !== null) {
    if (typeof data.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(data.date)
      || isoOrNull(`${data.date}T00:00:00.000Z`)?.slice(0, 10) !== data.date) {
      throw new GatewayError("upstream", "签到状态日期无效");
    }
    date = data.date;
  }
  if (typeof data.checked_in !== "boolean" || reward === null || reward < 0
    || (data.balance !== undefined && data.balance !== null && balance === null)) {
    throw new GatewayError("upstream", "签到状态数据不完整");
  }
  return {
    enabled: reward > 0,
    checkedIn: data.checked_in,
    canCheckin: reward > 0 && !data.checked_in,
    balanceText: formatAmount(balance),
    todayRewardText: data.checked_in ? `+${formatAmount(reward)}` : null,
    rewardRangeText: formatAmount(reward),
    periodKey: date,
    checkedInAt: null,
    nextResetAt: null,
    monthRecords: [],
    lastCheckinDate: data.checked_in ? date : null,
    message: reward > 0 ? null : "站点未开启签到功能",
  };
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
    return Boolean(ctx.creds.telegram) || Boolean(ctx.creds.username && ctx.creds.password);
  },

  clearAccess(ctx) {
    ctx.session.accessToken = "";
    ctx.session.expiresAt = 0;
  },

  async probe(ctx) {
    const res = await call(ctx, "GET", `${API}/settings/public`);
    if (res.data?.code !== 0) {
      throw new GatewayError("upstream", "这不像是 Sub2API 站点（/api/v1/settings/public 无效）");
    }
    const data = res.data.data || {};
    const name = typeof data.site_name === "string" ? data.site_name.slice(0, 40) : "";
    const info = {
      systemName: name,
      turnstile: data.turnstile_enabled === true,
      // A public identifier, not proof that this panel's hostname is authorized.
      turnstileSiteKey: typeof data.turnstile_site_key === "string" ? data.turnstile_site_key.trim().slice(0, 256) : "",
      ...loginProviders(data),
      checkin: await detectCheckin(ctx),
    };
    return { name, info };
  },

  /** Read public site settings and Telegram's public embed page to build an authorization URL. */
  async telegramStart(ctx) {
    const res = await call(ctx, "GET", `${API}/settings/public`);
    if (res.data?.code !== 0) {
      throw new GatewayError("upstream", "读取站点公开设置失败，无法发起 Telegram 登录");
    }
    const providers = loginProviders(res.data.data || {});
    if (!providers.telegram.enabled || !providers.telegram.botUsername) {
      throw new GatewayError("disabled", "该站点没有开启 Telegram 登录");
    }
    const botUsername = providers.telegram.botUsername;
    const siteOrigin = originOf(ctx.site.baseUrl);
    const embedUrl = telegramEmbedUrl({ botUsername, siteOrigin });
    let embed;
    try {
      embed = await requestJson(embedUrl, {
        headers: { Referer: `${siteOrigin}/` },
        timeoutMs: ctx.timeoutMs,
        fetchImpl: ctx.fetch,
      });
    } catch (error) {
      throw fromUpstream(error);
    }
    const botId = embed.status === 200 ? botIdFromEmbed(embed.text) : null;
    if (!botId) {
      throw new GatewayError("upstream", "Telegram 没有返回该站点的登录机器人（可能未绑定域名）");
    }
    // Prefer a script-free plain-text route on the site so `#tgAuthResult=...`
    // remains intact in the browser address bar for the user to copy.
    const robotsUrl = `${ctx.site.baseUrl}/robots.txt`;
    let returnTo = `${ctx.site.baseUrl}${API}/settings/public`;
    try {
      const robots = await requestJson(robotsUrl, {
        headers: { Origin: siteOrigin, Referer: `${siteOrigin}/` },
        timeoutMs: ctx.timeoutMs,
        fetchImpl: ctx.fetch,
      });
      const contentType = String(robots.headers?.get?.("content-type") || "").toLowerCase();
      if (robots.status === 200 && contentType.startsWith("text/plain")) returnTo = robotsUrl;
    } catch {
      // Fall back to the public settings JSON endpoint on any probe failure.
    }
    const authUrl = telegramAuthUrl({ botId, siteOrigin, returnTo });
    return { authUrl, returnTo, botUsername };
  },

  async login(ctx, { code = "" } = {}) {
    const pending = ctx.takePending();
    let data;
    let source = pending?.source || "password";
    if (pending?.token) {
      const otp = code || (ctx.creds.totp ? totp(ctx.creds.totp) : "");
      if (!otp) throw new GatewayError("attention", "该账号开启了两步验证：请输入一次验证码", { needCode: true });
      data = await finishTwoFactor(ctx, pending.token, otp);
    } else if (ctx.creds.telegram) {
      const auth = ctx.creds.telegram;
      ctx.rememberSecrets?.(auth.hash);
      ctx.creds.telegram = null;
      source = "telegram";
      const res = await call(ctx, "POST", `${API}/auth/telegram/login`, { body: auth });
      if (res.status === 404 || res.status === 405) {
        throw new GatewayError("attention", "站点没有 Telegram 登录接口");
      }
      try {
        data = unwrap(res, "Telegram 授权登录失败");
      } catch (error) {
        if (error.kind === "transient") throw error;
        throw new GatewayError("attention", `Telegram 授权登录失败：${error.message}`);
      }
      if (data.requires_2fa === true) {
        const temp = typeof data.temp_token === "string" ? data.temp_token : "";
        if (!temp) throw new GatewayError("upstream", "两步验证响应缺少临时凭据");
        ctx.setPending({ token: temp, expiresAt: Date.now() + TWO_FA_WINDOW_MS, source });
        const otp = code || (ctx.creds.totp ? totp(ctx.creds.totp) : "");
        if (!otp) {
          throw new GatewayError("attention", "该账号开启了两步验证：填写 2FA 密钥可全自动登录，或输入一次验证码", { needCode: true });
        }
        data = await finishTwoFactor(ctx, temp, otp);
      }
    } else {
      if (!this.canLogin(ctx)) throw new GatewayError("attention", "未保存邮箱和密码，无法自动登录");
      source = "password";
      const input = ctx.creds.turnstile;
      const answer = typeof input === "string" ? input.trim() : "";
      ctx.rememberSecrets?.(answer);
      ctx.creds.turnstile = "";
      const res = await call(ctx, "POST", `${API}/auth/login`, {
        body: { email: ctx.creds.username, password: ctx.creds.password, ...(answer ? { turnstile_token: answer } : {}) },
      });
      try {
        data = unwrap(res, "登录失败");
      } catch (error) {
        throw loginFailure(error);
      }
      if (data.requires_2fa === true) {
        const temp = typeof data.temp_token === "string" ? data.temp_token : "";
        if (!temp) throw new GatewayError("upstream", "两步验证响应缺少临时凭据");
        // Retain the issued token before an inline code can be rejected.
        ctx.setPending({ token: temp, expiresAt: Date.now() + TWO_FA_WINDOW_MS, source });
        const otp = code || (ctx.creds.totp ? totp(ctx.creds.totp) : "");
        if (!otp) {
          throw new GatewayError("attention", "该账号开启了两步验证：填写 2FA 密钥可全自动登录，或输入一次验证码", { needCode: true });
        }
        data = await finishTwoFactor(ctx, temp, otp);
      }
    }
    adopt(ctx, data);
    ctx.session.source = source;
    if (ctx.clearPending) ctx.clearPending();
    else ctx.takePending(); // Legacy contexts consume on read and have no clear hook.
    ctx.note("login", true, source === "telegram" ? "Telegram 授权登录成功" : "账号密码登录成功");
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
    const info = ctx.site.info || {};
    const variant = checkinVariant(ctx);
    let data;
    if (!variant) {
      // Older probes recorded null before the redeem family was supported.
      // Recheck only this newly recognised safe GET, never discover by POST.
      try {
        data = await readStatus(ctx, CHECKIN_VARIANTS.redeem);
        const status = redeemStatus(data);
        rememberVariant(ctx, "redeem");
        return status;
      } catch (error) {
        if (error.kind !== "missing") throw error;
        return emptyStatus("该站点使用外部自定义签到页面，网关无法自动签到；请在站点页面手动签到", false);
      }
    }
    let used = CHECKIN_VARIANTS[info.checkin?.variant] ? info.checkin.variant : null;
    try {
      data = await readStatus(ctx, variant);
    } catch (error) {
      if (error.kind !== "missing") throw error;
      // Route family moved (or was never detected): try every other family once, then remember it.
      const order = Object.keys(CHECKIN_VARIANTS).filter((key) => key !== (used ?? "legacy"));
      used = null;
      for (const other of order) {
        try {
          data = await readStatus(ctx, CHECKIN_VARIANTS[other]);
          if (other === "redeem") redeemStatus(data);
          rememberVariant(ctx, other);
          used = other;
          break;
        } catch (second) {
          if (second.kind !== "missing") throw second;
        }
      }
      if (used === null) {
        info.checkin = null;
        if (ctx.mark) ctx.mark.siteInfo = true;
        throw new GatewayError("disabled", "该站点没有标准签到接口（可能使用外部签到页面），无法自动签到");
      }
    }
    if (data.user_id !== undefined && data.user_id !== null) ctx.session.userId = String(data.user_id);
    if (typeof data.email === "string" && data.email) ctx.session.email = data.email;
    if (used === "legacy" || (used === null && variant === CHECKIN_VARIANTS.legacy)) return legacyStatus(data);
    if (used === "user") return userStatus(data);
    if (used === "redeem") return redeemStatus(data);
    return v1Status(data);
  },

  async checkin(ctx) {
    const info = ctx.site.info || {};
    if (info.checkin === null) throw new GatewayError("disabled", "该站点没有标准签到接口，无法自动签到");
    const variant = checkinVariant(ctx);
    const res = await call(ctx, "POST", variant.submit, { auth: true });
    let data;
    try {
      data = unwrap(res, "签到失败");
    } catch (error) {
      const raw = `${error.message} ${rawMessage(res)}`;
      if (DUPLICATE.test(raw)) throw new GatewayError("already", "今天已经签到过了");
      if (DISABLED.test(raw)) throw new GatewayError("disabled", "站点未开启签到功能");
      if (TURNSTILE.test(raw)) throw new GatewayError("attention", "站点要求人机验证，无法自动签到");
      throw error;
    }
    if (variant.shape === "redeem") {
      if (DUPLICATE.test(rawMessage(res))) throw new GatewayError("already", "今天已经签到过了");
      const status = redeemStatus(data);
      if (!status.checkedIn) throw new GatewayError("upstream", "签到未生效");
      return { rewardText: status.todayRewardText };
    }
    const amount = finiteNumber(data.today_reward ?? data.amount ?? data.reward);
    const rewardText = amount === null ? null : `+${formatAmount(amount)}`;
    // The single-route fork answers with the fresh status and flags an unknown outcome by reason.
    if (variant.shape === "user") {
      const reason = typeof data.reason === "string" ? data.reason : "";
      if (DUPLICATE.test(reason)) throw new GatewayError("already", "今天已经签到过了");
      if (reason && reason !== "OK" && data.claimed_today !== true) {
        const safeReason = ctx.safeMessage?.(reason) ?? reason;
        throw new GatewayError("upstream", `签到未生效：${cleanMessage(safeReason).slice(0, 80)}`);
      }
    }
    return { rewardText };
  },
};
