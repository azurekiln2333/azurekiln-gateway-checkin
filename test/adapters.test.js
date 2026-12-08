import { test } from "node:test";
import assert from "node:assert/strict";
import { sub2api } from "../server/gateways/sub2api.js";
import { newapi } from "../server/gateways/newapi.js";
import { CookieJar } from "../server/http.js";

function json(status, body, cookies = []) {
  const headers = new Headers({ "Content-Type": "application/json" });
  for (const cookie of cookies) headers.append("Set-Cookie", cookie);
  return new Response(body === null ? "null" : JSON.stringify(body), { status, headers });
}

function text(status, body, contentType = "text/html") {
  return new Response(body, { status, headers: new Headers({ "Content-Type": contentType }) });
}

function fakeFetch(routes) {
  const calls = [];
  const fetchImpl = async (input, init = {}) => {
    const url = new URL(input);
    const headers = Object.fromEntries(Object.entries(init.headers || {}).map(([k, v]) => [k.toLowerCase(), v]));
    const body = init.body ? JSON.parse(init.body) : undefined;
    const key = `${init.method || "GET"} ${url.pathname}`;
    calls.push({ key, headers, body, url, search: url.searchParams });
    const handler = routes[key];
    if (!handler) return json(404, null);
    return handler({ url, search: url.searchParams, headers, body });
  };
  return { fetchImpl, calls };
}

function adapterContext(site, { fetch, creds = {}, session = {}, mark = {}, timezone = "Asia/Shanghai", now, checkpoint } = {}) {
  return {
    site,
    timezone,
    now,
    timeoutMs: 5000,
    fetch,
    creds: { username: "", password: "", totp: "", ...creds },
    session: {
      accessToken: "", refreshToken: "", cookies: new CookieJar(), expiresAt: 0,
      issuedAt: 0, sessionId: "", userId: "", email: "", username: "", ...session,
    },
    mark,
    // Optional contract seam: engine flushes the adopted session here before follow-ups.
    ...(checkpoint ? { checkpoint } : {}),
    note() {},
    setPending() {},
    takePending() {
      return null;
    },
  };
}

const todayKey = (timeZone = "Asia/Shanghai") => new Intl.DateTimeFormat("en-CA", { timeZone }).format(new Date());

/* ---------------- Sub2API ---------------- */

test("Sub2API detects the /api/v1/check-in family on a site without the legacy route", async () => {
  const routes = {
    "GET /api/v1/settings/public": () => json(200, { code: 0, data: { site_name: "Gogo", turnstile_enabled: false } }),
    "GET /api/checkin/status": () => json(404, null),
    "GET /api/v1/check-in/status": () => json(401, { code: 401, message: "请先登录" }),
  };
  const { fetchImpl, calls } = fakeFetch(routes);
  const site = { baseUrl: "https://gogo.example.com", info: {} };
  const result = await sub2api.probe(adapterContext(site, { fetch: fetchImpl }));
  assert.equal(result.name, "Gogo");
  assert.deepEqual(result.info.checkin, { variant: "v1" });
  assert.ok(calls.some((call) => call.key === "GET /api/checkin/status"));
  assert.ok(calls.some((call) => call.key === "GET /api/v1/check-in/status"));
});

test("Sub2API keeps the legacy /api/checkin family when it answers", async () => {
  const routes = {
    "GET /api/v1/settings/public": () => json(200, { code: 0, data: { site_name: "OmniAi" } }),
    "GET /api/checkin/status": () => json(401, { code: 401, message: "请先登录" }),
  };
  const { fetchImpl, calls } = fakeFetch(routes);
  const site = { baseUrl: "https://omni.example.com", info: {} };
  const result = await sub2api.probe(adapterContext(site, { fetch: fetchImpl }));
  assert.deepEqual(result.info.checkin, { variant: "legacy" });
  assert.ok(!calls.some((call) => call.key === "GET /api/v1/check-in/status"));
});

test("Sub2API reports no standard check-in route for a custom-only site", async () => {
  const routes = {
    "GET /api/v1/settings/public": () => json(200, { code: 0, data: { site_name: "Xingchi" } }),
    "GET /api/checkin/status": () => json(404, null),
    "GET /api/v1/check-in/status": () => json(404, null),
    "GET /api/v1/redeem/checkin": () => json(404, null),
  };
  const { fetchImpl } = fakeFetch(routes);
  const site = { baseUrl: "https://xingchi.example.com", info: {} };
  const result = await sub2api.probe(adapterContext(site, { fetch: fetchImpl }));
  assert.equal(result.info.checkin, null);
});

