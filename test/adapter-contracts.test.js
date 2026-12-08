import { test } from "node:test";
import assert from "node:assert/strict";
import { newapi } from "../server/gateways/newapi.js";
import { sub2api } from "../server/gateways/sub2api.js";
import { CookieJar } from "../server/http.js";

// Direct adapter tests: no Engine/Store dependency, sockets, or real credentials.
const FIRST_ANSWER = " \tanswer+/=&?%# 雪\r\n";
const NEXT_ANSWER = " \tfresh+/=&?%# 雨 \n";
const CODE = "314159";
const FLOW = "synthetic-flow+/=&雪";
const REASON_PREFIX = "签到未生效：";

function json(status, body, cookies = []) {
  const headers = new Headers({ "Content-Type": "application/json" });
  for (const cookie of cookies) headers.append("Set-Cookie", cookie);
  return new Response(JSON.stringify(body), { status, headers });
}

function fakeFetch(routes, snapshot = () => ({})) {
  const calls = [];
  const fetchImpl = async (input, init = {}) => {
    const url = new URL(input);
    const key = `${init.method || "GET"} ${url.pathname}`;
    const call = {
      key, url, headers: new Headers(init.headers),
      body: init.body === undefined ? undefined : JSON.parse(init.body),
      ...snapshot(),
    };
    calls.push(call);
    const handler = routes[key];
    return handler ? handler(call) : json(404, { message: "Unexpected synthetic route" });
  };
  return { fetchImpl, calls };
}

function adapterContext({ fetch, info = {}, creds = {}, session = {}, pending = null } = {}) {
  let challenge = pending;
  return {
    site: { baseUrl: "https://adapter.example.test", info: { quotaPerUnit: 500000, ...info } },
    timezone: "UTC",
    now: () => Date.parse("2026-12-08T12:00:00Z"),
    timeoutMs: 5000,
    fetch,
    creds: {
      authMode: "password", username: "synthetic-user", password: "synthetic-password",
      totp: "", userId: "17", turnstile: "", ...creds,
    },
    session: {
      accessToken: "synthetic-access", refreshToken: "", cookies: new CookieJar(),
      expiresAt: 0, issuedAt: 0, sessionId: "synthetic-session", userId: "17",
      email: "", username: "", ...session,
    },
    mark: {},
    note() {},
    setPending(value) { challenge = value; },
    takePending() {
      const value = challenge;
      challenge = null;
      return value;
    },
  };
}

function secretSpies(ctx) {
  const remembered = [];
  const messages = [];
  ctx.rememberSecrets = (...values) => remembered.push({ values, input: ctx.creds.turnstile });
  ctx.safeMessage = (message) => {
    messages.push(message);
    return message;
  };
  return { remembered, messages };
}

function assertRemembered(spies, rawAnswer) {
  const events = spies.remembered.filter(({ values }) => values.includes(rawAnswer.trim()));
  assert.equal(events.length, 1, "register the full trimmed answer exactly once");
  assert.equal(events[0].input, rawAnswer, "rememberSecrets must run before the input is cleared");
}

const loginReply = () => json(200, {
  success: true,
  data: { access_token: "synthetic-login-access", session: { sid: "synthetic-session" }, user: { id: 17 } },
});
const checkinReply = () => json(200, { success: true, data: { quota_awarded: 250000 } });
const statusReply = () => json(200, {
  success: true, data: { enabled: true, stats: { checked_in_today: false, records: [] } },
});
const profileReply = () => json(200, { success: true, data: { id: 17, quota: 1000000 } });

const verifications = [
  {
    label: "pending legacy 2FA", path: "/api/user/login/2fa",
    pending: { type: "legacy", token: "cookie" },
    challenge: { require_2fa: true },
    body: { code: CODE },
  },
  {
    label: "pending flow verification", path: "/api/user/login/verify",
    pending: { type: "flow", token: FLOW },
    challenge: { require_verification: true, flow_token: FLOW, methods: [{ method: "2fa", available: true }] },
    body: { flow_token: FLOW, method: "2fa", code: CODE },
  },
];

const protectedPosts = [
  {
    label: "password login", path: "/api/user/login", auth: true,
    run: (ctx) => newapi.login(ctx), reply: loginReply,
    body: { username: "synthetic-user", password: "synthetic-password" },
  },
  ...verifications.map(({ label, path, pending, body }) => ({
    label, path, pending, body, auth: true,
    run: (ctx) => newapi.login(ctx, { code: CODE }), reply: loginReply,
  })),
  {
    label: "standard password check-in", path: "/api/user/checkin", auth: false,
    run: (ctx) => newapi.checkin(ctx), reply: checkinReply, body: {},
  },
];

