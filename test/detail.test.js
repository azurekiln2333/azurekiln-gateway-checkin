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
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "gc-detail-"));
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
  return { port, call, close: () => new Promise((resolve) => app.server.close(resolve)) };
}

/**
 * A New API site that requires Turnstile on login and check-in. The token must
 * arrive as the documented `?turnstile=` query parameter.
 */
function turnstileNewApi() {
  const state = { checkedIn: false, accepted: [], used: new Set(), loginTurnstile: "", checkinTurnstile: "" };
  const user = { id: 21, username: "carol", email: "carol@example.invalid", quota: 1000000 };
  const authed = (headers) => headers["new-api-user"] === "21"
    && (Boolean(headers.cookie?.includes("session=ts-1")) || headers.authorization === "Bearer system-token-21");
  const month = () => {
    const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit" })
      .formatToParts(new Date());
    return `${parts.find((part) => part.type === "year").value}-${parts.find((part) => part.type === "month").value}`;
  };
  const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai" }).format(new Date());
  const routes = {
    "GET /api/status": () => json(200, {
      success: true, data: { system_name: "Turnstile Site", quota_per_unit: 500000, turnstile_check: true },
    }),
    "GET /api/user/login/encryption-key": () => json(404, { success: false, message: "not found" }),
    "POST /api/user/login": ({ url, body }) => {
      const token = url.searchParams.get("turnstile") || "";
      if (!token) return json(200, { success: false, message: "Turnstile token is empty" });
      if (state.used.has(token) || token === "reused-login") return json(200, { success: false, message: "Turnstile verification failed, please refresh and try again!" });
      state.used.add(token);
      if (body.username !== "carol" || body.password !== "secret") {
        return json(200, { success: false, message: "用户名或密码错误" });
      }
      state.loginTurnstile = token;
      state.accepted.push(token);
      return json(200, { success: true, message: "", data: user },
        ["session=ts-1; Path=/; HttpOnly; Max-Age=2592000"]);
    },
    "GET /api/user/self": ({ headers }) => (authed(headers)
      ? json(200, { success: true, data: user })
      : json(401, { success: false, message: "未登录" })),
    "GET /api/user/checkin": ({ url, headers }) => {
      if (!authed(headers)) return json(401, { success: false, message: "未登录" });
      if (url.searchParams.has("month") && url.searchParams.get("month") !== month()) return json(400, { success: false, message: "invalid month" });
      return json(200, {
        success: true,
        data: {
          enabled: true, min_quota: 100000, max_quota: 500000,
          stats: {
            checked_in_today: state.checkedIn,
            records: state.checkedIn
              ? [{ checkin_date: today(), quota_awarded: 250000 }]
              : [{ checkin_date: "2026-12-01", quota_awarded: 120000 }, { checkin_date: "2026-12-02", quota_awarded: 130000 }],
          },
        },
      });
    },
    "POST /api/user/checkin": ({ url, headers }) => {
      if (!authed(headers)) return json(401, { success: false, message: "未登录" });
      const token = url.searchParams.get("turnstile") || "";
      if (!token) return json(200, { success: false, message: "Turnstile token is empty" });
      if (state.used.has(token) || token === "reused-checkin") return json(200, { success: false, message: "Turnstile verification failed, please refresh and try again!" });
      state.used.add(token);
      state.checkinTurnstile = token;
      state.accepted.push(token);
      state.checkedIn = true;
      return json(200, { success: true, message: "Check-in successful", data: { quota_awarded: 250000, checkin_date: today() } });
    },
  };
  return { routes, state };
}