test("Sub2API parses the v1 status shape and reads the reward from the v1 POST", async () => {
  const routes = {
    "GET /api/v1/check-in/status": () => json(200, {
      code: 0,
      data: {
        enabled: true, checked_in_today: false, today_reward: 5.75, base_reward: 5,
        current_streak: 3, check_in_date: "2026-12-08", balance: 51.49279271,
      },
    }),
    "POST /api/v1/check-in": () => json(200, { code: 0, data: { today_reward: 5.75 } }),
  };
  const { fetchImpl, calls } = fakeFetch(routes);
  const site = { baseUrl: "https://gogo.example.com", info: { checkin: { variant: "v1" } } };
  const context = adapterContext(site, { fetch: fetchImpl, session: { accessToken: "at" } });
  const status = await sub2api.status(context);
  assert.equal(status.checkedIn, false);
  assert.equal(status.canCheckin, true);
  assert.equal(status.balanceText, "51.49");
  const done = await sub2api.checkin(context);
  assert.equal(done.rewardText, "+5.75");
  assert.ok(calls.some((call) => call.key === "POST /api/v1/check-in"));
});

test("Sub2API falls back to the v1 family at runtime and remembers it on the site", async () => {
  const routes = {
    "GET /api/checkin/status": () => json(404, null),
    "GET /api/v1/check-in/status": () => json(200, { code: 0, data: { enabled: true, checked_in_today: true, today_reward: 1, balance: 3 } }),
  };
  const { fetchImpl } = fakeFetch(routes);
  const site = { baseUrl: "https://gogo.example.com", info: {} };
  const context = adapterContext(site, { fetch: fetchImpl, session: { accessToken: "at" } });
  const status = await sub2api.status(context);
  assert.equal(status.checkedIn, true);
  assert.deepEqual(site.info.checkin, { variant: "v1" });
});

test("Sub2API legacy status accepts string amounts and reports the period", async () => {
  const routes = {
    "GET /api/checkin/status": () => json(200, {
      code: 0,
      data: {
        checked_in: false, can_checkin: true, balance: "782.68951560", amount: "298.00000000",
        period_key: "2026-12", next_reset_at: "2026-12-09T00:00:00+08:00", reward_min: 288, reward_max: 288,
      },
    }),
    "POST /api/checkin": () => json(200, { code: 0, data: { amount: "298.00000000" } }),
  };
  const { fetchImpl } = fakeFetch(routes);
  const site = { baseUrl: "https://omni.example.com", info: { checkin: { variant: "legacy" } } };
  const context = adapterContext(site, { fetch: fetchImpl, session: { accessToken: "at" } });
  const status = await sub2api.status(context);
  assert.equal(status.checkedIn, false);
  assert.equal(status.balanceText, "782.69");
  assert.equal(status.periodKey, "2026-12");
  const done = await sub2api.checkin(context);
  assert.equal(done.rewardText, "+298");
});

test("Sub2API detects the single-route /api/v1/user/checkin family", async () => {
  const routes = {
    "GET /api/v1/settings/public": () => json(200, { code: 0, data: { site_name: "Xingchi", turnstile_enabled: true } }),
    "GET /api/checkin/status": () => json(404, null),
    "GET /api/v1/check-in/status": () => json(404, null),
    "GET /api/v1/user/checkin": () => json(401, { code: "UNAUTHORIZED", message: "Authorization header is required" }),
  };
  const { fetchImpl } = fakeFetch(routes);
  const result = await sub2api.probe(adapterContext({ baseUrl: "https://xingchi.example.com", info: {} }, { fetch: fetchImpl }));
  assert.deepEqual(result.info.checkin, { variant: "user" });
  assert.equal(result.info.turnstile, true);
});

