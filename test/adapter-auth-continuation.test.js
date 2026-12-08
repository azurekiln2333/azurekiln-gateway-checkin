import { test } from "node:test";
import assert from "node:assert/strict";
import { newapi } from "../server/gateways/newapi.js";
import { sub2api } from "../server/gateways/sub2api.js";
import { CookieJar } from "../server/http.js";
import { totp } from "../server/totp.js";

const A = "synthetic-login-answer-A";
const B = "synthetic-factor-answer-B";
const CODE = "314159";
const FLOW = "synthetic-continuation-flow";
// Public RFC 6238 seed, never a real account secret.
const SEED = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";

function json(status, body, cookie = "") {
  return new Response(JSON.stringify(body), {
    status, headers: { "Content-Type": "application/json", ...(cookie ? { "Set-Cookie": cookie } : {}) },
  });
}

for (const family of ["flow", "legacy"]) {
  for (const source of ["explicit code", "saved TOTP"]) {
    test(`New API ${family} resumes an inline ${source} rejection with B on the same challenge`, async () => {
      let pending = null;
      let logins = 0;
      let factors = 0;
      let clears = 0;
      const calls = [];
      const saved = [];
      const factorPath = family === "flow" ? "/api/user/login/verify" : "/api/user/login/2fa";
      const codeValid = (value) => source === "explicit code" ? value === CODE
        : [-30000, 0, 30000].some((offset) => value === totp(SEED, Date.now() + offset));
      const ctx = {
        site: { baseUrl: "https://continuation.example.test", info: { turnstile: true } },
        creds: { username: "synthetic-user", password: "synthetic-password", turnstile: A, totp: source === "saved TOTP" ? SEED : "" },
        session: { accessToken: "", refreshToken: "", cookies: new CookieJar(), sessionId: "", userId: "" },
        mark: {}, timeoutMs: 5000, note() {}, rememberSecrets() {},
        setPending(value) { pending = value; saved.push(value); },
        // Mirrors the agreed parity context lifetime, not an Engine implementation.
        takePending() { return pending; },
        clearPending() { pending = null; clears += 1; },
        fetch: async (input, init) => {
          const url = new URL(input);
          const body = init.body ? JSON.parse(init.body) : null;
          const headers = new Headers(init.headers);
          calls.push({ path: url.pathname, answer: url.searchParams.get("turnstile"), input: ctx.creds.turnstile, body, headers, pending });
          if (url.pathname === "/api/user/login/encryption-key") return json(404, null);
          if (url.pathname === "/api/user/login") {
            logins += 1;
            if (url.searchParams.get("turnstile") !== A || logins !== 1) {
              return json(400, { success: false, message: "Turnstile answer B is reserved for the pending factor" });
            }
            const challenge = family === "flow"
              ? { require_verification: true, flow_token: FLOW, methods: [{ method: "2fa", available: true }] }
              : { require_2fa: true };
            return json(200, { success: true, data: challenge }, "pending=synthetic-factor-cookie; Path=/; HttpOnly");
          }
          if (url.pathname === factorPath) {
            factors += 1;
            const correctFlow = family === "flow" ? body.flow_token === FLOW && body.method === "2fa"
              : headers.get("Cookie")?.includes("pending=synthetic-factor-cookie");
            if (!correctFlow || !codeValid(body.code)) return json(400, { success: false, message: "Invalid synthetic challenge or code" });
            // Meaningful upstream enforcement: the inline attempt cannot succeed without B.
            if (url.searchParams.get("turnstile") !== B) return json(400, { success: false, message: "Turnstile token is empty; use a fresh answer" });
            return json(200, { success: true, data: { id: 17, username: "synthetic-user" } }, "session=synthetic-authenticated-cookie; Path=/; HttpOnly");
          }
          return json(404, { success: false });
        },
      };
      await assert.rejects(() => newapi.login(ctx, { code: source === "explicit code" ? CODE : "" }), (error) => {
        assert.equal(error.kind, "attention");
        assert.equal(error.needTurnstile, true);
        assert.equal(error.turnstileKind, "login");
        assert.equal(Boolean(error.needCode), source === "explicit code", "manual codes must be re-entered alongside B; stored TOTP can be recomputed");
        return true;
      });
      const retained = pending;
      const beforeRetry = Date.now();
      assert.equal(retained?.type, family, "save the challenge before attempting inline verification");
      assert.equal(retained.token, family === "flow" ? FLOW : "cookie");
      assert.ok(retained.expiresAt > beforeRetry && retained.expiresAt <= beforeRetry + 5 * 60000);
      assert.equal(calls.find((call) => call.path === factorPath).pending, retained, "pending must exist before the first factor request");
      assert.equal(clears, 0, "a rejected factor must not clear pending");
      assert.equal(ctx.creds.turnstile, "");
      assert.equal(ctx.session.cookies.get("pending"), "synthetic-factor-cookie");
      assert.equal(Object.hasOwn(retained, "code"), false, "never retain a one-time code across requests");
      ctx.creds.turnstile = B;
      if (source === "explicit code") {
        const beforeMissingCode = calls.length;
        await assert.rejects(() => newapi.login(ctx), (error) => error.kind === "attention" && error.needCode === true);
        assert.equal(calls.length, beforeMissingCode, "missing manual code must not restart password login or spend B");
        assert.equal(ctx.creds.turnstile, B);
        assert.equal(pending, retained);
      }
      await newapi.login(ctx, { code: source === "explicit code" ? CODE : "" });
      assert.equal(logins, 1, "B must resume the factor rather than spend another password login");
      assert.equal(factors, 2, "the first rejected factor and the successful B factor are distinct requests");
      const posts = calls.filter((call) => call.body !== null);
      assert.deepEqual(posts.map(({ path }) => path), ["/api/user/login", factorPath, factorPath]);
      assert.deepEqual(posts.map(({ answer }) => answer), [A, null, B], "A is never replayed on either factor POST");
      assert.deepEqual(posts.map(({ input }) => input), ["", "", ""]);
      assert.equal(posts[2].pending, retained, "resume the original pending record without extending its expiry");
      assert.equal(saved.length, 1);
      assert.equal(ctx.session.cookies.get("session"), "synthetic-authenticated-cookie");
      assert.equal(ctx.creds.turnstile, "");
      assert.equal(pending, null, "successful adapter authentication clears pending");
      assert.equal(clears, 1);
    });
  }
}

