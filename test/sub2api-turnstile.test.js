import { test } from "node:test";
import assert from "node:assert/strict";
import { sub2api } from "../server/gateways/sub2api.js";
import { newapi } from "../server/gateways/newapi.js";
import { CookieJar } from "../server/http.js";

// Synthetic upstreams only. Public keys here are fake identifiers, not live keys.
const ANSWER = " synthetic-answer+/=&?%#雪 ";
const SITEKEY = "synthetic-public-site-key";
const USER = { id: 17, email: "synthetic@example.test" };

function json(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function context(fetchImpl, { turnstile = ANSWER, pending = null } = {}) {
  let challenge = pending;
  return {
    site: { baseUrl: "https://verification.example.test", info: {} },
    timeoutMs: 5000, fetch: fetchImpl,
    creds: { username: USER.email, password: "synthetic-password", totp: "", turnstile },
    session: { accessToken: "synthetic-access", refreshToken: "", cookies: new CookieJar(), userId: "17" },
    mark: {}, note() {},
    setPending(value) { challenge = value; },
    takePending() { const value = challenge; challenge = null; return value; },
  };
}

const issued = () => json(200, {
  code: 0, data: { access_token: "synthetic-issued-access", refresh_token: "synthetic-refresh", expires_in: 3600, user: USER },
});

for (const outcome of ["success", "Turnstile rejection", "HTTP 401", "network failure"]) {
  test(`Sub2API login consumes body.turnstile_token once after ${outcome}`, async () => {
    let ctx;
    const posts = [];
    const remembered = [];
    const fetchImpl = async (input, init) => {
      const url = new URL(input);
      posts.push({ url, body: JSON.parse(init.body), input: ctx.creds.turnstile });
      if (posts.length === 1) {
        if (outcome === "Turnstile rejection") return json(400, { code: 400, message: "turnstile verification failed" });
        if (outcome === "HTTP 401") return json(401, { code: 401, message: "Synthetic credential rejection" });
        if (outcome === "network failure") throw new TypeError("Synthetic network failure");
      }
      return issued();
    };
    ctx = context(fetchImpl);
    ctx.rememberSecrets = (...values) => remembered.push({ values, input: ctx.creds.turnstile });
    if (outcome === "success") await sub2api.login(ctx);
    else await assert.rejects(() => sub2api.login(ctx), (error) => error.kind === (outcome === "network failure" ? "transient" : "attention"));
    const afterFirst = ctx.creds.turnstile;
    await sub2api.login(ctx);
    assert.equal(afterFirst, "");
    assert.equal(ctx.creds.turnstile, "");
    assert.equal(posts.length, 2);
    assert.deepEqual(posts.map(({ input }) => input), ["", ""], "clear before sending either POST");
    assert.equal(posts[0].body.turnstile_token, ANSWER.trim());
    assert.deepEqual(posts[1].body, { email: USER.email, password: "synthetic-password" }, "do not replay an answer or add an empty upstream field");
    for (const post of posts) {
      assert.equal(post.url.pathname, "/api/v1/auth/login");
      assert.equal(post.url.searchParams.has("turnstile"), false, "Sub2API expects JSON, not the New API query field");
    }
    const registrations = remembered.filter(({ values }) => values.includes(ANSWER.trim()));
    assert.equal(registrations.length, 1);
    assert.equal(registrations[0].input, ANSWER, "register before clearing");
  });
}

test("Sub2API forwards one login answer without requiring optional secret hooks", async () => {
  let ctx;
  const posts = [];
  ctx = context(async (input, init) => {
    posts.push({ body: JSON.parse(init.body), input: ctx.creds.turnstile });
    return issued();
  });
  await sub2api.login(ctx);
  assert.equal(posts[0].body.turnstile_token, ANSWER.trim());
  assert.equal(posts[0].input, "");
  assert.equal(ctx.creds.turnstile, "");
});

test("Sub2API can retry with a fresh login answer on the same context", async () => {
  let ctx;
  const bodies = [];
  const fresh = "synthetic-fresh-answer";
  ctx = context(async (input, init) => {
    bodies.push(JSON.parse(init.body));
    return bodies.length === 1 ? json(400, { code: 400, message: "turnstile verification failed" }) : issued();
  });
  await assert.rejects(() => sub2api.login(ctx), (error) => error.kind === "attention");
  ctx.creds.turnstile = fresh;
  await sub2api.login(ctx);
  assert.deepEqual(bodies.map((body) => body.turnstile_token), [ANSWER.trim(), fresh]);
  assert.equal(ctx.session.accessToken, "synthetic-issued-access");
  assert.equal(ctx.creds.turnstile, "");
});

test("Sub2API login rejection requests a fresh login verification without echoing the answer", async () => {
  const ctx = context(async () => json(400, { code: 400, message: `turnstile verification failed: ${ANSWER.trim()}` }));
  await assert.rejects(() => sub2api.login(ctx), (error) => {
    assert.equal(error.kind, "attention");
    assert.equal(error.needTurnstile, true);
    assert.equal(error.turnstileKind, "login");
    assert.equal(error.message.includes(ANSWER.trim()), false);
    assert.match(error.message, /Turnstile/);
    return true;
  });
  assert.equal(ctx.creds.turnstile, "");
});

test("Sub2API pending 2FA keeps its challenge and never reuses the login answer", async () => {
  let ctx;
  const calls = [];
  ctx = context(async (input, init) => {
    const url = new URL(input);
    calls.push({ path: url.pathname, body: JSON.parse(init.body), input: ctx.creds.turnstile });
    if (url.pathname.endsWith("/login")) return json(200, { code: 0, data: { requires_2fa: true, temp_token: "synthetic-pending" } });
    return issued();
  });
  await assert.rejects(() => sub2api.login(ctx), (error) => error.needCode === true);
  const afterLogin = ctx.creds.turnstile;
  await sub2api.login(ctx, { code: "314159" });
  assert.equal(afterLogin, "");
  assert.deepEqual(calls.map(({ path }) => path), ["/api/v1/auth/login", "/api/v1/auth/login/2fa"]);
  assert.equal(calls[0].body.turnstile_token, ANSWER.trim());
  assert.deepEqual(calls[1].body, { temp_token: "synthetic-pending", totp_code: "314159" });
  assert.equal(calls[1].input, "");
});

for (const adapter of [sub2api, newapi]) {
  for (const key of [SITEKEY, undefined, 123, { invalid: true }]) {
    test(`${adapter.id} exposes only a public string sitekey (${typeof key}) without consuming an answer`, async () => {
      let ctx;
      const calls = [];
      ctx = context(async (input, init) => {
        const url = new URL(input);
        calls.push({ method: init.method, url, input: ctx.creds.turnstile });
        if (url.pathname === "/api/v1/settings/public") return json(200, { code: 0, data: { site_name: "Synthetic", turnstile_enabled: true, turnstile_site_key: key } });
        if (url.pathname === "/api/status") return json(200, { success: true, data: { system_name: "Synthetic", turnstile_check: true, turnstile_site_key: key } });
        return adapter === sub2api ? json(401, { code: 401 }) : json(401, { success: false, message: "未登录" });
      });
      const result = await adapter.probe(ctx);
      assert.equal(result.info.turnstile, true);
      assert.equal(result.info.turnstileSiteKey, typeof key === "string" ? SITEKEY : "");
      assert.equal(ctx.creds.turnstile, ANSWER);
      for (const call of calls) {
        assert.equal(call.method, "GET");
        assert.equal(call.input, ANSWER);
        assert.equal(call.url.searchParams.has("turnstile"), false);
      }
    });
  }
}

test("Sub2API token status and refresh do not consume an answer", async () => {
  let ctx;
  const calls = [];
  ctx = context(async (input, init) => {
    const url = new URL(input);
    calls.push({ method: init.method, path: url.pathname, input: ctx.creds.turnstile });
    if (url.pathname === "/api/checkin/status") return json(200, { code: 0, data: { can_checkin: true, checked_in: false } });
    if (url.pathname === "/api/v1/auth/me") return json(200, { code: 0, data: USER });
    return issued();
  });
  ctx.session.refreshToken = "synthetic-refresh";
  await sub2api.status(ctx);
  await sub2api.identify(ctx);
  await sub2api.refresh(ctx);
  assert.equal(ctx.creds.turnstile, ANSWER);
  assert.deepEqual(calls.map(({ path }) => path), ["/api/checkin/status", "/api/v1/auth/me", "/api/v1/auth/refresh"]);
  for (const call of calls) assert.equal(call.input, ANSWER);
});