test("New API Turnstile tokens travel as the upstream ?turnstile= parameter", async () => {
  const site = turnstileNewApi();
  const { fetchImpl, calls } = fakeFetch(site.routes);
  const { app } = tempApp(fetchImpl);
  const http = await listen(app);
  try {
    const { data: { site: created } } = await http.call("POST", "/api/sites", { gateway: "newapi", baseUrl: "https://ts.example.invalid" });
    assert.equal(created.info.turnstile, true);
    let res = await http.call("POST", "/api/accounts", {
      siteId: created.id, authMode: "password", username: "carol", password: "secret", schedule: { enabled: false },
    });
    assert.equal(res.status, 200);
    assert.equal(res.data.verify.ok, false);
    assert.equal(res.data.verify.needTurnstile, true);
    assert.match(res.data.verify.message, /人机验证/);
    const id = res.data.account.id;
    assert.equal(res.data.account.needTurnstile, true);

    res = await http.call("POST", `/api/accounts/${id}/login`, { turnstile: "login-token-1" });
    assert.equal(res.data.ok, true, res.data.message);
    assert.equal(res.data.account.attention, null);
    assert.equal(res.data.account.needTurnstile, false);
    assert.equal(site.state.loginTurnstile, "login-token-1");
    // The account was created with a verify call that had no token, so inspect
    // the most recent login call, not the first one.
    const loginCall = calls.filter((call) => call.key === "POST /api/user/login").at(-1);
    assert.equal(loginCall.url.searchParams.get("turnstile"), "login-token-1");

    // A status read alone must not be blocked; check-in needs its own token.
    res = await http.call("POST", `/api/accounts/${id}/checkin`);
    assert.equal(res.data.account.lastRun.result, "attention");
    assert.match(res.data.account.lastRun.message, /人机验证/);
    assert.equal(res.data.account.needTurnstile, true);

    res = await http.call("POST", `/api/accounts/${id}/checkin`, { turnstile: "checkin-token-2" });
    assert.equal(res.data.account.lastRun.result, "success", JSON.stringify(res.data.account.lastRun));
    assert.equal(site.state.checkinTurnstile, "checkin-token-2");
    const checkinCall = calls.filter((call) => call.key === "POST /api/user/checkin").at(-1);
    assert.equal(checkinCall.url.searchParams.get("turnstile"), "checkin-token-2");

    // The token is a one-shot credential: it is never stored or echoed back.
    const stateText = JSON.stringify((await http.call("GET", "/api/state")).data);
    for (const token of ["login-token-1", "checkin-token-2"]) assert.equal(stateText.includes(token), false);
  } finally {
    await http.close();
  }
});

test("Turnstile field is validated for every auth mode and forwards for token accounts", async () => {
  const site = turnstileNewApi();
  const { fetchImpl, calls } = fakeFetch(site.routes);
  const { app } = tempApp(fetchImpl);
  const http = await listen(app);
  try {
    const { data: { site: created } } = await http.call("POST", "/api/sites", { gateway: "newapi", baseUrl: "https://ts.example.invalid" });
    const res = await http.call("POST", "/api/accounts", {
      siteId: created.id, authMode: "password", username: "carol", password: "secret",
    });
    const id = res.data.account.id;
    for (const turnstile of [42, "a".repeat(4097), "bad token with space"]) {
      const bad = await http.call("POST", `/api/accounts/${id}/login`, { turnstile });
      assert.equal(bad.status, 400, `turnstile ${String(turnstile).slice(0, 8)} should be rejected`);
    }
    // A token account has no password login, but the check-in middleware still
    // demands the one-shot result, so it must be forwarded, not refused.
    const tokenAccount = await http.call("POST", "/api/accounts", {
      siteId: created.id, authMode: "token", userId: "21", accessToken: "system-token-21",
    });
    const checked = await http.call("POST", `/api/accounts/${tokenAccount.data.account.id}/checkin`, { turnstile: "token-mode-turnstile" });
    assert.notEqual(checked.status, 400, "a token account keeps the human-verification path");
    const forwarded = calls.filter((call) => call.key === "POST /api/user/checkin").at(-1);
    assert.equal(forwarded.url.searchParams.get("turnstile"), "token-mode-turnstile");
  } finally {
    await http.close();
  }
});

test("status carries the cycle, check-in time, next reset, month records and last check-in", async () => {
  const site = turnstileNewApi();
  const { fetchImpl } = fakeFetch(site.routes);
  const { app } = tempApp(fetchImpl);
  const http = await listen(app);
  try {
    const { data: { site: created } } = await http.call("POST", "/api/sites", { gateway: "newapi", baseUrl: "https://ts.example.invalid" });
    const res = await http.call("POST", "/api/accounts", {
      siteId: created.id, authMode: "password", username: "carol", password: "secret",
    });
    const id = res.data.account.id;
    await http.call("POST", `/api/accounts/${id}/login`, { turnstile: "login-token-1" });
    const account = (await http.call("POST", `/api/accounts/${id}/status`)).data.account;
    assert.equal(account.status.enabled, true);
    assert.deepEqual(account.status.monthRecords.map((record) => record.date), ["2026-12-02", "2026-12-01"]);
    assert.equal(account.status.monthRecords[0].rewardText, "+$0.26");
    assert.equal(account.status.lastCheckinDate, "2026-12-02");
    assert.equal(account.status.checkedInAt, null);
    assert.equal(account.status.nextResetAt, null);

    // Check-in records a confirmed time even though the site publishes none.
    await http.call("POST", `/api/accounts/${id}/checkin`, { turnstile: "checkin-token-2" });
    const after = (await http.call("GET", "/api/state")).data.accounts.find((item) => item.id === id);
    assert.equal(after.status.checkedIn, true);
    assert.ok(after.status.periodKey);
    assert.ok(after.status.checkedInAt, "checked-in time must be recorded locally");
    assert.equal(after.status.nextResetAt, null, "an unknown upstream reset stays unknown");
    assert.equal(Date.parse(after.status.checkedInAt) <= Date.now(), true);
    assert.equal(after.lastCheckedInAt, after.status.checkedInAt);
  } finally {
    await http.close();
  }
});

