import crypto from "node:crypto";
import http from "node:http";
import { pathToFileURL } from "node:url";
import { totp } from "../../server/totp.js";
import { PASSWORD, TOTP_SECRET, UPSTREAMS, USERS } from "./test-data.js";

/** Real HTTP upstreams, deliberately separate origins for the two gateway types.
 * No application endpoints are stubbed. Control routes alter only this fake service.
 */
export function createMockUpstream(gateway) {
  let accounts;
  let pending;
  let notifications;
  let providers;
  const reset = () => {
    notifications = [];
    providers = {};
    pending = new Map();
    accounts = new Map(USERS[gateway].map((user) => [user.username, {
      user, access: "", refresh: "", cookie: "", sid: "", checkedIn: false,
      balance: gateway === "sub2api" ? 12.5 : 1000000,
      require2fa: gateway === "sub2api", mode: "cookie", duplicateNext: false,
      checkinDelayMs: 0, enabled: true, variant: "legacy", checkinRoute: "standard",
      counts: { login: 0, twoFactor: 0, refresh: 0, status: 0, checkin: 0, rejectedAuth: 0 },
    }]));
  };
  reset();
  const token = (kind) => `mock-${kind}-${crypto.randomUUID()}`;
  const day = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai" }).format(new Date());
  const send = (res, status, body, headers = {}) => {
    res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store", ...headers });
    res.end(JSON.stringify(body));
  };
  const ok = (res, data, headers = {}) => send(res, 200,
    gateway === "sub2api" ? { code: 0, data } : { success: true, message: "", data }, headers);
  const fail = (res, status, message) => send(res, status,
    gateway === "sub2api" ? { code: status, message } : { success: false, message });
  const cookies = (req) => Object.fromEntries((req.headers.cookie || "").split(";").filter((item) => item.includes("="))
    .map((item) => item.trim().split(/=(.*)/s).slice(0, 2)));
  const issue = (res, account, extra = {}) => {
    account.access = token("access");
    account.refresh = token("refresh");
    if (gateway === "sub2api") {
      return ok(res, { access_token: account.access, refresh_token: account.refresh,
        expires_in: 3600, token_type: "Bearer", user: account.user });
    }
    const user = { ...account.user, quota: account.balance, ...extra };
    if (account.mode === "cookie") {
      account.cookie = token("session");
      return ok(res, user, { "Set-Cookie": `session=${account.cookie}; HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000` });
    }
    account.sid ||= token("sid");
    return ok(res, { access_token: account.access, access_expires_at: Math.floor(Date.now() / 1000) + 3600,
      token_type: "Bearer", session: { sid: account.sid }, user },
    { "Set-Cookie": `new_api_refresh=${account.refresh}; HttpOnly; SameSite=Lax; Path=/api/user/auth` });
  };
  const authenticated = (req) => {
    const bearer = req.headers.authorization;
    const cookie = cookies(req).session;
    return [...accounts.values()].find((account) => {
      const matches = bearer ? bearer === `Bearer ${account.access}` && account.access
        : gateway === "newapi" && cookie && account.cookie === cookie;
      if (!matches) return false;
      if (gateway === "newapi" && req.headers["new-api-user"] !== String(account.user.id)) return false;
      if (gateway === "newapi" && account.mode !== "cookie" && req.headers["x-auth-session"] !== account.sid) return false;
      return true;
    });
  };
  const bodyOf = async (req) => {
    let text = "";
    for await (const chunk of req) {
      text += chunk;
      if (text.length > 65536) throw new Error("body too large");
    }
    return text ? JSON.parse(text) : {};
  };
  const summary = () => Object.fromEntries([...accounts].map(([name, account]) => [name, {
    checkedIn: account.checkedIn, balance: account.balance, counts: { ...account.counts },
  }]));
  /** Sub2API check-in route families. `legacy` is ChatflowsAI's pair; the others only exist when enabled. */
  const checkinRoutes = (account) => {
    if (gateway !== "sub2api") return null;
    if (account.variant === "v1") return { status: "/api/v1/check-in/status", submit: "/api/v1/check-in", family: "v1" };
    if (account.variant === "user") return { status: "/api/v1/user/checkin", submit: "/api/v1/user/checkin", family: "user" };
    return { status: "/api/checkin/status", submit: "/api/checkin", family: "legacy" };
  };
  const userRouteStatus = (account) => ({
    enabled: account.enabled, claimed_today: account.checkedIn, amount: 25,
    balance: account.balance, total_count: account.checkedIn ? 2 : 1, total_amount: account.checkedIn ? 50 : 25,
  });
  const v1RouteStatus = (account) => ({
    enabled: account.enabled, checked_in_today: account.checkedIn, today_reward: 25, base_reward: 25,
    current_streak: 1, check_in_date: day(), balance: account.balance,
  });
  const loginAsCheckin = (account) => gateway === "newapi" && account.checkinRoute === "login";

  async function handle(req, res) {
    const url = new URL(req.url, UPSTREAMS[gateway].url);
    const route = `${req.method} ${url.pathname}`;
    if (route === "GET /__health") return send(res, 200, { ok: true, gateway });
    if (route === "POST /notifications/receive") {
      notifications.push({ body: await bodyOf(req), headers: { "x-notify-secret": req.headers["x-notify-secret"] || "" } });
      return send(res, 200, { ok: true });
    }
    if (route === "POST /notifications/reject") return send(res, 503, { message: "synthetic receiver failure" });
    if (url.pathname.startsWith("/__control")) {
      // Browser pages on other origins cannot drive test controls.
      if (req.headers.origin && req.headers.origin !== UPSTREAMS[gateway].url) return fail(res, 403, "control origin rejected");
      if (route === "POST /__control/reset") {
        reset();
        return send(res, 200, { ok: true });
      }
      if (route === "GET /__control/notifications") return send(res, 200, { notifications });
      if (route === "GET /__control") return send(res, 200, summary());
      if (route === "POST /__control") {
        const body = await bodyOf(req);
        if (body.telegram !== undefined) {
          providers.tg_login_enabled = body.telegram === true;
          providers.tg_bot_username = "fixture_bot";
        }
        if (body.linuxdo !== undefined) providers.linuxdo_oauth_enabled = body.linuxdo === true;
        const targets = body.username ? [accounts.get(body.username)] : [...accounts.values()];
        if (targets.some((item) => !item)) return fail(res, 400, "unknown mock user");
        for (const account of targets) {
          for (const key of ["checkedIn", "balance", "require2fa", "mode", "duplicateNext", "checkinDelayMs", "enabled", "variant", "checkinRoute"]) {
            if (body[key] !== undefined) account[key] = body[key];
          }
          if (body.invalidateAccess) { account.access = ""; account.cookie = ""; }
          if (body.revokeRefresh) account.refresh = "";
        }
        return send(res, 200, summary());
      }
      return fail(res, 404, "unknown control");
    }
    if (gateway === "sub2api" && route === "GET /api/v1/settings/public") {
      return ok(res, { site_name: UPSTREAMS.sub2api.name, turnstile_enabled: false, ...providers });
    }
    if (gateway === "sub2api" && route === "POST /api/v1/auth/telegram/login") {
      if (providers.tg_login_enabled !== true) return fail(res, 404, "telegram login disabled");
      const body = await bodyOf(req);
      if (!body || typeof body.hash !== "string" || !/^[0-9a-f]{64}$/.test(body.hash) || !body.id || !body.first_name) {
        return fail(res, 400, "invalid telegram payload");
      }
      if (body.hash === "f".repeat(64)) return fail(res, 401, "Telegram 授权签名无效");
      const account = accounts.get("alice");
      account.counts.login += 1;
      return issue(res, account);
    }
    if (gateway === "newapi" && route === "GET /api/status") {
      return ok(res, { system_name: UPSTREAMS.newapi.name, quota_per_unit: 500000,
        quota_display_type: "USD", password_login_enabled: true, turnstile_check: false,
        checkin_enabled: true, pow_enabled: false });
    }
    // Login-as-check-in deployments deny the standard route to everyone, including anonymous callers.
    if (gateway === "newapi" && route === "GET /api/user/checkin" && loginAsCheckin([...accounts.values()][0])) {
      return send(res, 200, { success: false, message: "无权进行此操作，权限不足" });
    }
    if (gateway === "newapi" && route === "GET /api/user/login/encryption-key") return fail(res, 404, "not found");
    const loginPath = gateway === "sub2api" ? "/api/v1/auth/login" : "/api/user/login";
    if (route === `POST ${loginPath}`) {
      const body = await bodyOf(req);
      const account = [...accounts.values()].find((item) => gateway === "sub2api"
        ? item.user.email === body.email : item.user.username === body.username);
      if (!account || body.password !== PASSWORD) return fail(res, 401, "邮箱、用户名或密码错误");
      account.counts.login += 1;
      // A login-as-check-in site grants the daily credit on a successful password login.
      let granted = null;
      if (loginAsCheckin(account)) {
        granted = !account.checkedIn;
        if (granted) {
          account.checkedIn = true;
          account.balance += 250000;
        }
        if (!account.require2fa) return issue(res, account, { checked_in: granted });
      }
      if (!account.require2fa) return issue(res, account);
      const challenge = token("challenge");
      pending.set(challenge, account);
      if (gateway === "sub2api") return ok(res, { requires_2fa: true, temp_token: challenge, user_email_masked: "a***@example.test" });
      if (account.mode === "cookie") return ok(res, { require_2fa: true }, { "Set-Cookie": `pending=${challenge}; HttpOnly; Path=/` });
      return ok(res, { require_verification: true, flow_token: challenge, methods: [{ method: "2fa", available: true }] });
    }
    if (["POST /api/v1/auth/login/2fa", "POST /api/user/login/2fa", "POST /api/user/login/verify"].includes(route)) {
      const body = await bodyOf(req);
      const challenge = body.temp_token || body.flow_token || cookies(req).pending;
      const account = pending.get(challenge);
      const code = body.totp_code || body.code;
      // Accept one adjacent TOTP step to avoid flakiness at the 30-second boundary.
      const valid = [-30000, 0, 30000].some((delta) => code === totp(TOTP_SECRET, Date.now() + delta));
      if (!account || !valid || (body.flow_token && body.method !== "2fa")) return fail(res, 400, "验证码错误");
      pending.delete(challenge);
      account.counts.twoFactor += 1;
      return issue(res, account);
    }
    if (route === "POST /api/v1/auth/refresh" || route === "POST /api/user/auth/refresh") {
      const body = await bodyOf(req);
      const refresh = gateway === "sub2api" ? body.refresh_token : cookies(req).new_api_refresh;
      const account = [...accounts.values()].find((item) => refresh && item.refresh === refresh);
      if (!account || (gateway === "newapi" && (req.headers["x-auth-session"] !== account.sid
          || req.headers.origin !== UPSTREAMS.newapi.url))) return fail(res, 401, "invalid refresh token");
      account.counts.refresh += 1;
      return issue(res, account); // Both old credentials become invalid immediately.
    }
    const protectedPaths = gateway === "sub2api"
      ? ["/api/v1/auth/me", "/api/checkin/status", "/api/checkin", "/api/v1/check-in/status", "/api/v1/check-in",
        "/api/v1/user/checkin"]
      : ["/api/user/self", "/api/user/checkin"];
    if (!protectedPaths.includes(url.pathname)) return fail(res, 404, "not found");
    // A route family that the mock site does not speak answers 404, as a real site would.
    const family = checkinRoutes([...accounts.values()][0]);
    if (gateway === "sub2api" && ["/api/checkin/status", "/api/checkin", "/api/v1/check-in/status", "/api/v1/check-in",
      "/api/v1/user/checkin"].includes(url.pathname)
      && url.pathname !== family.status && url.pathname !== family.submit) return fail(res, 404, "not found");
    const account = authenticated(req);
    if (!account) {
      for (const item of accounts.values()) item.counts.rejectedAuth += 1;
      return fail(res, 401, "未登录或 access token 已失效");
    }
    if (url.pathname.endsWith("/me") || url.pathname.endsWith("/self")) {
      return ok(res, { ...account.user, quota: account.balance });
    }
    if (req.method === "GET") {
      account.counts.status += 1;
      if (loginAsCheckin(account)) {
        return ok(res, { enabled: true, min_quota: 0, max_quota: 0,
          stats: { checked_in_today: account.checkedIn, records: [] } });
      }
      if (gateway === "sub2api" && account.variant === "user") return ok(res, userRouteStatus(account));
      if (gateway === "sub2api" && account.variant === "v1") return ok(res, v1RouteStatus(account));
      if (gateway === "sub2api") return ok(res, {
        can_checkin: account.enabled && !account.checkedIn, checked_in: account.checkedIn,
        balance: account.balance, amount: account.checkedIn ? 50 : null, reward_min: 10, reward_max: 50,
        user_id: account.user.id, email: account.user.email, period_key: day(),
        checked_in_at: account.checkedIn ? new Date().toISOString() : null,
        next_reset_at: new Date(Date.now() + 86400000).toISOString(),
      });
      // Real New API defaults `month` to its own current month; honour that instead of
      // demanding the parameter, so the adapter need not guess a month at all.
      const month = url.searchParams.get("month") || day().slice(0, 7);
      if (!/^\d{4}-\d{2}$/.test(month)) return fail(res, 400, "month is malformed");
      return ok(res, { enabled: account.enabled, min_quota: 100000, max_quota: 500000,
        stats: { checked_in_today: account.checkedIn,
          records: account.checkedIn ? [{ checkin_date: day(), quota_awarded: 250000 }] : [] } });
    }
    if (req.method === "POST") {
      account.counts.checkin += 1;
      if (account.checkinDelayMs) await new Promise((resolve) => setTimeout(resolve, account.checkinDelayMs));
      if (!account.enabled) return fail(res, 200, "Check-in feature is not enabled");
      if (account.variant === "user") {
        if (account.checkedIn) return ok(res, { ...userRouteStatus(account), reason: "CHECKIN_ALREADY_CLAIMED" });
        account.checkedIn = true;
        account.balance += 25;
        return ok(res, userRouteStatus(account));
      }
      if (account.variant === "v1") {
        if (account.checkedIn) return fail(res, 409, "Already checked in today");
        account.checkedIn = true;
        account.balance += 25;
        return ok(res, v1RouteStatus(account));
      }
      if (account.checkedIn || account.duplicateNext) {
        account.checkedIn = true;
        account.duplicateNext = false;
        return fail(res, gateway === "sub2api" ? 409 : 200, "Already checked in today，今日已签到");
      }
      account.checkedIn = true;
      account.balance += gateway === "sub2api" ? 50 : 250000;
      return ok(res, gateway === "sub2api" ? { amount: 50 } : { quota_awarded: 250000, checkin_date: day() });
    }
    return fail(res, 405, "method not allowed");
  }
  return http.createServer((req, res) => {
    handle(req, res).catch(() => fail(res, 500, "mock request failed"));
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  const servers = Object.keys(UPSTREAMS).map((gateway) => {
    const server = createMockUpstream(gateway);
    server.listen(Number(new URL(UPSTREAMS[gateway].url).port), "127.0.0.1");
    return server;
  });
  const stop = () => {
    for (const server of servers) server.close();
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}
