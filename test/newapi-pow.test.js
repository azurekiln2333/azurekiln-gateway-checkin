import { test } from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { createServer } from "node:http";
import { newapi } from "../server/gateways/newapi.js";
import { CookieJar, protectFetch, SecretScope } from "../server/http.js";

// Hosted Actions only: real solver/HTTP execution uses synthetic values, never live accounts.
const CHALLENGE_ID = "synthetic-checkin-challenge/+雪";
const PREFIX = "synthetic-runanytime-prefix-";
const ANSWER = " synthetic-one-shot-turnstile+/=& 雪 ";
const UPSTREAM = "https://pow.example.test";

function json(status, body, headers = {}) {
  return new Response(JSON.stringify(body), {
    status, headers: { "Content-Type": "application/json", ...headers },
  });
}

function challengeResponse({ id = CHALLENGE_ID, prefix = PREFIX, difficulty = 8 } = {}) {
  return json(200, {
    success: true,
    data: { challenge_id: id, prefix, difficulty },
  });
}

async function referenceDigest(prefix, counter) {
  const nonce = counter.toString(16).padStart(8, "0");
  return new Uint8Array(await webcrypto.subtle.digest(
    "SHA-256", new TextEncoder().encode(prefix + nonce),
  ));
}

function hasZeroBits(bytes, bits) {
  const binary = [...bytes].map((byte) => byte.toString(2).padStart(8, "0")).join("");
  return binary.startsWith("0".repeat(bits));
}

async function referenceProof(prefix, difficulty, max = 65536) {
  for (let counter = 0; counter < max; counter += 1) {
    if (hasZeroBits(await referenceDigest(prefix, counter), difficulty)) {
      return { nonce: counter.toString(16).padStart(8, "0"), attempts: counter + 1 };
    }
  }
  throw new Error("Bounded hosted WebCrypto oracle did not find the synthetic vector");
}

function fixture({
  info = { powEnabled: true, powMode: "replace", turnstile: true },
  answer = ANSWER,
  timeoutMs = 5000,
  onChallenge,
  onSubmit,
  signal,
} = {}) {
  const calls = [];
  const scope = new SecretScope();
  const remembered = [];
  const cookies = new CookieJar({ session: "synthetic-session-cookie" });
  const accessToken = "synthetic-access-token";
  const userId = "73";
  const rawFetch = async (input, init = {}) => {
    const url = new URL(input);
    const request = {
      url,
      method: init.method || "GET",
      headers: new Headers(init.headers),
      body: init.body === undefined ? undefined : JSON.parse(init.body),
      input: ctx.creds.turnstile,
      cookies,
    };
    calls.push(request);
    if (url.pathname === "/api/user/pow/challenge") {
      return onChallenge ? onChallenge(request, init) : challengeResponse();
    }
    if (url.pathname === "/api/user/checkin" && request.method === "POST") {
      return onSubmit ? onSubmit(request, init) : json(200, {
        success: true, data: { quota_awarded: 125000, checkin_date: "2026-12-08" },
      });
    }
    throw new TypeError(`Unexpected synthetic route ${request.method} ${url.pathname}`);
  };
  const ctx = {
    site: { baseUrl: UPSTREAM, info: { quotaPerUnit: 500000, ...info } },
    timezone: "UTC",
    timeoutMs,
    ...(signal ? { signal } : {}),
    creds: { authMode: "password", username: "synthetic-user", password: "synthetic-password", totp: "", turnstile: answer },
    session: {
      accessToken, refreshToken: "", cookies, expiresAt: 0, issuedAt: 0,
      sessionId: "synthetic-auth-session", userId, email: "", username: "",
    },
    mark: {},
    note() {},
  };
  ctx.fetch = protectFetch(rawFetch, () => scope);
  ctx.rememberSecrets = (...values) => {
    remembered.push({ values, answerAtRegistration: ctx.creds.turnstile });
    scope.remember(...values);
  };
  ctx.safeMessage = (message) => scope.safeMessage(message);
  ctx.safeValue = (value) => scope.safeValue(value);
  return { ctx, calls, scope, remembered, cookies, accessToken, userId };
}

function assertAuthenticatedCall(call, fixtureState) {
  assert.equal(call.headers.get("Authorization"), `Bearer ${fixtureState.accessToken}`);
  assert.equal(call.headers.get("New-Api-User"), fixtureState.userId);
  assert.equal(call.headers.get("Cookie"), "session=synthetic-session-cookie");
}