test("recent check-in marks expose the last 30 days for the account drawer", async () => {
  const site = turnstileNewApi();
  const { fetchImpl } = fakeFetch(site.routes);
  const { app } = tempApp(fetchImpl);
  const http = await listen(app);
  try {
    const { data: { site: created } } = await http.call("POST", "/api/sites", { gateway: "sub2api", baseUrl: "https://cf.example.invalid", force: true });
    assert.ok(created.id);
    const account = (await http.call("POST", "/api/accounts", {
      siteId: created.id, authMode: "password", username: "carol", password: "secret",
      schedule: { enabled: false }, verify: false,
    })).data.account;
    const day = (offset) => new Date(Date.now() - offset * 86400000).toISOString();
    // Two confirmed successes in range, one outside, one failed attempt.
    await http.call("PUT", `/api/accounts/${account.id}`, { label: "日历账号", verify: false });
    const state = app.store;
    const stored = state.account(account.id);
    stored.checkins = [
      { at: day(0), ok: true, periodKey: "d0" },
      { at: day(3), ok: true, periodKey: "d3" },
      { at: day(45), ok: true, periodKey: "d45" },
      { at: day(1), ok: false, periodKey: "" },
    ];
    await state.save();
    const view = (await http.call("GET", "/api/state")).data.accounts.find((item) => item.id === account.id);
    assert.equal(view.checkins.length, 2, "only confirmed check-ins inside 30 days are exposed");
    assert.deepEqual(view.checkins.map((item) => typeof item.at), ["string", "string"]);
    assert.equal(stored.checkins.length, 4, "the store keeps its history untouched");
  } finally {
    await http.close();
  }
});

test("batch results list every account with name, site and outcome", async () => {
  const site = turnstileNewApi();
  const { fetchImpl } = fakeFetch(site.routes);
  const { app } = tempApp(fetchImpl);
  // This case checks result shape; batch-delay.test.js owns the real pause contract.
  app.engine.sleep = async () => {};
  const http = await listen(app);
  try {
    const { data: { site: created } } = await http.call("POST", "/api/sites", { gateway: "newapi", baseUrl: "https://ts.example.invalid" });
    const first = (await http.call("POST", "/api/accounts", {
      siteId: created.id, authMode: "password", username: "carol", password: "secret", label: "主号",
    })).data.account;
    await http.call("POST", `/api/accounts/${first.id}/login`, { turnstile: "login-token-1" });
    const second = (await http.call("POST", "/api/accounts", {
      siteId: created.id, authMode: "password", username: "carol", password: "secret", label: "小号",
    })).data.account;
    const started = await http.call("POST", "/api/checkin-all");
    assert.equal(started.status, 202);
    let batch = started.data.batch;
    for (let attempt = 0; attempt < 100 && batch.running; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 20));
      batch = (await http.call("GET", "/api/state")).data.batch;
    }
    assert.equal(batch.running, false);
    assert.equal(batch.total, 2);
    assert.equal(batch.results.length, 2);
    for (const result of batch.results) {
      assert.ok(result.label, "each batch result is labelled");
      assert.ok(result.siteName, "each batch result names its site");
      assert.equal(typeof result.message, "string");
      assert.ok(["success", "already", "unavailable", "failed", "attention"].includes(result.result));
    }
    assert.equal(batch.results[0].accountId, first.id);
    assert.equal(batch.results[1].accountId, second.id);
  } finally {
    await http.close();
  }
});