for (const source of ["explicit code", "saved TOTP"]) {
  test(`Sub2API pending ${source} preserves a rejected challenge and clears only after success`, async () => {
    const challenge = { token: "synthetic-sub2-pending", expiresAt: Date.now() + 5 * 60000 };
    let pending = challenge;
    let clears = 0;
    let attempts = 0;
    const ctx = {
      site: { baseUrl: "https://continuation.example.test", info: {} },
      creds: { username: "synthetic@example.test", password: "synthetic-password", totp: source === "saved TOTP" ? SEED : "" },
      session: { accessToken: "", refreshToken: "", cookies: new CookieJar() },
      timeoutMs: 5000, note() {}, setPending() {},
      takePending() { return pending; },
      clearPending() { clears += 1; pending = null; },
      fetch: async (input, init) => {
        const url = new URL(input);
        assert.equal(url.pathname, "/api/v1/auth/login/2fa", "pending must never restart password login");
        const body = JSON.parse(init.body);
        assert.equal(body.temp_token, challenge.token);
        assert.equal(source === "explicit code" ? body.totp_code === CODE
          : [-30000, 0, 30000].some((offset) => body.totp_code === totp(SEED, Date.now() + offset)), true);
        attempts += 1;
        if (attempts === 1) return json(400, { code: 400, message: "Synthetic invalid code" });
        return json(200, { code: 0, data: { access_token: "synthetic-sub2-access", expires_in: 3600 } });
      },
    };
    const options = { code: source === "explicit code" ? CODE : "" };
    await assert.rejects(() => sub2api.login(ctx, options), (error) => error.kind === "attention");
    assert.equal(pending, challenge);
    assert.equal(clears, 0);
    await sub2api.login(ctx, options);
    assert.equal(attempts, 2);
    assert.equal(pending, null);
    assert.equal(clears, 1);
  });
}