for (const modeCase of [
  { label: "disabled", info: { powEnabled: false, powMode: "replace", turnstile: true }, expectedProof: false },
  { label: "replace", info: { powEnabled: true, powMode: "replace", turnstile: true }, expectedProof: true },
  { label: "supplement", info: { powEnabled: true, powMode: "supplement", turnstile: true }, expectedProof: true },
  { label: "fallback with Turnstile enabled", info: { powEnabled: true, powMode: "fallback", turnstile: true }, expectedProof: false },
  { label: "fallback without Turnstile", info: { powEnabled: true, powMode: "fallback", turnstile: false }, expectedProof: true },
  { label: "disabled with unknown mode", info: { powEnabled: false, powMode: "unrecognized", turnstile: true }, expectedProof: false },
]) {
  test(`New API check-in PoW mode policy: ${modeCase.label}`, async () => {
    const expected = modeCase.expectedProof ? await referenceProof(PREFIX, 8) : null;
    const state = fixture({ info: modeCase.info, answer: modeCase.expectedProof ? ANSWER : "" });
    const result = await newapi.checkin(state.ctx);
    assert.equal(result.rewardText, "+$0.25");
    const challengeCalls = state.calls.filter(({ url }) => url.pathname === "/api/user/pow/challenge");
    const submits = state.calls.filter(({ url, method }) => url.pathname === "/api/user/checkin" && method === "POST");
    assert.equal(challengeCalls.length, modeCase.expectedProof ? 1 : 0);
    assert.equal(submits.length, 1);
    for (const call of state.calls) assertAuthenticatedCall(call, state);
    if (modeCase.expectedProof) {
      assert.equal(challengeCalls[0].url.search, "?action=checkin");
      assert.equal(challengeCalls[0].input, ANSWER, "challenge GET leaves Turnstile B untouched");
      assert.equal(challengeCalls[0].url.searchParams.has("turnstile"), false);
      assert.equal(submits[0].url.searchParams.get("pow_challenge"), CHALLENGE_ID);
      assert.equal(submits[0].url.searchParams.get("pow_nonce"), expected.nonce);
      assert.equal(submits[0].url.searchParams.get("turnstile"), ANSWER.trim());
      assert.equal(submits[0].input, "", "the protected POST starts after one-shot capture/clear");
    } else {
      assert.equal(submits[0].url.searchParams.has("pow_challenge"), false);
      assert.equal(submits[0].url.searchParams.has("pow_nonce"), false);
      assert.equal(submits[0].url.searchParams.has("turnstile"), false);
      assert.equal(submits[0].input, "");
    }
    assert.equal(state.ctx.creds.turnstile, "");
    assert.equal(state.calls.some(({ url }) => url.pathname === "/api/user/login"), false);
  });
}

for (const mode of ["unrecognized", "", undefined, null, 1, {}, ["replace"]]) {
  test(`unknown enabled PoW mode ${JSON.stringify(mode)} fails before any request`, async () => {
    const state = fixture({ info: { powEnabled: true, powMode: mode, turnstile: false } });
    await assert.rejects(() => newapi.checkin(state.ctx), (error) => error.kind === "attention" && error.code === "POW_INVALID");
    assert.equal(state.calls.length, 0, "do not guess a policy, request a challenge or POST");
    assert.equal(state.ctx.creds.turnstile, ANSWER);
    assert.equal(state.ctx.session.cookies, state.cookies);
  });
}

for (const turnstile of [undefined, null, "false", 0]) {
  test(`fallback requires an explicit Turnstile configuration (${JSON.stringify(turnstile)})`, async () => {
    const state = fixture({ info: { powEnabled: true, powMode: "fallback", turnstile } });
    await assert.rejects(() => newapi.checkin(state.ctx), (error) => error.code === "POW_INVALID");
    assert.equal(state.calls.length, 0);
    assert.equal(state.ctx.creds.turnstile, ANSWER);
  });
}

