import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createApp } from "../server/index.js";

const SECRETS = {
  accessToken: "synthetic-saved-access",
  refreshToken: "synthetic-saved-refresh",
  password: "synthetic-unrelated-password",
  totp: "JBSWY3DPEHPK3PXP",
  cookies: { session: "synthetic-private-cookie" },
  sessionId: "synthetic-private-session",
};
const ADMIN_PASSWORD = "synthetic-panel-password";

async function fixture(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "gc-token-reveal-"));
  const logs = [];
  let upstreamCalls = 0;
  const app = createApp({
    config: {
      dataDir, webDir: path.join(dataDir, "web"), adminPassword: ADMIN_PASSWORD,
      secretKey: "", timezone: "UTC", renewAheadMinutes: 30,
      renewIntervalMinutes: 10, requestTimeoutMs: 5000,
    },
    fetchImpl: async () => { upstreamCalls += 1; throw new Error("token reveal must not contact the upstream"); },
    log: { log: (...args) => logs.push(args), warn: (...args) => logs.push(args), error: (...args) => logs.push(args) },
  });
  const account = {
    id: "account-reveal", siteId: "site-reveal", authMode: "token", enabled: true,
    userId: "7", label: "Saved account", secrets: {}, history: [],
  };
  app.store.sites.push({ id: account.siteId, gateway: "sub2api", name: "Synthetic site", baseUrl: "https://reveal.example.invalid", info: {} });
  app.store.accounts.push(account);
  app.store.setSecrets(account, SECRETS);
  await app.store.save();
  await new Promise((resolve) => app.server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => app.server.close(resolve)));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  let cookie = "";
  const call = async (method, pathname, body, headers = {}) => {
    const response = await fetch(base + pathname, {
      method,
      headers: { "Content-Type": "application/json", ...(method !== "GET" ? { Origin: base } : {}), ...(cookie ? { Cookie: cookie } : {}), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(5000),
    });
    const setCookie = response.headers.getSetCookie()[0];
    if (setCookie) cookie = setCookie.split(";")[0];
    return { status: response.status, headers: response.headers, data: await response.json() };
  };
  const login = () => call("POST", "/api/auth/login", { password: ADMIN_PASSWORD });
  return { app, account, call, login, logs, upstreamCalls: () => upstreamCalls };
}

test("saved token reveal requires login and same origin and returns only the requested token without writes", async (t) => {
  const h = await fixture(t);
  const route = `/api/accounts/${h.account.id}/reveal-token`;
  const before = fs.readFileSync(h.app.store.file, "utf8");
  const baseline = structuredClone(h.app.store.state);
  const originalSave = h.app.store.save.bind(h.app.store);
  let saves = 0;
  t.mock.method(h.app.store, "save", (...args) => { saves += 1; return originalSave(...args); });
  const originalRecord = h.app.store.record.bind(h.app.store);
  let records = 0;
  t.mock.method(h.app.store, "record", (...args) => { records += 1; return originalRecord(...args); });

  const denied = await h.call("POST", route, { field: "accessToken" });
  assert.equal(denied.status, 401);
  assert.equal(denied.data.error.code, "AUTH_REQUIRED");
  assert.equal((await h.login()).status, 200);

  for (const field of ["accessToken", "refreshToken"]) {
    const revealed = await h.call("POST", route, { field });
    assert.equal(revealed.status, 200);
    assert.deepEqual(revealed.data, { value: SECRETS[field] });
    assert.equal(revealed.headers.get("cache-control"), "no-store");
  }
  for (const field of [undefined, null, 1, "password", "totp", "cookies", "sessionId", "__proto__"]) {
    const invalid = await h.call("POST", route, { field });
    assert.equal(invalid.status, 400);
    assert.equal(invalid.data.error.code, "BAD_REQUEST");
    assert.deepEqual(Object.keys(invalid.data), ["error"]);
  }
  const missing = await h.call("POST", "/api/accounts/account-missing/reveal-token", { field: "accessToken" });
  assert.equal(missing.status, 404);
  assert.equal(missing.data.error.code, "NOT_FOUND");
  const foreign = await h.call("POST", route, { field: "accessToken" }, { Origin: "https://other.example.invalid" });
  assert.equal(foreign.status, 403);
  assert.equal(foreign.data.error.code, "ORIGIN_FORBIDDEN");

  const state = await h.call("GET", "/api/state");
  assert.equal(state.status, 200);
  const publicOutput = JSON.stringify({ state: state.data, denied: denied.data, missing: missing.data, foreign: foreign.data, logs: h.logs });
  for (const secret of [SECRETS.accessToken, SECRETS.refreshToken, SECRETS.password, SECRETS.totp, SECRETS.cookies.session, SECRETS.sessionId]) {
    assert.equal(publicOutput.includes(secret), false, "ordinary responses and logs keep the saved credentials private");
    assert.equal(before.includes(secret), false, "saved credentials remain encrypted on disk");
  }
  assert.equal(saves, 0);
  assert.equal(records, 0);
  assert.equal(h.upstreamCalls(), 0);
  assert.deepEqual(h.app.store.state, baseline);
  assert.equal(fs.readFileSync(h.app.store.file, "utf8"), before);
});