for (const source of ["explicit code", "saved TOTP"]) {
  test(`Sub2API initial inline ${source} rejection resumes the same temp token without another login`, async (t) => {
    let now = Date.parse("2026-12-08T12:00:01Z");
    t.mock.method(Date, "now", () => now);
    const tempToken = "synthetic-inline-temp-token";
    const cookies = new CookieJar({ pending: "synthetic-retained-context-cookie" });
    let pending = null;
    let loginCount = 0;
    let factorCount = 0;
    let clearCount = 0;
    const saved = [];
    const calls = [];
    const ctx = {
      site: { baseUrl: "https://sub2api.example.test", info: {} },
      creds: {
        username: "synthetic@example.test", password: "synthetic-password", totp: source === "saved TOTP" ? SEED : "",
        turnstile: A,
      },
      session: { accessToken: "", refreshToken: "", cookies },
      timeoutMs: 5000, note() {}, rememberSecrets() {},
      setPending(value) { pending = value; saved.push(value); },
      takePending() { return pending; },
      clearPending() { pending = null; clearCount += 1; },
      fetch: async (input, init) => {
        const url = new URL(input);
        const body = init.body ? JSON.parse(init.body) : null;
        calls.push({ path: url.pathname, body, input: ctx.creds.turnstile, pending });
        if (url.pathname === "/api/v1/auth/login") {
          loginCount += 1;
          if (loginCount !== 1) return json(401, { code: 401, message: "unexpected password login retry" });
          return json(200, { code: 0, data: { requires_2fa: true, temp_token: tempToken } });
        }
        if (url.pathname === "/api/v1/auth/login/2fa") {
          factorCount += 1;
          assert.equal(body.temp_token, tempToken, "resume the original temporary token");
          if (factorCount === 1) return json(400, { code: 400, message: "验证码错误" });
          assert.equal(source === "explicit code" ? body.totp_code === CODE
            : [-30000, 0, 30000].some((offset) => body.totp_code === totp(SEED, Date.now() + offset)), true);
          return json(200, { code: 0, data: { access_token: "synthetic-inline-access", refresh_token: "synthetic-inline-refresh", expires_in: 3600 } });
        }
        return json(404, null);
      },
    };
    const firstCode = source === "explicit code" ? "000000" : "";
    const retryCode = source === "explicit code" ? CODE : "";
    await assert.rejects(() => sub2api.login(ctx, { code: firstCode }), (error) => error.kind === "attention");
    const retained = pending;
    const beforeRetry = Date.now();
    assert.equal(retained?.token, tempToken, "store the challenge before the first inline factor POST");
    assert.ok(retained.expiresAt > beforeRetry && retained.expiresAt <= beforeRetry + 5 * 60000);
    assert.equal(calls.find((call) => call.path === "/api/v1/auth/login/2fa").pending, retained);
    assert.equal(clearCount, 0, "a rejected factor must preserve pending");
    assert.equal(ctx.creds.turnstile, "", "the password login answer remains consumed");
    assert.deepEqual(calls[0].body, { email: "synthetic@example.test", password: "synthetic-password", turnstile_token: A });
    assert.deepEqual(calls[1].body, { temp_token: tempToken, totp_code: calls[1].body.totp_code });
    assert.equal(typeof calls[1].body.totp_code, "string");
    assert.equal(calls[1].body.totp_code.length, 6, "inline factor uses explicit code or calculated TOTP");
    if (source === "explicit code") assert.equal(calls[1].body.totp_code, "000000");
    else assert.ok([-30000, 0, 30000].some((offset) => calls[1].body.totp_code === totp(SEED, Date.now() + offset)));
    assert.equal(Object.hasOwn(retained, "code"), false, "never persist a manual code in pending state");
    assert.deepEqual(Object.keys(retained).sort(), ["expiresAt", "token"]);
    assert.equal(ctx.session.cookies, cookies);
    assert.equal(cookies.get("pending"), "synthetic-retained-context-cookie");

    now += 30000; // A later request must calculate this step's OTP, not retain the rejected one.
    await sub2api.login(ctx, { code: retryCode });
    assert.equal(calls[2].body.totp_code, source === "explicit code" ? CODE : totp(SEED, now));
    assert.notEqual(calls[2].body.totp_code, calls[1].body.totp_code, "retry submits a new code");
    assert.equal(ctx.session.cookies, cookies, "preserve the original context cookie jar on retry");
    assert.equal(cookies.get("pending"), "synthetic-retained-context-cookie");
    assert.equal(loginCount, 1, "corrected code must not send another password login");
    assert.equal(factorCount, 2);
    assert.equal(saved.length, 1, "retry must retain the same pending deadline");
    assert.equal(pending, null, "successful adoption clears pending");
    assert.equal(clearCount, 1);
    assert.equal(ctx.session.accessToken, "synthetic-inline-access");
    assert.deepEqual(calls.map(({ path }) => path), [
      "/api/v1/auth/login", "/api/v1/auth/login/2fa", "/api/v1/auth/login/2fa",
    ]);
    assert.deepEqual(calls.map(({ input }) => input), ["", "", ""]);
    assert.equal(calls[2].pending, retained);
  });
}