test("probe projects only the evidenced New API PoW mode values", async () => {
  for (const rawMode of ["replace", "supplement", "fallback", "unrecognized", undefined, null, "", 1, {}, ["replace"]]) {
    const state = fixture();
    state.ctx.fetch = protectFetch(async (input, init = {}) => {
      const url = new URL(input);
      state.calls.push({ url, method: init.method || "GET", headers: new Headers(init.headers), input: state.ctx.creds.turnstile });
      if (url.pathname === "/api/status") return json(200, { success: true, data: {
        system_name: "Synthetic", turnstile_check: true, pow_enabled: true, pow_mode: rawMode,
      } });
      if (url.pathname === "/api/user/checkin") return json(401, { success: false, message: "Unauthorized" });
      throw new TypeError("unexpected probe path");
    }, () => state.scope);
    const result = await newapi.probe(state.ctx);
    const knownMode = ["replace", "supplement", "fallback"].includes(rawMode);
    assert.equal(result.info.powMode, knownMode ? rawMode : "");
    assert.equal(result.info.powEnabled, true);
    assert.equal(result.info.turnstile, true);
    if (!knownMode) {
      state.ctx.site.info = result.info;
      state.calls.length = 0;
      await assert.rejects(() => newapi.checkin(state.ctx), (error) => error.code === "POW_INVALID");
      assert.equal(state.calls.length, 0, "unknown public mode must not become replace during projection");
      assert.equal(state.ctx.creds.turnstile, ANSWER);
    }
  }
});

test("real solver proof is independently recomputed and bound to the GET session", async () => {
  const prefix = "synthetic-UTF8-prefix-雪:";
  const difficulty = 8;
  const expected = await referenceProof(prefix, difficulty);
  const state = fixture({
    info: { powEnabled: true, powMode: "replace", turnstile: true },
    onChallenge: () => challengeResponse({ prefix, difficulty }),
  });
  const turnstileInput = state.ctx.creds.turnstile;
  const answer = turnstileInput.trim();
  const result = await newapi.checkin(state.ctx);
  assert.equal(result.rewardText, "+$0.25");
  assert.deepEqual(state.calls.map(({ method, url }) => `${method} ${url.pathname}`), [
    "GET /api/user/pow/challenge", "POST /api/user/checkin",
  ]);
  const [get, post] = state.calls;
  assertAuthenticatedCall(get, state);
  assertAuthenticatedCall(post, state);
  assert.equal(get.input, turnstileInput);
  assert.equal(get.url.searchParams.get("action"), "checkin");
  assert.equal(post.body && Object.keys(post.body).length, 0);
  assert.equal(post.url.searchParams.get("turnstile"), answer);
  assert.equal(post.url.searchParams.get("pow_challenge"), CHALLENGE_ID);
  assert.equal(post.url.searchParams.get("pow_nonce"), expected.nonce);
  assert.notEqual(expected.nonce, undefined);
  assert.ok(state.remembered.some(({ values, answerAtRegistration }) => values.includes(CHALLENGE_ID)
    && values.includes(prefix) && answerAtRegistration === turnstileInput));
  assert.ok(state.remembered.some(({ values }) => values.includes(expected.nonce)));
  assert.ok(state.remembered.some(({ values, answerAtRegistration }) => values.includes(answer)
    && answerAtRegistration === turnstileInput), "remember the complete captured answer before clearing");
  assert.equal(state.ctx.creds.turnstile, "");
  const echo = `${CHALLENGE_ID} ${prefix} ${expected.nonce} ${answer}`;
  const safe = state.scope.safeMessage(echo);
  for (const secret of [CHALLENGE_ID, prefix, expected.nonce, answer]) assert.equal(safe.includes(secret), false);
});

for (const failure of [
  { label: "401", status: 401, kind: "auth" },
  { label: "429", status: 429, kind: "transient" },
  { label: "403", status: 403, kind: "upstream" },
  { label: "server failure", status: 503, kind: "transient" },
]) {
  test(`challenge GET ${failure.label} failure neither posts nor spends Turnstile`, async () => {
    const state = fixture({ onChallenge: () => json(failure.status, { success: false, message: "synthetic challenge failure" }) });
    await assert.rejects(() => newapi.checkin(state.ctx), (error) => error.kind === failure.kind);
    assert.deepEqual(state.calls.map(({ method, url }) => `${method} ${url.pathname}`), ["GET /api/user/pow/challenge"]);
    assert.equal(state.ctx.creds.turnstile, ANSWER);
  });
}

