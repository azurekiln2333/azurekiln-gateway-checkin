import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createApp } from "../server/index.js";

function json(status, body, cookies = []) {
  const headers = new Headers({ "Content-Type": "application/json" });
  for (const cookie of cookies) headers.append("Set-Cookie", cookie);
  return new Response(JSON.stringify(body), { status, headers });
}

function fakeFetch(routes) {
  const calls = [];
  const fetchImpl = async (input, init = {}) => {
    const url = new URL(input);
    const key = `${init.method || "GET"} ${url.pathname}`;
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ key, body, url });
    const handler = routes[key];
    if (!handler) return json(404, { message: "not found" });
    return handler({ url, body, headers: init.headers || {} });
  };
  return { fetchImpl, calls };
}

function tempApp(fetchImpl) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "gc-parity-"));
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
  const call = async (method, pathname, body) => {
    const response = await fetch(`http://127.0.0.1:${port}${pathname}`, {
      method,
      headers: body === undefined ? {} : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { response, status: response.status, data: await response.json() };
  };
  return { call, close: () => new Promise((resolve) => app.server.close(resolve)) };
}

/** New API site whose 2FA accepts a recovery code, mirroring the reference. */
function recoverySite() {
  const state = { accepted: [], pendingCode: "" };
  const user = { id: 33, username: "dana", email: "dana@example.invalid", quota: 1000000 };
  const authed = (headers) => String(headers.cookie || "").includes("session=rc-1") && headers["new-api-user"] === "33";
  const routes = {
    "GET /api/status": () => json(200, {
      success: true, data: { system_name: "Recovery Site", quota_per_unit: 500000, turnstile_check: false },
    }),
    "GET /api/user/login/encryption-key": () => json(404, { success: false, message: "not found" }),
    "POST /api/user/login": () => json(200, {
      success: true,
      message: "",
      data: { require_verification: true, flow_token: "flow-1", methods: [{ method: "2fa", available: true }] },
    }),
    "POST /api/user/login/verify": ({ body }) => {
      state.accepted.push(body.code);
      if (body.code !== "ABCD-EF12") return json(200, { success: false, message: "验证码错误" });
      state.pendingCode = body.code;
      return json(200, { success: true, message: "", data: user }, ["session=rc-1; Path=/; HttpOnly; Max-Age=2592000"]);
    },
    "GET /api/user/self": ({ headers }) => (authed(headers)
      ? json(200, { success: true, data: user })
      : json(401, { success: false, message: "未登录" })),
    "GET /api/user/checkin": ({ headers }) => (authed(headers)
      ? json(200, { success: true, data: { enabled: true, min_quota: 100000, max_quota: 500000, stats: { checked_in_today: false, records: [] } } })
      : json(401, { success: false, message: "未登录" })),
  };
  return { routes, state };
}

test("preview stores nothing but returns the live status", async () => {
  const site = recoverySite();
  const { fetchImpl } = fakeFetch(site.routes);
  const { app, dataDir } = tempApp(fetchImpl);
  const http = await listen(app);
  try {
    const { data: { site: created } } = await http.call("POST", "/api/sites", {
      gateway: "newapi", baseUrl: "https://recovery.example.invalid",
    });
    const before = fs.existsSync(path.join(dataDir, "state.json"))
      ? fs.readFileSync(path.join(dataDir, "state.json"), "utf8") : "";
    const preview = await http.call("POST", "/api/accounts/preview", {
      siteId: created.id, authMode: "password", username: "dana", password: "secret",
    });
    assert.equal(preview.status, 200, JSON.stringify(preview.data));
    // The site needs a verification code, so the preview reports it without saving.
    assert.equal(preview.data.ok, false);
    assert.equal(preview.data.needCode, true);
    const state = (await http.call("GET", "/api/state")).data;
    assert.equal(state.accounts.length, 0, "a preview never becomes an account");
    assert.equal(JSON.stringify(state.activity).includes("dana"), false, "nothing is recorded");
    const after = fs.existsSync(path.join(dataDir, "state.json"))
      ? fs.readFileSync(path.join(dataDir, "state.json"), "utf8") : "";
    assert.equal(after, before, "state.json is untouched by a preview");
  } finally {
    await http.close();
  }
});

test("preview rejects an incomplete credential set before calling upstream", async () => {
  const site = recoverySite();
  const { fetchImpl, calls } = fakeFetch(site.routes);
  const { app } = tempApp(fetchImpl);
  const http = await listen(app);
  try {
    const { data: { site: created } } = await http.call("POST", "/api/sites", {
      gateway: "newapi", baseUrl: "https://recovery.example.invalid",
    });
    const missing = await http.call("POST", "/api/accounts/preview", {
      siteId: created.id, authMode: "token", accessToken: "system-token",
    });
    assert.equal(missing.status, 400);
    assert.match(missing.data.error.message, /用户 ID/);
    assert.equal(calls.length, 1, "only the site probe reached the upstream");
  } finally {
    await http.close();
  }
});

test("one-off check-in signs in and checks in without saving anything", async () => {
  const site = turnstileNewApi();
  const { fetchImpl, calls } = fakeFetch(site.routes);
  const { app, dataDir } = tempApp(fetchImpl);
  const http = await listen(app);
  try {
    const { data: { site: created } } = await http.call("POST", "/api/sites", {
      gateway: "newapi", baseUrl: "https://ts.example.invalid",
    });
    const before = fs.existsSync(path.join(dataDir, "state.json"))
      ? fs.readFileSync(path.join(dataDir, "state.json"), "utf8") : "";
    const once = await http.call("POST", "/api/accounts/checkin-once", {
      siteId: created.id, authMode: "password", username: "carol", password: "secret", turnstile: "once-token",
    });
    assert.equal(once.status, 200, JSON.stringify(once.data));
    assert.equal(once.data.ok, true, once.data.message);
    assert.equal(once.data.status.checkedIn, true);
    assert.ok(once.data.rewardText, "the reward is reported back");
    assert.ok(once.data.checkedInAt, "the confirmation time is reported back");
    // The one-shot token reached the upstream check-in exactly once.
    const checkinCalls = calls.filter((call) => call.key === "POST /api/user/checkin");
    assert.equal(checkinCalls.length, 1);
    assert.equal(checkinCalls[0].url.searchParams.get("turnstile"), "once-token");

    // Nothing persisted: no account, no activity, unchanged state.json.
    const state = (await http.call("GET", "/api/state")).data;
    assert.equal(state.accounts.length, 0);
    assert.equal(state.activity.length, 0);
    const after = fs.existsSync(path.join(dataDir, "state.json"))
      ? fs.readFileSync(path.join(dataDir, "state.json"), "utf8") : "";
    assert.equal(after, before);
  } finally {
    await http.close();
  }
});

test("login accepts a one-time recovery code, not just six digits", async () => {
  const site = recoverySite();
  const { fetchImpl, calls } = fakeFetch(site.routes);
  const { app } = tempApp(fetchImpl);
  const http = await listen(app);
  try {
    const { data: { site: created } } = await http.call("POST", "/api/sites", {
      gateway: "newapi", baseUrl: "https://recovery.example.invalid",
    });
    const createdAccount = await http.call("POST", "/api/accounts", {
      siteId: created.id, authMode: "password", username: "dana", password: "secret",
    });
    assert.equal(createdAccount.data.verify.needCode, true);
    const id = createdAccount.data.account.id;

    const rejected = await http.call("POST", `/api/accounts/${id}/login`, { code: "bad code!" });
    assert.equal(rejected.status, 400, "malformed codes are still refused locally");

    const accepted = await http.call("POST", `/api/accounts/${id}/login`, { code: "ABCD-EF12" });
    assert.equal(accepted.data.ok, true, accepted.data.message);
    assert.equal(site.state.pendingCode, "ABCD-EF12");
    assert.deepEqual(site.state.accepted, ["ABCD-EF12"]);
    const verifyCall = calls.filter((call) => call.key === "POST /api/user/login/verify").at(-1);
    assert.equal(verifyCall.body.code, "ABCD-EF12");
    assert.equal(accepted.data.account.needCode, false);
  } finally {
    await http.close();
  }
});