for (const adapterCase of [
  { label: "New API legacy", adapter: newapi, family: "newapi-legacy" },
  { label: "New API flow", adapter: newapi, family: "newapi-flow" },
  { label: "Sub2API", adapter: sub2api, family: "sub2api" },
]) {
  test(`${adapterCase.label} clears a successfully completed challenge for legacy destructive takePending contexts`, async () => {
    let pending = null;
    let passwordLogins = 0;
    let factorPosts = 0;
    const validCode = (value) => [-30000, 0, 30000].some((offset) => value === totp(SEED, Date.now() + offset));
    const calls = [];
    const ctx = {
      site: { baseUrl: "https://legacy-context.example.test", info: {} },
      creds: {
        username: adapterCase.family === "sub2api" ? "synthetic@example.test" : "synthetic-user",
        password: "synthetic-password", totp: SEED, turnstile: "",
      },
      session: { accessToken: "", refreshToken: "", cookies: new CookieJar(), sessionId: "", userId: "" },
      timeoutMs: 5000, note() {}, setPending(value) { pending = value; },
      // Pre-parity context behavior: takePending deletes the stored challenge.
      takePending() { const value = pending; pending = null; return value; },
      fetch: async (input, init) => {
        const url = new URL(input);
        const body = init.body ? JSON.parse(init.body) : null;
        calls.push({ path: url.pathname, body });
        if (url.pathname === "/api/user/login/encryption-key") return json(404, null);
        if (url.pathname === "/api/user/login" || url.pathname === "/api/v1/auth/login") {
          passwordLogins += 1;
          const data = adapterCase.family === "newapi-flow"
            ? { require_verification: true, flow_token: FLOW, methods: [{ method: "2fa", available: true }] }
            : adapterCase.family === "newapi-legacy"
              ? { require_2fa: true }
              : { requires_2fa: true, temp_token: "synthetic-legacy-temp" };
          return adapterCase.family === "sub2api"
            ? json(200, { code: 0, data })
            : json(200, { success: true, data }, "pending=synthetic-cookie-challenge; Path=/; HttpOnly");
        }
        if (["/api/user/login/verify", "/api/user/login/2fa", "/api/v1/auth/login/2fa"].includes(url.pathname)) {
          factorPosts += 1;
          const valid = adapterCase.family === "newapi-flow"
            ? body.flow_token === FLOW && body.method === "2fa" && validCode(body.code)
            : adapterCase.family === "newapi-legacy"
              ? validCode(body.code)
              : body.temp_token === "synthetic-legacy-temp" && validCode(body.totp_code);
          if (!valid) return adapterCase.family === "sub2api"
            ? json(400, { code: 400, message: "synthetic factor invalid" })
            : json(400, { success: false, message: "synthetic factor invalid" });
          return adapterCase.family === "sub2api"
            ? json(200, { code: 0, data: { access_token: `synthetic-access-${passwordLogins}`, expires_in: 3600 } })
            : json(200, { success: true, data: { id: 17, username: "synthetic-user" } }, "session=synthetic-authenticated; Path=/; HttpOnly");
        }
        return json(404, null);
      },
    };

    // Successful inline OTP adoption must not leave a spent challenge behind for
    // the old context shape, which has no explicit clearPending hook.
    await adapterCase.adapter.login(ctx);
    assert.equal(pending, null);
    await adapterCase.adapter.login(ctx);
    assert.equal(passwordLogins, 2, "the second intentional login starts a fresh password flow");
    assert.equal(factorPosts, 2);
    assert.equal(calls.filter(({ path }) => path === (adapterCase.family === "sub2api" ? "/api/v1/auth/login" : "/api/user/login")).length, 2);
  });
}