for (const [label, body] of [
  ["false envelope", { success: false, message: "synthetic unavailable" }],
  ["non-JSON response", null],
  ["array data", { success: true, data: [] }],
  ["missing data", { success: true }],
  ["missing identifier", { success: true, data: { prefix: PREFIX, difficulty: 8 } }],
  ["invalid identifier", { success: true, data: { challenge_id: "bad id", prefix: PREFIX, difficulty: 8 } }],
  ["oversized identifier", { success: true, data: { challenge_id: "x".repeat(257), prefix: PREFIX, difficulty: 8 } }],
  ["invalid prefix", { success: true, data: { challenge_id: CHALLENGE_ID, prefix: "", difficulty: 8 } }],
  ["oversized UTF-8 prefix", { success: true, data: { challenge_id: CHALLENGE_ID, prefix: "雪".repeat(400), difficulty: 8 } }],
  ["invalid difficulty", { success: true, data: { challenge_id: CHALLENGE_ID, prefix: PREFIX, difficulty: 31 } }],
  ["string difficulty", { success: true, data: { challenge_id: CHALLENGE_ID, prefix: PREFIX, difficulty: "8" } }],
]) {
  test(`malformed challenge (${label}) fails closed before POST`, async () => {
    const state = fixture({ onChallenge: () => json(200, body) });
    await assert.rejects(() => newapi.checkin(state.ctx), (error) => error.kind === "attention");
    assert.deepEqual(state.calls.map(({ method }) => method), ["GET"]);
    assert.equal(state.ctx.creds.turnstile, ANSWER);
  });
}

test("challenge GET timeout is bounded, sends no POST and keeps the human answer", async () => {
  const state = fixture({ timeoutMs: 25, onChallenge: (_call, init) => new Promise((resolve, reject) => {
    // Keep the synthetic transport alive until requestJson's timeout aborts it.
    const timer = setTimeout(() => resolve(challengeResponse()), 1000);
    const abort = () => { clearTimeout(timer); reject(init.signal.reason); };
    if (init.signal.aborted) abort();
    else init.signal.addEventListener("abort", abort, { once: true });
  }) });
  await assert.rejects(() => newapi.checkin(state.ctx), (error) => error.kind === "transient");
  assert.equal(state.calls.length, 1);
  assert.equal(state.calls[0].url.pathname, "/api/user/pow/challenge");
  assert.equal(state.ctx.creds.turnstile, ANSWER);
});

test("pre-aborted check-in requests neither challenge nor POST", async () => {
  const controller = new AbortController();
  controller.abort(new Error("synthetic private cancellation reason"));
  const state = fixture({ signal: controller.signal });
  await assert.rejects(() => newapi.checkin(state.ctx), (error) => {
    assert.equal(error.kind, "attention");
    assert.equal(error.code, "POW_ABORTED");
    assert.equal(error.message.includes("synthetic private"), false);
    return true;
  });
  assert.equal(state.calls.length, 0);
  assert.equal(state.ctx.creds.turnstile, ANSWER);
});

test("absolute PoW deadline is retained across challenge acquisition", async (t) => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const state = fixture({ timeoutMs: 5000, onChallenge: () => {
    now += 5001;
    return challengeResponse();
  } });
  await assert.rejects(() => newapi.checkin(state.ctx), (error) => error.code === "POW_TIMEOUT");
  assert.deepEqual(state.calls.map(({ method }) => method), ["GET"]);
  assert.equal(state.ctx.creds.turnstile, ANSWER);
});

test("abort after challenge fetch stops before solver submission and preserves Turnstile", async () => {
  const controller = new AbortController();
  const state = fixture({ signal: controller.signal, onChallenge: () => {
    controller.abort(new Error("synthetic cancel reason"));
    return challengeResponse();
  } });
  await assert.rejects(() => newapi.checkin(state.ctx), (error) => error.kind === "attention" && error.code === "POW_ABORTED");
  assert.deepEqual(state.calls.map(({ method, url }) => `${method} ${url.pathname}`), ["GET /api/user/pow/challenge"]);
  assert.equal(state.ctx.creds.turnstile, ANSWER);
});

test("PoW budget starts before challenge GET; slow challenge response never posts", async () => {
  const state = fixture({ timeoutMs: 120, onChallenge: async () => {
    await new Promise((resolve) => setTimeout(resolve, 160));
    return challengeResponse();
  } });
  await assert.rejects(() => newapi.checkin(state.ctx), (error) => error.kind === "attention" && error.code === "POW_TIMEOUT");
  assert.equal(state.calls.filter(({ method, url }) => method === "POST" && url.pathname === "/api/user/checkin").length, 0);
  assert.equal(state.ctx.creds.turnstile, ANSWER);
});