test("Sub2API reads and submits the single-route /api/v1/user/checkin family", async () => {
  let claimed = false;
  const status = () => ({
    enabled: true, claimed_today: claimed, amount: 25, balance: claimed ? 125 : 100,
    total_count: claimed ? 3 : 2, total_amount: 75,
  });
  const routes = {
    "GET /api/v1/user/checkin": () => json(200, { code: 0, data: status() }),
    "POST /api/v1/user/checkin": () => {
      if (claimed) return json(200, { code: 0, data: { ...status(), reason: "CHECKIN_ALREADY_CLAIMED" } });
      claimed = true;
      return json(200, { code: 0, data: status() });
    },
  };
  const { fetchImpl, calls } = fakeFetch(routes);
  const site = { baseUrl: "https://xingchi.example.com", info: { checkin: { variant: "user" } } };
  const context = adapterContext(site, { fetch: fetchImpl, session: { accessToken: "at" } });
  const before = await sub2api.status(context);
  assert.equal(before.checkedIn, false);
  assert.equal(before.canCheckin, true);
  assert.equal(before.balanceText, "100");
  assert.equal(before.rewardRangeText, "25");
  const done = await sub2api.checkin(context);
  assert.equal(done.rewardText, "+25");
  const after = await sub2api.status(context);
  assert.equal(after.checkedIn, true);
  assert.equal(after.todayRewardText, "+25");
  assert.equal(calls.filter((entry) => entry.key === "POST /api/v1/user/checkin").length, 1);
  await assert.rejects(() => sub2api.checkin(context), (error) => error.kind === "already");
});

test("Sub2API treats an external-only site as a human step, never a POST", async () => {
  const routes = {
    "GET /api/checkin/status": () => json(404, null),
    "GET /api/v1/check-in/status": () => json(404, null),
    "GET /api/v1/user/checkin": () => json(404, null),
    "GET /api/v1/redeem/checkin": () => json(404, null),
  };
  const { fetchImpl, calls } = fakeFetch(routes);
  const site = { baseUrl: "https://custom.example.com", info: { checkin: null } };
  const context = adapterContext(site, { fetch: fetchImpl, session: { accessToken: "at" } });
  const status = await sub2api.status(context);
  assert.equal(status.enabled, false);
  assert.equal(status.canCheckin, false);
  assert.match(status.message, /外部|手动/);
  await assert.rejects(() => sub2api.checkin(context), (error) => error.kind === "disabled");
  assert.equal(calls.filter((entry) => entry.key.startsWith("POST ")).length, 0);
});

/* ---------------- New API ---------------- */

test("New API probe flags login-as-check-in when the standard route denies permission", async () => {
  const routes = {
    "GET /api/status": () => json(200, { success: true, data: { system_name: "Agent Router", turnstile_check: false } }),
    "GET /api/user/checkin": () => json(200, { success: false, message: "无权进行此操作，权限不足" }),
  };
  const { fetchImpl } = fakeFetch(routes);
  const result = await newapi.probe(adapterContext({ baseUrl: "https://agentrouter.org", info: {} }, { fetch: fetchImpl }));
  assert.equal(result.info.loginCheckin, true);
  assert.equal(result.info.checkinEnabled, false);
});

test("New API probe reports standard check-in, PoW and Turnstile availability", async () => {
  const routes = {
    "GET /api/status": () => json(200, {
      success: true,
      data: { system_name: "Run", checkin_enabled: true, pow_enabled: true, turnstile_check: true, password_login_enabled: true, quota_per_unit: 500000 },
    }),
    "GET /api/user/checkin": () => json(401, { success: false, message: "Unauthorized, invalid access token" }),
  };
  const { fetchImpl } = fakeFetch(routes);
  const result = await newapi.probe(adapterContext({ baseUrl: "https://runanytime.example.com", info: {} }, { fetch: fetchImpl }));
  assert.equal(result.info.loginCheckin, false);
  assert.equal(result.info.checkinEnabled, true);
  assert.equal(result.info.powEnabled, true);
  assert.equal(result.info.turnstile, true);
});