function protectedFixture(route, { hooks = true, firstReply } = {}) {
  let ctx;
  let attempts = 0;
  const mock = fakeFetch({
    "GET /api/user/login/encryption-key": () => json(404, null),
    [`POST ${route.path}`]: () => {
      attempts += 1;
      return attempts === 1 && firstReply ? firstReply() : route.reply();
    },
  }, () => ({ input: ctx.creds.turnstile }));
  ctx = adapterContext({
    fetch: mock.fetchImpl, creds: { turnstile: FIRST_ANSWER }, pending: route.pending,
    session: { cookies: new CookieJar({ session: "synthetic-pending-cookie" }) },
  });
  return { ctx, calls: mock.calls, spies: hooks ? secretSpies(ctx) : null };
}

function assertNoReplay(route, { ctx, calls, spies }) {
  const posts = calls.filter(({ key }) => key === `POST ${route.path}`);
  assert.equal(posts.length, 2);
  assert.deepEqual(posts.map(({ url }) => url.searchParams.get("turnstile")), [FIRST_ANSWER.trim(), null],
    "only the first protected POST may carry this answer, with special characters intact");
  assert.deepEqual(posts.map(({ input }) => input), ["", ""], "clear the input before either fetch starts");
  assert.equal(ctx.creds.turnstile, "");
  for (const post of posts) assert.deepEqual(post.body, route.body);
  if (spies) assertRemembered(spies, FIRST_ANSWER);
}

for (const route of protectedPosts) {
  for (const hooks of [true, false]) {
    test(`New API ${route.label} consumes once ${hooks ? "with" : "without"} optional secret hooks`, async () => {
      const fixture = protectedFixture(route, { hooks });
      await route.run(fixture.ctx);
      // Restore only the upstream pending challenge, never the spent answer.
      if (route.pending) fixture.ctx.setPending({ ...route.pending });
      await route.run(fixture.ctx);
      assertNoReplay(route, fixture);
      const reads = fixture.calls.filter(({ key }) => key === "GET /api/user/login/encryption-key");
      if (route.path === "/api/user/login") {
        assert.deepEqual(reads.map(({ input }) => input), [FIRST_ANSWER, ""],
          "the encryption-key GET must leave the answer for its following POST");
      }
      for (const { url } of reads) assert.equal(url.searchParams.has("turnstile"), false);
    });
  }
}

const failures = [
  { label: "upstream rejection", kind: "upstream", reply: () => json(200, { success: false, message: "Synthetic rejection" }) },
  { label: "HTTP 401", kind: "auth", reply: () => json(401, { success: false, message: "Synthetic session expired" }) },
  { label: "network failure", kind: "transient", reply: () => { throw new TypeError("Synthetic connection loss"); } },
];

for (const route of protectedPosts) {
  for (const failure of failures) {
    test(`New API ${route.label} does not replay after ${failure.label}`, async () => {
      const fixture = protectedFixture(route, { firstReply: failure.reply });
      const kind = failure.kind === "transient" ? "transient" : route.auth ? "attention" : failure.kind;
      await assert.rejects(() => route.run(fixture.ctx), (error) => error.kind === kind);
      if (route.pending) fixture.ctx.setPending({ ...route.pending });
      await route.run(fixture.ctx);
      assertNoReplay(route, fixture);
    });
  }
}

for (const { label, run, keys } of [
  { label: "status", run: (ctx) => newapi.status(ctx), keys: ["GET /api/user/checkin", "GET /api/user/self"] },
  { label: "identify", run: (ctx) => newapi.identify(ctx), keys: ["GET /api/user/self"] },
  { label: "probe", run: (ctx) => newapi.probe(ctx), keys: ["GET /api/status", "GET /api/user/checkin"] },
]) {
  test(`New API ${label} GETs preserve an available answer without sending it`, async () => {
    let ctx;
    const mock = fakeFetch({
      "GET /api/status": () => json(200, { success: true, data: { system_name: "Synthetic API" } }),
      "GET /api/user/checkin": statusReply,
      "GET /api/user/self": profileReply,
    }, () => ({ input: ctx.creds.turnstile }));
    ctx = adapterContext({ fetch: mock.fetchImpl, creds: { turnstile: FIRST_ANSWER } });
    secretSpies(ctx);
    await run(ctx);
    assert.deepEqual(mock.calls.map(({ key }) => key), keys);
    assert.equal(ctx.creds.turnstile, FIRST_ANSWER);
    for (const call of mock.calls) {
      assert.equal(call.input, FIRST_ANSWER);
      assert.equal(call.url.searchParams.has("turnstile"), false);
    }
  });
}