for (const failure of [
  { label: "Turnstile rejection", response: (url) => json(200, { success: false, message: `Turnstile verification failed ${url.searchParams.get("turnstile")}` }), kind: "attention" },
  { label: "HTTP 401", response: () => json(401, { success: false, message: "session expired" }), kind: "auth" },
  { label: "network failure", response: () => { throw new TypeError("synthetic POST network failure"); }, kind: "transient" },
  { label: "ambiguous upstream rejection", response: (url) => json(200, { success: false, message: `synthetic proof rejected ${url.searchParams.get("pow_nonce")}` }), kind: "upstream" },
]) {
  test(`proof-bearing check-in ${failure.label} consumes the answer and never internally replays`, async () => {
    const state = fixture({
      onSubmit: (call) => failure.response(call.url),
    });
    await assert.rejects(() => newapi.checkin(state.ctx), (error) => {
      assert.equal(error.kind, failure.kind);
      if (failure.label === "Turnstile rejection") {
        assert.equal(error.needTurnstile, true);
        assert.equal(error.turnstileKind, "checkin");
        assert.equal(error.message.includes(ANSWER.trim()), false);
      }
      return true;
    });
    assert.equal(state.calls.filter(({ method, url }) => method === "POST" && url.pathname === "/api/user/checkin").length, 1);
    assert.equal(state.calls.filter(({ url }) => url.pathname === "/api/user/pow/challenge").length, 1);
    assert.equal(state.ctx.creds.turnstile, "");
  });
}

test("fallback mode never infers Turnstile configuration from answer presence", async () => {
  const noAnswer = fixture({ info: { powEnabled: true, powMode: "fallback", turnstile: true }, answer: "",
    onSubmit: () => json(200, { success: false, message: "Turnstile token is empty" }) });
  await assert.rejects(() => newapi.checkin(noAnswer.ctx), (error) => error.kind === "attention" && error.needTurnstile === true);
  assert.deepEqual(noAnswer.calls.map(({ method, url }) => `${method} ${url.pathname}`), ["POST /api/user/checkin"]);

  const answer = fixture({ info: { powEnabled: true, powMode: "fallback", turnstile: true }, answer: ANSWER });
  await newapi.checkin(answer.ctx);
  assert.deepEqual(answer.calls.map(({ method, url }) => `${method} ${url.pathname}`), ["POST /api/user/checkin"]);
  assert.equal(answer.calls[0].url.searchParams.get("turnstile"), ANSWER.trim());
});

test("challenge metadata is registered even when an upstream diagnostic echoes it", async () => {
  const state = fixture({ onChallenge: () => json(200, {
    success: true, data: { challenge_id: CHALLENGE_ID, prefix: PREFIX, difficulty: 31 },
  }) });
  await assert.rejects(() => newapi.checkin(state.ctx), (error) => {
    assert.equal(error.kind, "attention");
    assert.equal(state.ctx.safeMessage(`${CHALLENGE_ID} ${PREFIX}`).includes(CHALLENGE_ID), false);
    assert.equal(state.ctx.safeMessage(`${CHALLENGE_ID} ${PREFIX}`).includes(PREFIX), false);
    return true;
  });
  assert.equal(state.calls.filter(({ method }) => method === "POST").length, 0);
  assert.equal(state.ctx.creds.turnstile, ANSWER);
});