test("New API login-as-check-in: a fresh login counts as the day's check-in", async () => {
  let quota = 1000000;
  const routes = {
    "GET /api/user/self": () => json(200, { success: true, data: { id: 9, username: "u", quota } }),
    "GET /api/user/login/encryption-key": () => json(404, { success: false }),
    "POST /api/user/login": () => {
      quota += 250000;
      return json(200, { success: true, data: { id: 9, username: "u", quota } }, ["session=s-new; Path=/; HttpOnly"]);
    },
  };
  const { fetchImpl, calls } = fakeFetch(routes);
  const site = { baseUrl: "https://agentrouter.org", info: { loginCheckin: true, quotaPerUnit: 500000, quotaDisplayType: "USD" } };
  const context = adapterContext(site, {
    fetch: fetchImpl,
    creds: { username: "u", password: "pw" },
    session: { cookies: new CookieJar({ session: "s-old" }), userId: "9" },
    mark: { day: "2026-12-01" },
  });
  const done = await newapi.checkin(context);
  assert.equal(done.rewardText, "+$0.5");
  assert.equal(context.mark.day, todayKey());
  assert.equal(context.mark.rewardText, "+$0.5");
  assert.ok(calls.some((call) => call.key === "POST /api/user/login"));
});

test("New API login-as-check-in: status reads the persisted mark without logging in", async () => {
  const routes = {
    "GET /api/user/self": () => json(200, { success: true, data: { id: 9, username: "u", quota: 500000 } }),
  };
  const { fetchImpl, calls } = fakeFetch(routes);
  const site = { baseUrl: "https://agentrouter.org", info: { loginCheckin: true, quotaPerUnit: 500000 } };
  const context = adapterContext(site, {
    fetch: fetchImpl,
    session: { accessToken: "at" },
    mark: { day: todayKey(), rewardText: "+$25" },
  });
  const status = await newapi.status(context);
  assert.equal(status.checkedIn, true);
  assert.equal(status.canCheckin, false);
  assert.equal(status.todayRewardText, "+$25");
  assert.ok(!calls.some((call) => call.key === "POST /api/user/login"));
});

test("New API login-as-check-in measures the delta from the quota read this run", async () => {
  let quota = 1000000;
  const routes = {
    "GET /api/user/self": () => json(200, { success: true, data: { id: 9, quota } }),
    "GET /api/user/login/encryption-key": () => json(404, { success: false }),
    "POST /api/user/login": () => {
      quota += 1250000;
      return json(200, { success: true, data: { id: 9, quota: 0, checked_in: true } }, ["session=s-new; Path=/; HttpOnly"]);
    },
  };
  const { fetchImpl } = fakeFetch(routes);
  const site = { baseUrl: "https://agentrouter.org", info: { loginCheckin: true, quotaPerUnit: 500000, quotaDisplayType: "USD" } };
  const context = adapterContext(site, {
    fetch: fetchImpl,
    creds: { username: "u", password: "pw" },
    session: { cookies: new CookieJar({ session: "s-old" }), userId: "9" },
    mark: {},
  });
  const status = await newapi.status(context);
  assert.equal(status.balanceText, "$2");
  // The login answer reports a zero placeholder; the baseline read this run still measures the gain.
  const done = await newapi.checkin(context);
  assert.equal(done.rewardText, "+$2.5");
  assert.equal(context.mark.day, todayKey());
});

test("New API login-as-check-in flags a login that granted nothing", async () => {
  const routes = {
    "GET /api/user/self": () => json(200, { success: true, data: { id: 9, quota: 60562615 } }),
    "GET /api/user/login/encryption-key": () => json(404, { success: false }),
    "POST /api/user/login": () => json(200, { success: true, data: { id: 9, quota: 0, checked_in: false } }, ["session=s-new; Path=/; HttpOnly"]),
  };
  const { fetchImpl } = fakeFetch(routes);
  const site = { baseUrl: "https://agentrouter.org", info: { loginCheckin: true, quotaPerUnit: 500000 } };
  const context = adapterContext(site, {
    fetch: fetchImpl,
    creds: { username: "u", password: "pw" },
    session: { cookies: new CookieJar({ session: "s-old" }), userId: "9" },
    mark: {},
  });
  await assert.rejects(() => newapi.checkin(context), (error) => error.kind === "attention");
  assert.equal(context.mark.day, undefined);
});

test("New API login-as-check-in: a stale mark allows another fresh login", async () => {
  const routes = {
    "GET /api/user/self": () => json(200, { success: true, data: { id: 9, username: "u", quota: 500000 } }),
  };
  const { fetchImpl } = fakeFetch(routes);
  const site = { baseUrl: "https://agentrouter.org", info: { loginCheckin: true, quotaPerUnit: 500000 } };
  const context = adapterContext(site, {
    fetch: fetchImpl,
    session: { accessToken: "at" },
    mark: { day: "2026-12-01" },
  });
  const status = await newapi.status(context);
  assert.equal(status.checkedIn, false);
  assert.equal(status.canCheckin, true);
});