for (const { label, reply, kind } of [
  { label: "HTTP 503", reply: () => json(503, { success: false }), kind: "transient" },
  { label: "non-JSON response", reply: () => new Response("<html>synthetic failure</html>"), kind: "upstream" },
  { label: "success:false", reply: () => json(200, { success: false, message: "Synthetic key unavailable" }), kind: "upstream" },
  { label: "invalid enabled key", reply: () => json(200, { success: true, data: { enabled: true, kid: "synthetic-key", public_key: "invalid" } }), kind: "upstream" },
]) {
  test(`New API preserves the answer when encryption capability fails: ${label}`, async () => {
    let ctx;
    const mock = fakeFetch({ "GET /api/user/login/encryption-key": reply }, () => ({ input: ctx.creds.turnstile }));
    ctx = adapterContext({ fetch: mock.fetchImpl, creds: { turnstile: FIRST_ANSWER } });
    secretSpies(ctx);
    await assert.rejects(() => newapi.login(ctx), (error) => error.kind === kind);
    assert.deepEqual(mock.calls.map(({ key }) => key), ["GET /api/user/login/encryption-key"]);
    assert.equal(mock.calls[0].input, FIRST_ANSWER);
    assert.equal(mock.calls[0].url.searchParams.has("turnstile"), false);
    assert.equal(ctx.creds.turnstile, FIRST_ANSWER, "no protected POST was constructed");
  });
}

test("New API unprotected refresh preserves an answer for a later protected POST", async () => {
  let ctx;
  const mock = fakeFetch({ "POST /api/user/auth/refresh": loginReply }, () => ({ input: ctx.creds.turnstile }));
  ctx = adapterContext({
    fetch: mock.fetchImpl, creds: { turnstile: FIRST_ANSWER },
    session: { cookies: new CookieJar({ new_api_refresh: "synthetic-refresh-cookie" }) },
  });
  secretSpies(ctx);
  await newapi.refresh(ctx);
  assert.deepEqual(mock.calls.map(({ key }) => key), ["POST /api/user/auth/refresh"]);
  assert.equal(mock.calls[0].input, FIRST_ANSWER);
  assert.equal(mock.calls[0].url.searchParams.has("turnstile"), false);
  assert.equal(ctx.creds.turnstile, FIRST_ANSWER);
});

for (const verification of verifications) {
  test(`New API inline ${verification.label} cannot reuse the password-login answer`, async () => {
    let ctx;
    const mock = fakeFetch({
      "GET /api/user/login/encryption-key": () => json(404, null),
      "POST /api/user/login": () => json(200, { success: true, data: verification.challenge }, ["session=synthetic-2fa-cookie; Path=/"]),
      [`POST ${verification.path}`]: loginReply,
    }, () => ({ input: ctx.creds.turnstile }));
    ctx = adapterContext({ fetch: mock.fetchImpl, creds: { turnstile: FIRST_ANSWER } });
    const spies = secretSpies(ctx);
    await newapi.login(ctx, { code: CODE });
    const posts = mock.calls.filter(({ key }) => key.startsWith("POST "));
    assert.deepEqual(posts.map(({ key }) => key), ["POST /api/user/login", `POST ${verification.path}`]);
    assert.deepEqual(posts.map(({ url }) => url.searchParams.get("turnstile")), [FIRST_ANSWER.trim(), null]);
    assert.deepEqual(posts.map(({ input }) => input), ["", ""]);
    assert.deepEqual(posts[1].body, verification.body);
    assert.equal(ctx.creds.turnstile, "");
    assertRemembered(spies, FIRST_ANSWER);
  });

  test(`New API ${verification.label} accepts a fresh answer on a later code submission`, async () => {
    let ctx;
    const mock = fakeFetch({
      "GET /api/user/login/encryption-key": () => json(404, null),
      "POST /api/user/login": () => json(200, { success: true, data: verification.challenge }, ["session=synthetic-2fa-cookie; Path=/"]),
      [`POST ${verification.path}`]: loginReply,
    }, () => ({ input: ctx.creds.turnstile }));
    ctx = adapterContext({ fetch: mock.fetchImpl, creds: { turnstile: FIRST_ANSWER } });
    const spies = secretSpies(ctx);
    await assert.rejects(() => newapi.login(ctx), (error) => error.kind === "attention" && error.needCode === true);
    const afterPasswordPost = ctx.creds.turnstile;
    ctx.creds.turnstile = NEXT_ANSWER;
    await newapi.login(ctx, { code: CODE });
    const posts = mock.calls.filter(({ key }) => key.startsWith("POST "));
    assert.deepEqual(mock.calls.map(({ key }) => key), [
      "GET /api/user/login/encryption-key", "POST /api/user/login", `POST ${verification.path}`,
    ], "the code continuation must use its pending challenge, not log in again");
    assert.deepEqual(posts.map(({ url }) => url.searchParams.get("turnstile")), [FIRST_ANSWER.trim(), NEXT_ANSWER.trim()]);
    assert.deepEqual(posts.map(({ input }) => input), ["", ""]);
    assert.deepEqual(posts[1].body, verification.body);
    assert.equal(afterPasswordPost, "");
    assert.equal(ctx.creds.turnstile, "");
    assertRemembered(spies, FIRST_ANSWER);
    assertRemembered(spies, NEXT_ANSWER);
  });
}