for (const authMode of ["password", "token"]) {
  test(`real HTTP ${authMode} PoW retains CookieJar/auth and obtains a new proof after rejection`, async (t) => {
    const vectors = [0, 1].map((index) => ({
      id: `synthetic-http-${index}/+雪`, prefix: ` synthetic-http-${index}-雪:\n`, difficulty: 8,
    }));
    const expected = await Promise.all(vectors.map(({ prefix, difficulty }) => referenceProof(prefix, difficulty)));
    const answers = [ANSWER.trim(), "synthetic-fresh-http-answer"];
    const observed = [];
    const capturedInputs = [];
    const failures = [];
    const state = fixture({ timeoutMs: 10000 });
    const { ctx, scope, cookies } = state;
    ctx.creds.authMode = authMode;
    if (authMode === "token") {
      ctx.creds.username = "";
      ctx.creds.password = "";
    }
    let challengeCount = 0;
    let postCount = 0;
    const upstream = createServer(async (req, res) => {
      try {
        const url = new URL(req.url, "http://synthetic.test");
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        observed.push({ method: req.method, url, headers: req.headers, body: Buffer.concat(chunks).toString("utf8") });
        assert.equal(req.headers.authorization, `Bearer ${state.accessToken}`);
        assert.equal(req.headers["new-api-user"], state.userId);
        assert.equal(req.headers["x-auth-session"], "synthetic-auth-session");
        res.setHeader("Content-Type", "application/json");
        if (req.method === "GET" && url.pathname === "/api/user/pow/challenge") {
          const index = challengeCount++;
          assert.ok(index < vectors.length, "never retry the challenge inside an operation");
          assert.equal(req.headers.cookie, index === 0 ? "session=synthetic-session-cookie" : "session=synthetic-http-session-0");
          assert.equal(url.search, "?action=checkin");
          const vector = vectors[index];
          res.setHeader("Set-Cookie", `session=synthetic-http-session-${index}; Path=/; HttpOnly`);
          res.end(JSON.stringify({ success: true, data: {
            challenge_id: vector.id, prefix: vector.prefix, difficulty: vector.difficulty,
          } }));
          return;
        }
        assert.equal(req.method, "POST");
        assert.equal(url.pathname, "/api/user/checkin", "no password re-login or refresh");
        const index = postCount++;
        assert.ok(index < vectors.length, "one protected POST per explicit operation");
        assert.equal(req.headers.cookie, `session=synthetic-http-session-${index}`);
        assert.equal(url.searchParams.get("pow_challenge"), vectors[index].id);
        assert.equal(url.searchParams.get("pow_nonce"), expected[index].nonce);
        assert.equal(url.searchParams.get("turnstile"), answers[index]);
        assert.equal(observed.at(-1).body, "{}");
        res.end(JSON.stringify(index === 0
          ? { success: false, message: "Turnstile verification failed" }
          : { success: true, data: { quota_awarded: 125000 } }));
      } catch (error) {
        failures.push(error);
        res.statusCode = 500;
        res.end(JSON.stringify({ success: false, message: "Synthetic assertion failed" }));
      }
    });
    t.after(() => new Promise((resolve) => {
      upstream.close(resolve);
      upstream.closeAllConnections();
    }));
    await new Promise((resolve, reject) => {
      upstream.once("error", reject);
      upstream.listen(0, "127.0.0.1", resolve);
    });
    ctx.site.baseUrl = `http://127.0.0.1:${upstream.address().port}`;
    ctx.fetch = protectFetch((input, init) => {
      capturedInputs.push(ctx.creds.turnstile);
      return globalThis.fetch(input, init);
    }, () => scope);

    await assert.rejects(() => newapi.checkin(ctx), (error) => error.kind === "attention" && error.needTurnstile === true);
    assert.equal(challengeCount, 1);
    assert.equal(postCount, 1);
    assert.equal(ctx.creds.turnstile, "");
    assert.equal(ctx.session.cookies, cookies);
    assert.equal(cookies.get("session"), "synthetic-http-session-0");
    ctx.creds.turnstile = answers[1];
    assert.deepEqual(await newapi.checkin(ctx), { rewardText: "+$0.25" });
    assert.deepEqual(failures, []);
    assert.deepEqual(observed.map(({ method, url }) => `${method} ${url.pathname}`), [
      "GET /api/user/pow/challenge", "POST /api/user/checkin",
      "GET /api/user/pow/challenge", "POST /api/user/checkin",
    ]);
    assert.deepEqual(capturedInputs, [ANSWER, "", answers[1], ""]);
    assert.equal(ctx.session.cookies, cookies);
    assert.equal(cookies.get("session"), "synthetic-http-session-1");
    assert.equal(ctx.session.accessToken, state.accessToken);
    assert.equal(ctx.creds.turnstile, "");
    const secrets = [state.accessToken, "synthetic-session-cookie", "synthetic-auth-session",
      "synthetic-http-session-0", "synthetic-http-session-1", ...answers,
      ...vectors.flatMap(({ id, prefix }, index) => [id, prefix, expected[index].nonce])];
    const safe = scope.safeMessage(secrets.join(" | "));
    for (const secret of secrets) assert.equal(safe.includes(secret), false);
  });
}