/* ---------------- p3 回归：适配器侧 ---------------- */

test("New API keeps the plaintext fallback only for a genuinely missing key endpoint", async () => {
  const success = () =>
    json(200, { success: true, data: { access_token: "at", session: { sid: "s" }, user: { id: 1 } } }, ["session=x"]);
  for (const capability of [() => json(404, null), () => json(405, null), () => json(200, { success: true, data: { enabled: false } })]) {
    const { fetchImpl } = fakeFetch({ "GET /api/user/login/encryption-key": capability, "POST /api/user/login": success });
    const site = { baseUrl: "https://open.example.com", info: {} };
    const context = adapterContext(site, { fetch: fetchImpl, creds: { username: "u", password: "pw" } });
    await newapi.login(context);
    assert.equal(context.session.accessToken, "at");
  }
});

test("New API stops login instead of downgrading when the capability fails", async () => {
  const failures = [
    ["HTTP 500 HTML", () => text(500, "<html>error</html>")],
    ["HTTP 500 JSON", () => json(500, { success: false, message: "boom" })],
    ["HTTP 200 HTML", () => text(200, "<html>challenge</html>")],
    ["HTTP 200 success:false", () => json(200, { success: false, message: "key unavailable" })],
  ];
  for (const [label, capability] of failures) {
    const { fetchImpl, calls } = fakeFetch({
      "GET /api/user/login/encryption-key": capability,
      "POST /api/user/login": () => json(200, { success: true, data: { access_token: "at" } }, ["session=x"]),
    });
    const site = { baseUrl: "https://locked.example.com", info: { encryption: true } };
    const context = adapterContext(site, { fetch: fetchImpl, creds: { username: "u", password: "pw" } });
    await assert.rejects(() => newapi.login(context), (error) => error.kind === "transient" || error.kind === "upstream", label);
    assert.equal(calls.filter((call) => call.key === "POST /api/user/login").length, 0, label);
  }
});

test("New API asks the upstream for its own month and maps today's reward", async () => {
  const routes = {
    // No `month` argument: the upstream defaults to its own current month, which
    // by construction contains upstream-today. The record list is upstream-dated.
    "GET /api/user/checkin": () => json(200, { success: true, data: { enabled: true, min_quota: 500000, max_quota: 1000000,
      stats: { checked_in_today: true, records: [{ checkin_date: "2027-02-27", quota_awarded: 500000 }, { checkin_date: "2027-03-01", quota_awarded: 1000000 }] } } }),
    "GET /api/user/self": () => json(200, { success: true, data: { id: 5, quota: 2000000 } }),
  };
  const { fetchImpl, calls } = fakeFetch(routes);
  const site = { baseUrl: "https://utc.example.com", info: { quotaPerUnit: 500000, quotaDisplayType: "USD" } };
  const context = adapterContext(site, {
    fetch: fetchImpl, timezone: "America/Los_Angeles",
    session: { accessToken: "at", userId: "5" },
    now: () => Date.parse("2027-03-01T00:05:00Z"),
  });
  const status = await newapi.status(context);
  assert.equal(status.checkedIn, true);
  assert.equal(status.todayRewardText, "+$2");
  assert.equal(status.periodKey, "2027-03-01");
  const call = calls.find((entry) => entry.key === "GET /api/user/checkin");
  assert.equal(call.search.get("month"), null, "must let the upstream choose its own month");
});

test("New API ignores the record list when the upstream reports no check-in today", async () => {
  const routes = {
    "GET /api/user/checkin": () => json(200, { success: true, data: { enabled: true, min_quota: 500000, max_quota: 1000000,
      stats: { checked_in_today: false, records: [{ checkin_date: "2027-02-27", quota_awarded: 500000 }] } } }),
    "GET /api/user/self": () => json(200, { success: true, data: { id: 5, quota: 2000000 } }),
  };
  const { fetchImpl } = fakeFetch(routes);
  const site = { baseUrl: "https://utc.example.com", info: { quotaPerUnit: 500000, quotaDisplayType: "USD" } };
  const context = adapterContext(site, { fetch: fetchImpl, session: { accessToken: "at", userId: "5" } });
  const status = await newapi.status(context);
  assert.equal(status.checkedIn, false);
  assert.equal(status.canCheckin, true);
  assert.equal(status.todayRewardText, null, "yesterday's record must not become today's reward");
  assert.equal(status.periodKey, null);
});

