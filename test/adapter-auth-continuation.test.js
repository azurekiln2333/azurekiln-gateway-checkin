import { test } from "node:test";
import assert from "node:assert/strict";
import { newapi } from "../server/gateways/newapi.js";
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
      // The consumer, not the adapter, clears pending only after authentication succeeds.
      const authenticate = async (code) => {
        const result = await newapi.login(ctx, { code });
        ctx.clearPending();
        return result;
      };
      await assert.rejects(() => authenticate(source === "explicit code" ? CODE : ""), (error) => {
        assert.equal(error.kind, "attention");
        assert.equal(error.needTurnstile, true);
        assert.equal(error.turnstileKind, "login");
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
      ctx.creds.turnstile = B;
      await authenticate(source === "explicit code" ? CODE : totp(SEED));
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
      assert.equal(pending, null, "successful consumer clears pending");
      assert.equal(clears, 1);
    });
  }
}