test("revealing an absent token returns an empty value without exposing other saved credentials", async (t) => {
  const h = await fixture(t);
  h.app.store.setSecrets(h.account, { refreshToken: null });
  await h.app.store.save();
  assert.equal((await h.login()).status, 200);
  const revealed = await h.call("POST", `/api/accounts/${h.account.id}/reveal-token`, { field: "refreshToken" });
  assert.equal(revealed.status, 200);
  assert.deepEqual(revealed.data, { value: "" });
});

for (const change of ["rotate", "remove"]) {
  test(`token reveal reads the live account only after a queued ${change} operation finishes`, async (t) => {
    const h = await fixture(t);
    assert.equal((await h.login()).status, 200);
    const gate = Promise.withResolvers();
    const queued = Promise.withResolvers();
    const holder = h.app.engine.exclusive(h.account.id, async () => {
      await gate.promise;
      if (change === "rotate") h.app.store.setSecrets(h.account, { accessToken: "synthetic-rotated-access" });
      else h.app.store.accounts.splice(0, 1);
      await h.app.store.save();
    });
    const originalExclusive = h.app.engine.exclusive.bind(h.app.engine);
    t.mock.method(h.app.engine, "exclusive", (...args) => {
      const pending = originalExclusive(...args);
      queued.resolve();
      return pending;
    });
    const originalAccount = h.app.store.account.bind(h.app.store);
    const accountReads = t.mock.method(h.app.store, "account", (...args) => originalAccount(...args));
    const originalSave = h.app.store.save.bind(h.app.store);
    let saves = 0;
    t.mock.method(h.app.store, "save", (...args) => { saves += 1; return originalSave(...args); });
    const request = h.call("POST", `/api/accounts/${h.account.id}/reveal-token`, { field: "accessToken" });
    try {
      await Promise.race([queued.promise, request.then(() => { throw new Error("reveal must queue on the account lock"); })]);
      assert.equal(accountReads.mock.calls.length, 0, "account lookup waits for its existing operation lock");
      gate.resolve();
      await holder;
      const result = await request;
      if (change === "rotate") {
        assert.equal(result.status, 200);
        assert.deepEqual(result.data, { value: "synthetic-rotated-access" });
      } else {
        assert.equal(result.status, 404);
        assert.equal(result.data.error.code, "NOT_FOUND");
        assert.equal(JSON.stringify(result.data).includes(SECRETS.accessToken), false);
      }
      assert.equal(saves, 1, "only the prior rotation/removal writes; reveal does not");
      assert.equal(h.upstreamCalls(), 0);
    } finally {
      gate.resolve();
      await Promise.allSettled([holder, request]);
    }
  });
}
