import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createApp } from "../server/index.js";
import { totp } from "../server/totp.js";

const SECRET = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";

function json(status, body, cookies = []) {
  const headers = new Headers({ "Content-Type": "application/json" });
  for (const cookie of cookies) headers.append("Set-Cookie", cookie);
  return new Response(JSON.stringify(body), { status, headers });
}

/** Route table fake: handlers receive { url, method, headers, body } and return a Response. */
function fakeFetch(routes) {
  const calls = [];
  const fetchImpl = async (input, init = {}) => {
    const url = new URL(input);
    const headers = Object.fromEntries(Object.entries(init.headers || {}).map(([k, v]) => [k.toLowerCase(), v]));
    const body = init.body ? JSON.parse(init.body) : undefined;
    const key = `${init.method || "GET"} ${url.pathname}`;
    calls.push({ key, headers, body, url });
    const handler = routes[key];
    if (!handler) return json(404, { message: "not found" });
    return handler({ url, headers, body });
  };
  return { fetchImpl, calls };
}

function tempApp(fetchImpl) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "gc-test-"));
  const config = {
    host: "127.0.0.1", port: 0, dataDir, webDir: path.join(dataDir, "web"), adminPassword: "",
    secretKey: "", timezone: "Asia/Shanghai", renewAheadMinutes: 30, renewIntervalMinutes: 10, requestTimeoutMs: 5000,
  };
  const quiet = { log() {}, warn() {}, error() {} };
  return { app: createApp({ config, fetchImpl, log: quiet }), dataDir };
}