for (const authMode of ["password", "token"]) {
  test(`New API ${authMode} session survives status GETs and uses a fresh check-in answer without extra login`, async () => {
    let ctx;
    const mock = fakeFetch({
      "GET /api/user/login/encryption-key": () => json(404, null),
      "POST /api/user/login": loginReply,
      "GET /api/user/checkin": statusReply,
      "GET /api/user/self": profileReply,
      "POST /api/user/checkin": checkinReply,
    }, () => ({ input: ctx.creds.turnstile }));
    ctx = adapterContext({
      fetch: mock.fetchImpl,
      creds: authMode === "password" ? { turnstile: FIRST_ANSWER } : { authMode, username: "", password: "" },
    });
    const spies = secretSpies(ctx);
    if (authMode === "password") await newapi.login(ctx);
    const afterLogin = ctx.creds.turnstile;
    const accessToken = ctx.session.accessToken;
    await newapi.status(ctx);
    const afterFirstStatus = ctx.creds.turnstile;
    ctx.creds.turnstile = NEXT_ANSWER;
    const start = mock.calls.length;
    const before = await newapi.status(ctx);
    const statusCalls = mock.calls.slice(start);
    const done = await newapi.checkin(ctx);
    assert.equal(before.canCheckin, true);
    assert.equal(done.rewardText, "+$0.5");
    assert.equal(afterLogin, "");
    assert.equal(afterFirstStatus, "");
    assert.equal(mock.calls.filter(({ key }) => key === "POST /api/user/login").length, authMode === "password" ? 1 : 0);
    assert.deepEqual(statusCalls.map(({ key }) => key), ["GET /api/user/checkin", "GET /api/user/self"]);
    for (const call of statusCalls) {
      assert.equal(call.input, NEXT_ANSWER);
      assert.equal(call.url.searchParams.has("turnstile"), false);
      assert.equal(call.headers.get("Authorization"), `Bearer ${accessToken}`);
    }
    const post = mock.calls.find(({ key }) => key === "POST /api/user/checkin");
    assert.equal(post.url.searchParams.get("turnstile"), NEXT_ANSWER.trim());
    assert.equal(post.headers.get("Authorization"), `Bearer ${accessToken}`);
    assert.equal(post.input, "");
    assert.equal(ctx.creds.turnstile, "");
    assertRemembered(spies, NEXT_ANSWER);
    if (authMode === "password") assertRemembered(spies, FIRST_ANSWER);
  });
}

test("New API login-as-check-in preserves the answer through pre-quota and encryption GETs until login POST", async () => {
  let ctx;
  const mock = fakeFetch({
    "GET /api/user/self": profileReply,
    "GET /api/user/login/encryption-key": () => json(404, null),
    "POST /api/user/login": () => json(200, {
      success: true, data: { access_token: "synthetic-grant-access", id: 17, quota: 1250000, checked_in: true },
    }),
  }, () => ({ input: ctx.creds.turnstile }));
  ctx = adapterContext({ fetch: mock.fetchImpl, info: { loginCheckin: true }, creds: { turnstile: FIRST_ANSWER } });
  const spies = secretSpies(ctx);
  const done = await newapi.checkin(ctx);
  assert.equal(done.rewardText, "+$0.5");
  assert.deepEqual(mock.calls.map(({ key }) => key), [
    "GET /api/user/self", "GET /api/user/login/encryption-key", "POST /api/user/login",
  ]);
  for (const call of mock.calls.slice(0, 2)) {
    assert.equal(call.input, FIRST_ANSWER);
    assert.equal(call.url.searchParams.has("turnstile"), false);
  }
  const post = mock.calls[2];
  assert.equal(post.url.searchParams.get("turnstile"), FIRST_ANSWER.trim());
  assert.equal(post.input, "");
  assert.equal(ctx.creds.turnstile, "");
  assertRemembered(spies, FIRST_ANSWER);
});