test("New API forwards a one-time Turnstile result from ctx.creds", async () => {
  const routes = {
    "GET /api/user/login/encryption-key": () => json(404, null),
    "POST /api/user/login": () => json(200, { success: true, data: { access_token: "at", session: { sid: "s" }, user: { id: 1 } } }, ["session=x"]),
  };
  const { fetchImpl, calls } = fakeFetch(routes);
  const site = { baseUrl: "https://ts.example.com", info: { turnstile: true } };
  const context = adapterContext(site, { fetch: fetchImpl, creds: { username: "u", password: "pw", turnstile: "TS-TOKEN" }, session: { accessToken: "at" } });
  await newapi.login(context);
  assert.equal(calls.find((call) => call.key === "POST /api/user/login").search.get("turnstile"), "TS-TOKEN");
});

test("New API turns a consumed Turnstile answer into a fresh attention request", async () => {
  // A Turnstile answer is spent by the first POST. A second call with the same value
  // must surface as an attention request, never as a silent success.
  const routes = {
    "GET /api/user/checkin": () => json(200, { success: true, data: { enabled: true, stats: { checked_in_today: false, records: [] } } }),
    "POST /api/user/checkin": () => json(200, { success: false, message: "Turnstile verification failed, please refresh and try again!" }),
  };
  const { fetchImpl } = fakeFetch(routes);
  const site = { baseUrl: "https://ts.example.com", info: { turnstile: true } };
  const context = adapterContext(site, { fetch: fetchImpl, creds: { turnstile: "SPENT-TOKEN" }, session: { accessToken: "at" } });
  await assert.rejects(
    () => newapi.checkin(context),
    (error) => error.kind === "attention" && error.needTurnstile === true && error.turnstileKind === "checkin",
  );
});

test("New API forwards Turnstile for a token-mode account instead of refusing", async () => {
  const routes = {
    "GET /api/user/checkin": () => json(200, { success: true, data: { enabled: true, stats: { checked_in_today: false, records: [] } } }),
    "POST /api/user/checkin": () => json(200, { success: true, data: { quota_awarded: 1000, checkin_date: "2027-03-01" } }),
  };
  const { fetchImpl, calls } = fakeFetch(routes);
  const site = { baseUrl: "https://ts.example.com", info: { turnstile: true } };
  const context = adapterContext(site, { fetch: fetchImpl, creds: { authMode: "token", turnstile: "TS-TOKEN" }, session: { accessToken: "at" } });
  await newapi.checkin(context);
  assert.equal(calls.find((call) => call.key === "POST /api/user/checkin").search.get("turnstile"), "TS-TOKEN");
});

test("New API reports a missing Turnstile result as a human step, not a failure", async () => {
  const routes = {
    "GET /api/user/checkin": () => json(200, { success: true, data: { enabled: true, stats: { checked_in_today: false, records: [] } } }),
    "POST /api/user/checkin": () => json(200, { success: false, message: "Turnstile token is empty" }),
  };
  const { fetchImpl } = fakeFetch(routes);
  const site = { baseUrl: "https://ts.example.com", info: { turnstile: true } };
  const context = adapterContext(site, { fetch: fetchImpl, session: { accessToken: "at" } });
  await assert.rejects(
    () => newapi.checkin(context),
    (error) => error.kind === "attention" && error.needTurnstile === true && error.turnstileKind === "checkin",
  );
});