async function listen(app) {
  await new Promise((resolve) => app.server.listen(0, "127.0.0.1", resolve));
  const { port } = app.server.address();
  const call = async (method, pathname, body, headers = {}) => {
    const response = await fetch(`http://127.0.0.1:${port}${pathname}`, {
      method,
      headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: response.status, data: await response.json().catch(() => null) };
  };
  return { port, call, close: () => new Promise((resolve) => app.server.close(resolve)) };
}

function sub2apiSite() {
  const state = { access: "", refresh: "", refreshCount: 0, loginCount: 0, checkedIn: false, revokeRefresh: false };
  const user = { id: 42, email: "me@example.com", username: "me" };
  const issue = () => {
    state.access = `at${Math.random().toString(36).slice(2)}`;
    state.refresh = `rt${Math.random().toString(36).slice(2)}`;
    return { access_token: state.access, refresh_token: state.refresh, expires_in: 3600, token_type: "Bearer", user };
  };
  const authed = (headers) => headers.authorization === `Bearer ${state.access}` && state.access;
  const routes = {
    "GET /api/v1/settings/public": () => json(200, { code: 0, data: { site_name: "ChatflowsAI", turnstile_enabled: false } }),
    "POST /api/v1/auth/login": ({ body }) => {
      state.loginCount += 1;
      if (body.email !== "me@example.com" || body.password !== "pw") return json(401, { code: 401, message: "邮箱或密码错误" });
      return json(200, { code: 0, data: { requires_2fa: true, temp_token: "tmp-1", user_email_masked: "m***@example.com" } });
    },
    "POST /api/v1/auth/login/2fa": ({ body }) => {
      if (body.temp_token !== "tmp-1" || body.totp_code !== totp(SECRET)) return json(400, { code: 400, message: "验证码错误" });
      return json(200, { code: 0, data: issue() });
    },
    "POST /api/v1/auth/refresh": ({ body }) => {
      if (state.revokeRefresh || body.refresh_token !== state.refresh) return json(401, { code: 401, message: "invalid refresh token" });
      state.refreshCount += 1;
      return json(200, { code: 0, data: issue() });
    },
    "GET /api/v1/auth/me": ({ headers }) => (authed(headers) ? json(200, { code: 0, data: user }) : json(401, { code: 401, message: "请先登录" })),
    "GET /api/checkin/status": ({ headers }) => (authed(headers)
      ? json(200, { code: 0, data: { can_checkin: !state.checkedIn, checked_in: state.checkedIn, balance: 12.5, amount: state.checkedIn ? 50 : null, period_key: "2026-12-08", next_reset_at: "2099-01-01T04:00:00Z", user_id: 42, email: user.email } })
      : json(401, { code: 401, message: "请先登录" })),
    "POST /api/checkin": ({ headers }) => {
      if (!authed(headers)) return json(401, { code: 401, message: "请先登录" });
      if (state.checkedIn) return json(409, { code: 409, message: "本轮已签到" });
      state.checkedIn = true;
      return json(200, { code: 0, data: { amount: 50 } });
    },
  };
  return { routes, state };
}

test("Sub2API: password + 2FA secret login, check-in, rotation and automatic re-login", async () => {
  const site = sub2apiSite();
  const { fetchImpl, calls } = fakeFetch(site.routes);
  const { app, dataDir } = tempApp(fetchImpl);
  const http = await listen(app);
  try {
    let res = await http.call("POST", "/api/sites", { gateway: "sub2api", baseUrl: "https://cf.example.com" });
    assert.equal(res.status, 200);
    assert.equal(res.data.site.name, "ChatflowsAI");
    const siteId = res.data.site.id;

    res = await http.call("POST", "/api/accounts", {
      siteId, authMode: "password", username: "me@example.com", password: "pw", totp: SECRET,
      schedule: { enabled: true, time: "08:05", jitter: 0 },
    });
    assert.equal(res.status, 200);
    assert.equal(res.data.verify.ok, true, res.data.verify.message);
    const account = res.data.account;
    assert.equal(account.identity.email, "me@example.com");
    assert.equal(account.session.state, "valid");
    assert.match(account.session.issuedAt, /^\d{4}-\d{2}-\d{2}T/);
    assert.equal(account.session.autoRenew, "refresh+password");
    assert.ok(account.nextRunAt);
    assert.equal(account.has.password, true);

    // Nothing secret leaks through the API or onto disk in plaintext.
    const stateText = JSON.stringify((await http.call("GET", "/api/state")).data);
    const disk = fs.readFileSync(path.join(dataDir, "state.json"), "utf8");
    for (const secret of [SECRET, site.state.access, site.state.refresh]) {
      assert.ok(!stateText.includes(secret), "API response leaks a secret");
      assert.ok(!disk.includes(secret), "state.json stores a secret in plaintext");
    }
    assert.ok(!disk.includes("\"password\":\"pw\""));
    assert.ok(!stateText.includes("\"password\":\"pw\""));

    res = await http.call("POST", `/api/accounts/${account.id}/checkin`);
    assert.equal(res.data.account.lastRun.result, "success");
    assert.equal(res.data.account.lastRun.rewardText, "+50");
    res = await http.call("POST", `/api/accounts/${account.id}/checkin`);
    assert.equal(res.data.account.lastRun.result, "already");
    assert.equal(calls.filter((call) => call.key === "POST /api/checkin").length, 1, "never posts when already checked in");

    // Server-side token loss: the next call refreshes once and retries.
    site.state.access = "rotated-away";
    const before = site.state.refreshCount;
    res = await http.call("POST", `/api/accounts/${account.id}/status`);
    assert.equal(res.data.ok, true, res.data.message);
    assert.equal(site.state.refreshCount, before + 1);
    assert.equal(res.data.account.session.lastRefreshAt !== null, true);

    // Refresh token revoked: falls back to password + TOTP login automatically.
    site.state.access = "gone";
    site.state.revokeRefresh = true;
    const logins = site.state.loginCount;
    res = await http.call("POST", `/api/accounts/${account.id}/status`);
    assert.equal(res.data.ok, true, res.data.message);
    assert.equal(site.state.loginCount, logins + 1);
    assert.equal(res.data.account.attention, null);
  } finally {
    await http.close();
  }
});

test("Sub2API: 2FA without stored secret asks for a one-time code", async (t) => {
  // Keep the manual code and the synthetic upstream on the same 30-second step
  // across the real HTTP await; do not relax the exact-code assertion.
  const now = Date.now();
  t.mock.method(Date, "now", () => now);
  const site = sub2apiSite();
  const { fetchImpl } = fakeFetch(site.routes);
  const { app } = tempApp(fetchImpl);
  const http = await listen(app);
  try {
    const { data: { site: created } } = await http.call("POST", "/api/sites", { gateway: "sub2api", baseUrl: "https://cf.example.com" });
    let res = await http.call("POST", "/api/accounts", {
      siteId: created.id, authMode: "password", username: "me@example.com", password: "pw",
    });
    assert.equal(res.data.verify.ok, false);
    assert.equal(res.data.verify.needCode, true);
    assert.equal(res.data.account.needCode, true);
    res = await http.call("POST", `/api/accounts/${res.data.account.id}/login`, { code: totp(SECRET) });
    assert.equal(res.data.ok, true, res.data.message);
    assert.equal(res.data.account.attention, null);
    assert.equal(res.data.account.session.state, "valid");
  } finally {
    await http.close();
  }
});

test("New API: cookie-session login, New-Api-User header and duplicate check-in", async () => {
  let checked = false;
  let duplicateOnly = false;
  const user = { id: 7, username: "alice", email: "alice@example.com", quota: 1000000 };
  const routes = {
    "GET /api/status": () => json(200, { success: true, data: { system_name: "My New API", quota_per_unit: 500000, turnstile_check: false } }),
    "GET /api/user/login/encryption-key": () => json(404, { success: false, message: "not found" }),
    "POST /api/user/login": ({ body }) => (body.username === "alice" && body.password === "secret"
      ? json(200, { success: true, message: "", data: { id: 7, username: "alice", role: 1 } }, ["session=s-1; Path=/; HttpOnly; Max-Age=2592000"])
      : json(200, { success: false, message: "用户名或密码错误" })),
    "GET /api/user/self": ({ headers }) => (headers.cookie?.includes("session=s-1") && headers["new-api-user"] === "7"
      ? json(200, { success: true, data: user })
      : json(401, { success: false, message: "无权进行此操作，未登录且未提供 access token" })),
    "GET /api/user/checkin": ({ headers }) => (headers.cookie?.includes("session=s-1") && headers["new-api-user"] === "7"
      ? json(200, { success: true, data: { enabled: true, min_quota: 100000, max_quota: 500000, stats: { checked_in_today: checked, records: checked ? [{ checkin_date: "2026-12-08", quota_awarded: 250000 }] : [] } } })
      : json(401, { success: false, message: "未登录" })),
    "POST /api/user/checkin": ({ headers }) => {
      if (!headers.cookie?.includes("session=s-1")) return json(401, { success: false, message: "未登录" });
      if (checked || duplicateOnly) return json(200, { success: false, message: "Already checked in today" });
      checked = true;
      return json(200, { success: true, message: "Check-in successful", data: { quota_awarded: 250000, checkin_date: "2026-12-08" } });
    },
  };
  const { fetchImpl } = fakeFetch(routes);
  const { app } = tempApp(fetchImpl);
  const http = await listen(app);
  try {
    const { data: { site } } = await http.call("POST", "/api/sites", { gateway: "newapi", baseUrl: "https://na.example.com/api" });
    assert.equal(site.baseUrl, "https://na.example.com");
    let res = await http.call("POST", "/api/accounts", { siteId: site.id, authMode: "password", username: "alice", password: "secret" });
    assert.equal(res.data.verify.ok, true, res.data.verify.message);
    assert.equal(res.data.account.status.balanceText, "$2");
    assert.equal(res.data.account.status.rewardRangeText, "$0.2 – $1");
    const id = res.data.account.id;
    res = await http.call("POST", `/api/accounts/${id}/checkin`);
    assert.equal(res.data.account.lastRun.result, "success");
    assert.equal(res.data.account.lastRun.rewardText, "+$0.5");
    // Status still says "not yet", but the site answers the POST as a duplicate.
    checked = false;
    duplicateOnly = true;
    res = await http.call("POST", `/api/accounts/${id}/checkin`);
    assert.equal(res.data.account.lastRun.result, "already");
    checked = true;
    res = await http.call("POST", `/api/accounts/${id}/checkin`);
    assert.equal(res.data.account.lastRun.result, "already");
  } finally {
    await http.close();
  }
});

test("New API: encrypted password, login verification flow and session refresh", async () => {
  const crypto = await import("node:crypto");
  const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const pem = publicKey.export({ type: "spki", format: "pem" });
  let access = "";
  let refreshCount = 0;
  const decrypt = (envelope) => {
    const [, wrapped, nonce, sealed] = envelope.split(".");
    const key = crypto.privateDecrypt({ key: privateKey, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256", oaepLabel: Buffer.from("password-v2") }, Buffer.from(wrapped, "base64"));
    const body = Buffer.from(sealed, "base64");
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(nonce, "base64"));
    decipher.setAAD(Buffer.from("password-v2:kid-1"));
    decipher.setAuthTag(body.subarray(body.length - 16));
    return Buffer.concat([decipher.update(body.subarray(0, body.length - 16)), decipher.final()]).toString("utf8");
  };
  const issue = () => {
    access = `jwt-${Math.random().toString(36).slice(2)}`;
    return { access_token: access, token_type: "Bearer", access_expires_at: Math.floor(Date.now() / 1000) + 900, session: { sid: "sid-1" }, user: { id: 9, username: "bob", quota: 0 } };
  };
  const routes = {
    "GET /api/status": () => json(200, { success: true, data: { system_name: "Fork", password_login_encryption_enabled: true } }),
    "GET /api/user/login/encryption-key": () => json(200, { success: true, data: { enabled: true, kid: "kid-1", public_key: pem } }),
    "POST /api/user/login": ({ body }) => {
      if (body.password !== undefined) return json(200, { success: false, message: "Invalid parameters" });
      if (body.encryption_key_id !== "kid-1" || decrypt(body.password_encrypted) !== "pw") return json(200, { success: false, message: "Username or password is incorrect" });
      return json(200, { success: true, data: { require_verification: true, flow_token: "flow-1", expires_at: 0, methods: [{ method: "2fa", available: true }, { method: "passkey", available: false }] } });
    },
    "POST /api/user/login/verify": ({ body }) => (body.flow_token === "flow-1" && body.method === "2fa" && body.code === totp(SECRET)
      ? json(200, { success: true, data: issue() }, ["new_api_refresh=rf-1; Path=/api/user/auth; HttpOnly"])
      : json(200, { success: false, code: "TWOFA_CODE_INVALID", message: "invalid code" })),
    "POST /api/user/auth/refresh": ({ headers }) => {
      if (headers["x-auth-session"] !== "sid-1" || !headers.cookie?.includes("new_api_refresh=rf-1") || !headers.origin) {
        return json(401, { success: false, code: "AUTH_REFRESH_INVALID", message: "invalid" });
      }
      refreshCount += 1;
      return json(200, { success: true, data: issue() }, ["new_api_refresh=rf-1; Path=/api/user/auth; HttpOnly"]);
    },
    "GET /api/user/self": ({ headers }) => (headers.authorization === `Bearer ${access}`
      ? json(200, { success: true, data: { id: 9, username: "bob", quota: 0 } })
      : json(401, { success: false, message: "expired" })),
    "GET /api/user/checkin": ({ headers }) => (headers.authorization === `Bearer ${access}`
      ? json(200, { success: true, data: { enabled: true, min_quota: 0, max_quota: 0, stats: { checked_in_today: false } } })
      : json(401, { success: false, message: "expired" })),
  };
  const { fetchImpl } = fakeFetch(routes);
  const { app } = tempApp(fetchImpl);
  const http = await listen(app);
  try {
    const { data: { site } } = await http.call("POST", "/api/sites", { gateway: "newapi", baseUrl: "https://fork.example.com" });
    let res = await http.call("POST", "/api/accounts", { siteId: site.id, username: "bob", password: "pw", totp: SECRET });
    assert.equal(res.data.verify.ok, true, res.data.verify.message);
    assert.equal(res.data.account.session.autoRenew, "refresh+password");
    access = "revoked";
    res = await http.call("POST", `/api/accounts/${res.data.account.id}/status`);
    assert.equal(res.data.ok, true, res.data.message);
    assert.equal(refreshCount, 1);
  } finally {
    await http.close();
  }
});

test("New API: login-as-check-in is detected and can be toggled per site", async () => {
  const routes = {
    "GET /api/status": () => json(200, { success: true, data: { system_name: "Agent Router", turnstile_check: false } }),
    "GET /api/user/checkin": () => json(200, { success: false, message: "无权进行此操作，权限不足" }),
  };
  const { fetchImpl } = fakeFetch(routes);
  const { app } = tempApp(fetchImpl);
  const http = await listen(app);
  try {
    let res = await http.call("POST", "/api/sites", { gateway: "newapi", baseUrl: "https://agentrouter.org" });
    assert.equal(res.status, 200);
    assert.equal(res.data.site.info.loginCheckin, true);
    res = await http.call("PUT", `/api/sites/${res.data.site.id}`, { loginCheckin: false });
    assert.equal(res.status, 200);
    assert.equal(res.data.site.info.loginCheckin, false);
  } finally {
    await http.close();
  }
});

test("New API login-as-check-in: a granted login marks the day and later ignores extra logins", async () => {
  const state = { logins: 0, quota: 500000, grantedToday: false };
  const routes = {
    "GET /api/status": () => json(200, { success: true, data: { system_name: "Agent Router", turnstile_check: false } }),
    // Anonymous probe: no permission -> login-as-check-in deployment.
    "GET /api/user/checkin": () => json(200, { success: false, message: "无权进行此操作，权限不足" }),
    "POST /api/user/login": () => {
      state.logins += 1;
      // The first login of the day grants the credit; every later login grants nothing.
      const granted = !state.grantedToday;
      if (granted) {
        state.grantedToday = true;
        state.quota += 250000;
      }
      return json(200, { success: true, data: { id: 9, username: "bob", quota: state.quota, checked_in: granted } }, ["session=s-1"]);
    },
    "GET /api/user/self": () => json(200, { success: true, data: { id: 9, username: "bob", quota: state.quota } }),
  };
  const { fetchImpl } = fakeFetch(routes);
  const { app } = tempApp(fetchImpl);
  const http = await listen(app);
  try {
    const { data: { site } } = await http.call("POST", "/api/sites", { gateway: "newapi", baseUrl: "https://agentrouter.org" });
    assert.equal(site.info.loginCheckin, true);
    // Saving the account already performs the first (rewarding) login.
    let res = await http.call("POST", "/api/accounts", { siteId: site.id, username: "bob", password: "pw" });
    assert.equal(res.data.verify.ok, true, res.data.verify.message);
    const id = res.data.account.id;
    assert.equal(res.data.account.status.checkedIn, true, "the signup login already earned today's reward");
    // A check-in right after must report today as done, not spend an unrewarded login.
    const before = state.logins;
    res = await http.call("POST", `/api/accounts/${id}/checkin`);
    assert.equal(res.status, 200);
    assert.equal(res.data.account.lastRun.result, "already");
    assert.equal(res.data.account.status.checkedIn, true);
    assert.equal(state.logins, before, "an already-claimed day must not trigger another login");
  } finally {
    await http.close();
  }
});

test("New API login-as-check-in: a plain login without a grant is not a check-in", async () => {
  const state = { quota: 500000 };
  const routes = {
    "GET /api/status": () => json(200, { success: true, data: { system_name: "Agent Router", turnstile_check: false } }),
    "GET /api/user/checkin": () => json(200, { success: false, message: "无权进行此操作，权限不足" }),
    // Standard user shape: no `checked_in` flag and the balance does not move.
    "POST /api/user/login": () => json(200, { success: true, data: { id: 9, username: "bob", quota: state.quota } }, ["session=s-1"]),
    "GET /api/user/self": () => json(200, { success: true, data: { id: 9, username: "bob", quota: state.quota } }),
  };
  const { fetchImpl } = fakeFetch(routes);
  const { app } = tempApp(fetchImpl);
  const http = await listen(app);
  try {
    const { data: { site } } = await http.call("POST", "/api/sites", { gateway: "newapi", baseUrl: "https://agentrouter.org" });
    let res = await http.call("POST", "/api/accounts", { siteId: site.id, username: "bob", password: "pw" });
    const id = res.data.account.id;
    res = await http.call("POST", `/api/accounts/${id}/checkin`);
    assert.equal(res.status, 200);
    assert.equal(res.data.account.lastRun.result, "attention", "a login that granted nothing must not look like a check-in");
    assert.equal(res.data.account.status?.checkedIn ?? false, false);
  } finally {
    await http.close();
  }
});

test("New API login-as-check-in: an unreadable balance cannot prove a reward", async () => {
  const routes = {
    "GET /api/status": () => json(200, { success: true, data: { system_name: "Agent Router", turnstile_check: false } }),
    "GET /api/user/checkin": () => json(200, { success: false, message: "无权进行此操作，权限不足" }),
    "POST /api/user/login": () => json(200, { success: true, data: { id: 9, username: "bob" } }, ["session=s-1"]),
    // The profile endpoint is behind a WAF and answers HTML, so the delta stays unknown.
    "GET /api/user/self": () => new Response("<html>blocked</html>", { status: 200, headers: new Headers({ "Content-Type": "text/html" }) }),
  };
  const { fetchImpl } = fakeFetch(routes);
  const { app } = tempApp(fetchImpl);
  const http = await listen(app);
  try {
    const { data: { site } } = await http.call("POST", "/api/sites", { gateway: "newapi", baseUrl: "https://agentrouter.org" });
    let res = await http.call("POST", "/api/accounts", { siteId: site.id, username: "bob", password: "pw" });
    const id = res.data.account.id;
    res = await http.call("POST", `/api/accounts/${id}/checkin`);
    assert.equal(res.status, 200);
    assert.equal(res.data.account.lastRun.result, "attention");
    assert.equal(res.data.account.status?.checkedIn ?? false, false);
  } finally {
    await http.close();
  }
});

test("New API login-as-check-in: credentials swapped to another user cannot inherit the old mark", async () => {
  const state = { username: "alice", quota: 400000, granted: true };
  const routes = {
    "GET /api/status": () => json(200, { success: true, data: { system_name: "Agent Router", turnstile_check: false } }),
    "GET /api/user/checkin": () => json(200, { success: false, message: "无权进行此操作，权限不足" }),
    "POST /api/user/login": ({ body }) => {
      state.username = body.username;
      if (body.username !== "bob") return json(200, { success: true, data: { id: 1, username: "alice", quota: state.quota, checked_in: true } }, ["session=a"]);
      // Bob has not been granted anything today.
      state.granted = false;
      return json(200, { success: true, data: { id: 2, username: "bob", quota: 100000, checked_in: false } }, ["session=b"]);
    },
    "GET /api/user/self": () => json(200, { success: true, data: { id: state.username === "bob" ? 2 : 1, username: state.username, quota: state.quota } }),
  };
  const { fetchImpl } = fakeFetch(routes);
  const { app } = tempApp(fetchImpl);
  const http = await listen(app);
  try {
    const { data: { site } } = await http.call("POST", "/api/sites", { gateway: "newapi", baseUrl: "https://agentrouter.org" });
    // Alice is saved first and her login earns today's credit.
    let res = await http.call("POST", "/api/accounts", { siteId: site.id, username: "alice", password: "pw" });
    const id = res.data.account.id;
    assert.equal(res.data.account.status.checkedIn, true);
    // The same account is repointed at Bob with fresh credentials.
    res = await http.call("PUT", `/api/accounts/${id}`, { username: "bob", password: "pw2" });
    assert.equal(res.status, 200);
    assert.notEqual(res.data.account.status?.checkedIn, true, `Bob must not inherit Alice's grant (${JSON.stringify(res.data.account.status)})`);
  } finally {
    await http.close();
  }
});

function rawRequest(port, { method = "GET", path: pathname = "/", headers = {} }) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, method, path: pathname, headers }, (res) => {
      res.resume();
      res.on("end", () => resolve(res.statusCode));
    });
    req.on("error", reject);
    req.end();
  });
}

test("server rejects foreign hosts and cross-site writes", async () => {
  const { app } = tempApp(fakeFetch({}).fetchImpl);
  const server = await listen(app);
  try {
    assert.equal(await rawRequest(server.port, { path: "/api/state", headers: { Host: "evil.example.com" } }), 403);
    assert.equal(await rawRequest(server.port, {
      method: "POST", path: "/api/checkin-all", headers: { Host: `127.0.0.1:${server.port}`, Origin: "https://evil.example.com" },
    }), 403);
    const res = await server.call("GET", "/api/state");
    assert.equal(res.status, 200);
    assert.equal(res.data.meta.authRequired, false);
  } finally {
    await server.close();
  }
});