/* Sub2API's successful envelope may still carry an unknown check-in reason. */
const sensitiveReasons = [
  { label: "short password across 80", secret: "Q7!", offset: 78, fragment: "Q7", field: "password" },
  { label: "non-ASCII password across 80", secret: "密钥雪", offset: 78, fragment: "密钥", field: "password" },
  { label: "long token across 200", secret: `synthetic-token-${"T".repeat(240)}`, offset: 190, fragment: "synthetic-token-", field: "accessToken" },
];

for (const { label, secret, offset, fragment, field } of sensitiveReasons) {
  test(`Sub2API sanitizes the full unknown reason before cleaning or truncation: ${label}`, async () => {
    const reason = "quota unavailable; ".padEnd(offset, "·") + secret + "; retry after quota reset";
    const mock = fakeFetch({
      "POST /api/v1/user/checkin": () => json(200, { code: 0, data: { reason, claimed_today: false, amount: 25 } }),
    });
    const ctx = adapterContext({
      fetch: mock.fetchImpl, info: { checkin: { variant: "user" } },
      creds: field === "password" ? { password: secret } : { authMode: "token", username: "", password: "" },
      session: field === "accessToken" ? { accessToken: secret } : {},
    });
    const messages = [];
    // Literal replacement spy, not a copy of the engine's secret registry/cleaner.
    ctx.safeMessage = (message) => {
      messages.push(message);
      return message.replaceAll(secret, "[masked]");
    };
    await assert.rejects(() => sub2api.checkin(ctx), (error) => {
      assert.equal(error.kind, "upstream");
      assert.deepEqual(messages, [reason], "safeMessage must see the complete, unformatted reason");
      assert.ok(error.message.startsWith(REASON_PREFIX));
      const diagnostic = error.message.slice(REASON_PREFIX.length);
      assert.ok(diagnostic.length <= 80, "bound the diagnostic after sanitizing and cleaning");
      assert.match(diagnostic, /quota unavailable/, "retain useful non-secret context");
      assert.equal(diagnostic.includes(secret), false);
      assert.equal(diagnostic.includes(fragment), false, "never expose a truncated secret fragment");
      return true;
    });
    assert.deepEqual(mock.calls.map(({ key }) => key), ["POST /api/v1/user/checkin"]);
  });
}

test("Sub2API unknown reason keeps its bounded fallback when safeMessage is absent", async () => {
  const reason = "quota unavailable\n" + "请稍后重试；".repeat(30);
  const mock = fakeFetch({
    "POST /api/v1/user/checkin": () => json(200, { code: 0, data: { reason, claimed_today: false } }),
  });
  const ctx = adapterContext({ fetch: mock.fetchImpl, info: { checkin: { variant: "user" } } });
  await assert.rejects(() => sub2api.checkin(ctx), (error) => {
    assert.equal(error.kind, "upstream");
    assert.ok(error.message.startsWith(REASON_PREFIX));
    const diagnostic = error.message.slice(REASON_PREFIX.length);
    assert.ok(diagnostic.length <= 80);
    assert.match(diagnostic, /quota unavailable/);
    assert.doesNotMatch(diagnostic, /[\r\n]/);
    return true;
  });
});

for (const { label, data, kind } of [
  { label: "OK", data: { reason: "OK", claimed_today: false, amount: 25 } },
  { label: "no reason", data: { claimed_today: false, amount: 25 } },
  { label: "claimed_today despite unknown reason", data: { reason: "SYNTHETIC_PENDING", claimed_today: true, amount: 25 } },
  { label: "duplicate", data: { reason: "CHECKIN_ALREADY_CLAIMED", claimed_today: false, amount: 25 }, kind: "already" },
  { label: "duplicate even when claimed_today", data: { reason: "CHECKIN_ALREADY_CLAIMED", claimed_today: true, amount: 25 }, kind: "already" },
]) {
  test(`Sub2API single-route reason compatibility: ${label}`, async () => {
    const mock = fakeFetch({ "POST /api/v1/user/checkin": () => json(200, { code: 0, data }) });
    const ctx = adapterContext({ fetch: mock.fetchImpl, info: { checkin: { variant: "user" } } });
    secretSpies(ctx);
    if (kind) await assert.rejects(() => sub2api.checkin(ctx), (error) => error.kind === kind);
    else assert.deepEqual(await sub2api.checkin(ctx), { rewardText: "+25" });
    assert.deepEqual(mock.calls.map(({ key }) => key), ["POST /api/v1/user/checkin"]);
  });
}