test("New API login-as-check-in keeps a new grant's reward independent of yesterday's mark", async () => {
  const routes = {
    "GET /api/user/self": () => json(200, { success: true, data: { id: 9, quota: 500000 } }),
    "GET /api/user/login/encryption-key": () => json(404, null),
    // The site confirms today's grant but publishes no fresh amount.
    "POST /api/user/login": () => json(200, { success: true, data: { id: 9, quota: 500000, checked_in: true } }, ["session=x"]),
  };
  const { fetchImpl } = fakeFetch(routes);
  const site = { baseUrl: "https://agentrouter.org", info: { loginCheckin: true, quotaPerUnit: 500000 } };
  const mark = { day: "2020-01-01", at: "2020-01-01T00:00:00.000Z", rewardText: "+$2.5" };
  const context = adapterContext(site, { fetch: fetchImpl, creds: { username: "u", password: "pw" }, mark });
  await newapi.checkin(context);
  assert.equal(mark.rewardText, null, "yesterday's amount must not survive into today's mark");
  assert.notEqual(mark.day, "2020-01-01");
});

test("New API login-as-check-in checkpoints before the follow-up profile read", async () => {
  const routes = {
    "GET /api/user/login/encryption-key": () => json(404, null),
    "POST /api/user/login": () => json(200, { success: true, data: { id: 9, quota: 250000, checked_in: true } }, ["session=x"]),
    "GET /api/user/self": () => json(200, { success: true, data: { id: 9, quota: 500000 } }),
  };
  const { fetchImpl, calls } = fakeFetch(routes);
  const site = { baseUrl: "https://agentrouter.org", info: { loginCheckin: true } };
  let profileReadsAtCheckpoint = null;
  const checkpoint = async () => {
    profileReadsAtCheckpoint = calls.filter((call) => call.key === "GET /api/user/self").length;
  };
  const context = adapterContext(site, { fetch: fetchImpl, creds: { username: "u", password: "pw" }, checkpoint });
  await newapi.checkin(context);
  // The upfront quota read happens before login; nothing may follow it before the flush.
  assert.equal(profileReadsAtCheckpoint, 1, "the adopted session must be durable before follow-up reads");
});

test("New API login-as-check-in stops when the checkpoint rejects", async () => {
  const routes = {
    "GET /api/user/login/encryption-key": () => json(404, null),
    "POST /api/user/login": () => json(200, { success: true, data: { id: 9, quota: 250000, checked_in: true } }, ["session=x"]),
    "GET /api/user/self": () => json(200, { success: true, data: { id: 9, quota: 500000 } }),
  };
  const { fetchImpl, calls } = fakeFetch(routes);
  const site = { baseUrl: "https://agentrouter.org", info: { loginCheckin: true } };
  const checkpoint = async () => {
    throw new Error("disk full");
  };
  const context = adapterContext(site, { fetch: fetchImpl, creds: { username: "u", password: "pw" }, checkpoint });
  await assert.rejects(() => newapi.checkin(context), /disk full/);
  assert.equal(calls.filter((call) => call.key === "GET /api/user/self").length, 1, "no downstream read after a failed flush");
});

test("New API login-as-check-in forwards the Turnstile result through the fresh login", async () => {
  const routes = {
    "GET /api/user/self": () => json(200, { success: true, data: { id: 9, quota: 500000 } }),
    "GET /api/user/login/encryption-key": () => json(404, null),
    "POST /api/user/login": () => json(200, { success: true, data: { id: 9, quota: 750000, checked_in: true } }, ["session=x"]),
  };
  const { fetchImpl, calls } = fakeFetch(routes);
  const site = { baseUrl: "https://agentrouter.org", info: { loginCheckin: true, quotaPerUnit: 500000 } };
  const context = adapterContext(site, { fetch: fetchImpl, creds: { username: "u", password: "pw", turnstile: "TS-TOKEN" }, session: { cookies: new CookieJar({ session: "s-old" }), userId: "9" } });
  await newapi.checkin(context);
  assert.equal(calls.find((call) => call.key === "POST /api/user/login").search.get("turnstile"), "TS-TOKEN");
});

test("Sub2API legacy status falls back to the fixed amount when no range is published", async () => {
  const routes = {
    "GET /api/checkin/status": () => json(200, { code: 0, data: { can_checkin: true, checked_in: false, amount: 50, balance: 10 } }),
  };
  const { fetchImpl } = fakeFetch(routes);
  const site = { baseUrl: "https://omni.example.com", info: { checkin: { variant: "legacy" } } };
  const context = adapterContext(site, { fetch: fetchImpl, session: { accessToken: "at" } });
  const status = await sub2api.status(context);
  assert.equal(status.canCheckin, true);
  assert.equal(status.rewardRangeText, "50");
});
