import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createApp } from "../server/index.js";
import { newapi } from "../server/gateways/newapi.js";

// Real routes, Engine, adapter, HTTP transport and bounded worker; synthetic
// upstream/session values only. No adapter or proof-solver replacement.
function json(status, body, cookies = []) {
  const headers = new Headers({ "Content-Type": "application/json" });
  for (const cookie of cookies) headers.append("Set-Cookie", cookie);
  return new Response(JSON.stringify(body), { status, headers });
}

async function fixture() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "gc-checkin-auth-"));
  const user = { id: 73, username: "synthetic-user", quota: 1000000 };
  const state = { calls: [], logins: 0, refreshes: 0, challenges: 0, failAt: "", checkedIn: false, failGet: "" };
  const config = {
    host: "127.0.0.1", port: 0, dataDir, webDir: path.join(dataDir, "web"), adminPassword: "",
    secretKey: "", timezone: "UTC", renewAheadMinutes: 30, renewIntervalMinutes: 10, requestTimeoutMs: 5000,
  };
  const app = createApp({ config, log: { log() {}, warn() {}, error() {} }, fetchImpl: async (input, init = {}) => {
    const url = new URL(input);
    const method = init.method || "GET";
    const headers = new Headers(init.headers);
    const call = { url, method, headers };
    state.calls.push(call);
    if (url.pathname === "/api/status") return json(200, { success: true, data: {
      system_name: "Synthetic PoW", pow_enabled: true, pow_mode: "supplement", turnstile_check: true,
    } });
    if (url.pathname === "/api/user/login/encryption-key") return json(404, { success: false });
    if (url.pathname === "/api/user/login" && method === "POST") {
      state.logins += 1;
      return json(200, { success: true, data: user }, [`session=synthetic-session-${state.logins}; Path=/; HttpOnly`]);
    }
    if (url.pathname === "/api/user/auth/refresh") {
      state.refreshes += 1;
      assert.equal(headers.get("X-Auth-Session"), "synthetic-refresh-session");
      assert.ok(headers.get("Cookie")?.includes("new_api_refresh=synthetic-refresh-old"));
      return json(200, { success: true, data: {
        access_token: "synthetic-access-new", access_expires_at: Date.now() + 3600000,
        session: { sid: "synthetic-refresh-session" }, user,
      } }, ["new_api_refresh=synthetic-refresh-new; Path=/; HttpOnly"]);
    }
    const authenticated = headers.get("New-Api-User") === "73"
      && (headers.get("Cookie")?.includes(`session=synthetic-session-${state.logins}`)
        || headers.get("Authorization") === "Bearer synthetic-access-new");
    if (!authenticated) return json(401, { success: false, message: "session expired" });
    if (method === "GET" && state.failGet === url.pathname) {
      state.failGet = "";
      return json(401, { success: false, message: "access expired" });
    }
    if (method === "GET" && headers.get("Authorization") === "Bearer synthetic-access-new") state.onAuthenticatedGet?.();
    if (url.pathname === "/api/user/self") return json(200, { success: true, data: user });
    if (url.pathname === "/api/user/pow/challenge") {
      state.challenges += 1;
      assert.equal(url.search, "?action=checkin");
      if (state.failAt === "challenge") return json(401, { success: false, message: "challenge session expired" });
      const challengeId = `synthetic-challenge-${state.challenges}`;
      const prefix = `synthetic-proof-${state.challenges}:`;
      state.proof = { challengeId, prefix };
      state.onChallenge?.();
      return json(200, { success: true, data: { challenge_id: challengeId, prefix, difficulty: 8 } });
    }
    if (url.pathname === "/api/user/checkin" && method === "GET") return json(200, { success: true, data: {
      enabled: true, stats: { checked_in_today: state.checkedIn, records: [] },
    } });
    if (url.pathname === "/api/user/checkin" && method === "POST") {
      assert.equal(url.searchParams.get("pow_challenge"), state.proof.challengeId);
      const nonce = url.searchParams.get("pow_nonce");
      assert.match(nonce, /^[0-9a-f]{8}$/);
      assert.equal(createHash("sha256").update(state.proof.prefix + nonce, "utf8").digest()[0], 0,
        "the submitted proof comes from the real bounded worker");
      if (state.failAt === "post") return json(401, { success: false,
        message: `proof session expired ${url.searchParams.get("turnstile")} ${state.proof.challengeId} ${nonce}`,
      });
      state.checkedIn = true;
      return json(200, { success: true, data: { quota_awarded: 125000 } });
    }
    throw new Error(`Unexpected synthetic route ${method} ${url.pathname}`);
  } });
  await new Promise((resolve) => app.server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const cookies = new Map();
  const request = async (method, pathname, body) => {
    const response = await fetch(base + pathname, {
      method,
      headers: { "Content-Type": "application/json", Cookie: [...cookies].map(([key, value]) => `${key}=${value}`).join("; ") },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    for (const cookie of response.headers.getSetCookie()) {
      const [pair] = cookie.split(";");
      const index = pair.indexOf("=");
      cookies.set(pair.slice(0, index), pair.slice(index + 1));
    }
    const data = await response.json();
    assert.equal(response.status, 200, JSON.stringify(data));
    return data;
  };
  const site = (await request("POST", "/api/sites", { gateway: "newapi", baseUrl: "https://pow.example.test" })).site;
  const credentials = { siteId: site.id, authMode: "password", username: user.username, password: "synthetic-password" };
  return {
    app, state, request, credentials,
    close: () => new Promise((resolve) => app.server.close(resolve)),
    disk: () => fs.readFileSync(path.join(dataDir, "state.json"), "utf8"),
  };
}

function count(state, method, pathname) {
  return state.calls.filter((call) => call.method === method && call.url.pathname === pathname).length;
}

for (const kind of ["saved", "ephemeral"]) {
  for (const failure of ["challenge", "post"]) {
    test(`${kind} check-in ${failure} 401 never renews or replays its callback`, async () => {
      const f = await fixture();
      try {
        const { app, state, request, credentials } = f;
        let endpoint = "/api/accounts/checkin-once";
        let account;
        const durableBefore = f.disk();
        const liveBefore = structuredClone(app.store.state);
        if (kind === "saved") {
          account = (await request("POST", "/api/accounts", credentials)).account;
          endpoint = `/api/accounts/${account.id}/checkin`;
        } else {
          const primed = await request("POST", "/api/accounts/preview", credentials);
          assert.equal(primed.ok, true, primed.message);
        }
        assert.equal(state.logins, 1);
        const originalSave = app.store.save.bind(app.store);
        let saves = 0;
        app.store.save = (...args) => { saves += 1; return originalSave(...args); };
        state.calls.length = 0;
        state.failAt = failure;
        const answer = "synthetic-failed-answer-B";
        const failed = await request("POST", endpoint, { ...credentials, turnstile: answer });
        assert.equal(kind === "saved" ? failed.account.lastRun.result : failed.ok, kind === "saved" ? "failed" : false);
        assert.equal(count(state, "GET", "/api/user/pow/challenge"), 1, "one operation obtains at most one challenge");
        assert.equal(count(state, "POST", "/api/user/checkin"), failure === "post" ? 1 : 0, "no proof-bearing POST replay");
        assert.equal(count(state, "POST", "/api/user/login"), 0, "auth callback rejection never forces a fresh login");
        assert.equal(state.refreshes, 0);
        assert.equal(state.logins, 1);
        if (kind === "saved") {
          assert.equal(app.store.secrets(app.store.account(account.id)).cookies.session, "synthetic-session-1",
            "the callback's auth rejection does not clear the retained session");
        } else {
          assert.equal(saves, 0);
          assert.deepEqual(app.store.state, liveBefore);
          assert.equal(f.disk(), durableBefore);
          assert.equal(app.engine.pending.size, 0);
        }
        const output = JSON.stringify([failed, await request("GET", "/api/state"), f.disk()]);
        assert.equal(output.includes(answer), false);
        if (state.proof) {
          assert.equal(output.includes(state.proof.challengeId), false);
          assert.equal(output.includes(state.proof.prefix), false);
        }

        // A new explicit user operation is permitted to obtain a fresh proof.
        const previousChallenge = state.challenges;
        state.failAt = "";
        state.calls.length = 0;
        const next = await request("POST", endpoint, { ...credentials, turnstile: "synthetic-fresh-answer-C" });
        assert.equal(kind === "saved" ? next.account.lastRun.result : next.ok, kind === "saved" ? "success" : true);
        assert.equal(state.challenges, previousChallenge + 1);
        assert.equal(count(state, "GET", "/api/user/pow/challenge"), 1);
        assert.equal(count(state, "POST", "/api/user/checkin"), 1);
        assert.equal(count(state, "POST", "/api/user/login"), kind === "ephemeral" ? 1 : 0,
          "only a disposed unsaved binding needs a new initial login");
        if (kind === "ephemeral") {
          assert.equal(saves, 0);
          assert.deepEqual(app.store.state, liveBefore);
          assert.equal(f.disk(), durableBefore);
          assert.equal(app.engine.pending.size, 0);
        }
      } finally {
        await f.close();
      }
    });
  }
}

function refreshSession(f, account, { expired = false } = {}) {
  f.app.store.setSecrets(account, {
    accessToken: "synthetic-access-old", cookies: { new_api_refresh: "synthetic-refresh-old" }, sessionId: "synthetic-refresh-session",
  });
  account.session = {
    issuedAt: new Date(Date.now() - 3600000).toISOString(),
    expiresAt: new Date(Date.now() + (expired ? -1000 : 3600000)).toISOString(),
  };
}

for (const get of ["/api/user/checkin", "/api/user/self"]) {
  test(`ordinary authenticated GET ${get} still refreshes, checkpoints and retries once`, async () => {
    const f = await fixture();
    try {
      const saved = await f.request("POST", "/api/accounts", f.credentials);
      assert.equal(saved.verify.ok, true);
      const account = f.app.store.account(saved.account.id);
      refreshSession(f, account);
      // Let the first GET reach the controlled 401, rather than fail the fixture's
      // normal auth guard before the adapter can exercise its default retry.
      const session = f.app.store.secrets(account);
      f.app.store.setSecrets(account, { cookies: { ...session.cookies, session: "synthetic-session-1" } });
      f.state.calls.length = 0;
      f.state.failGet = get;
      const durable = () => {
        const stored = JSON.parse(f.disk()).accounts.find((value) => value.id === account.id);
        assert.equal(f.app.store.secrets(stored).accessToken, "synthetic-access-new");
        assert.equal(f.app.store.secrets(stored).cookies.new_api_refresh, "synthetic-refresh-new");
        assert.ok(stored.session.lastRefreshAt);
      };
      f.state.onAuthenticatedGet = durable;
      const response = await f.request("POST", `/api/accounts/${account.id}/status`, {});
      assert.equal(response.ok, true, response.message);
      assert.equal(f.state.refreshes, 1);
      assert.equal(f.state.logins, 1, "normal renewal prefers refresh over password login");
      assert.equal(count(f.state, "GET", get), 2);
      assert.equal(f.app.store.secrets(account).accessToken, "synthetic-access-new");
      assert.equal(f.app.store.secrets(account).cookies.new_api_refresh, "synthetic-refresh-new");
      assert.equal(count(f.state, "GET", "/api/user/pow/challenge"), 0);
      assert.equal(count(f.state, "POST", "/api/user/checkin"), 0);
    } finally {
      await f.close();
    }
  });
}

test("retryAuth false still renews and durably checkpoints before its first callback", async () => {
  const f = await fixture();
  let ctx;
  try {
    const saved = await f.request("POST", "/api/accounts", f.credentials);
    const account = f.app.store.account(saved.account.id);
    refreshSession(f, account, { expired: true });
    await f.app.store.save();
    f.state.calls.length = 0;
    f.state.onChallenge = () => {
      const stored = JSON.parse(f.disk()).accounts.find((value) => value.id === account.id);
      assert.equal(f.app.store.secrets(stored).accessToken, "synthetic-access-new");
      assert.equal(f.app.store.secrets(stored).cookies.new_api_refresh, "synthetic-refresh-new");
      assert.ok(stored.session.lastRefreshAt);
    };
    ctx = f.app.engine.context(account);
    ctx.creds.turnstile = "synthetic-initial-answer";
    const result = await f.app.engine.authed(ctx, newapi, () => newapi.checkin(ctx), { retryAuth: false });
    assert.equal(result.rewardText, "+$0.25");
    assert.equal(f.state.refreshes, 1);
    assert.equal(f.state.logins, 1);
    assert.deepEqual(f.state.calls.map(({ method, url }) => `${method} ${url.pathname}`), [
      "POST /api/user/auth/refresh", "GET /api/user/pow/challenge", "POST /api/user/checkin",
    ]);
    assert.equal(ctx.creds.turnstile, "");
  } finally {
    ctx?.clearSecrets();
    await f.close();
  }
});
