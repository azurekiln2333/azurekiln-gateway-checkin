import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createApp } from "../server/index.js";
import { Store } from "../server/store.js";

async function fixture(t, fetchImpl = async () => { throw new Error("metadata edits must not contact the upstream"); }) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "gc-parity-account-edit-"));
  const app = createApp({
    config: {
      dataDir, webDir: path.join(dataDir, "web"), adminPassword: "", secretKey: "", timezone: "UTC",
      renewAheadMinutes: 30, renewIntervalMinutes: 10, requestTimeoutMs: 5000,
    },
    fetchImpl,
    log: { log() {}, warn() {}, error() {} },
  });
  await new Promise((resolve) => app.server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => app.server.close(resolve)));
  const call = async (method, pathname, body) => {
    const response = await fetch(`http://127.0.0.1:${app.server.address().port}${pathname}`, {
      method, headers: { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(5000),
    });
    return { status: response.status, data: await response.json() };
  };
  const importAccounts = (accounts, policy = "skip") => call("POST", "/api/import", {
    policy, file: JSON.stringify({ format: "gateway-checkin-accounts", version: 2, accounts }),
  });
  return { app, call, importAccounts };
}

for (const [name, username] of [
  ["space-only", " "], ["padded", "  原始 username  "], ["255-character", "u".repeat(255)], ["8192-character", "u".repeat(8192)],
]) {
  test(`L01: import, label PUT and export retain a ${name} New API username and identity exactly`, async (t) => {
    let upstreamCalls = 0;
    const { app, call, importAccounts } = await fixture(t, async () => {
      upstreamCalls += 1;
      throw new Error("a label-only edit must not trigger verification");
    });
    const entry = {
      provider: "newapi", site: "https://account-edit.example.invalid", id: "7", name: "legacy label",
      auth_mode: "password", username, password: "  原始 密码\t ",
      token: "original-access", refresh_token: "original-refresh", totp: "JBSWY3DPEHPK3PXP",
    };
    const imported = await importAccounts([entry]);
    assert.equal(imported.status, 200, JSON.stringify(imported.data));
    assert.equal(imported.data.added, 1);
    const account = app.store.accounts[0];
    const identity = structuredClone(account.identity);
    const secrets = app.store.secrets(account);
    // AccountDialog sends the populated username again even when only its
    // label changed. Leave verify at its real default, not a forced false.
    const edited = await call("PUT", `/api/accounts/${account.id}`, {
      label: "edited label", username, authMode: "password", schedule: { ...account.schedule },
    });
    assert.equal(edited.status, 200, JSON.stringify(edited.data));
    assert.equal(edited.data.verify, null, "an unchanged raw username is not a credential edit");
    assert.equal(upstreamCalls, 0);
    assert.equal(app.store.accounts.length, 1);
    assert.equal(app.store.account(account.id), account);
    assert.equal(account.username, username);
    assert.equal(edited.data.account.username, username);
    assert.equal(account.label, "edited label");
    assert.deepEqual(account.identity, identity, "a metadata edit must not invalidate the original identity");
    assert.deepEqual(app.store.secrets(account), secrets, "all configured credential capabilities survive");
    const exported = await call("GET", "/api/export");
    assert.equal(exported.status, 200);
    assert.deepEqual(exported.data.accounts, [{ ...entry, name: "edited label", email: "", user_id: "7" }]);
    const reloaded = new Store(app.config.dataDir, app.store.box);
    assert.equal(reloaded.account(account.id).username, username);
    assert.deepEqual(reloaded.account(account.id).identity, identity);
    assert.deepEqual(reloaded.secrets(reloaded.account(account.id)), secrets);
    for (const invalid of ["", "u".repeat(8193)]) {
      const before = JSON.stringify(app.store.state);
      const beforeDisk = fs.readFileSync(app.store.file, "utf8");
      const rejected = await call("PUT", `/api/accounts/${account.id}`, { username: invalid, label: "must not publish" });
      assert.equal(rejected.status, 400, "New API usernames keep the legacy nonempty 1–8192 bound");
      assert.equal(JSON.stringify(app.store.state), before);
      assert.equal(fs.readFileSync(app.store.file, "utf8"), beforeDisk);
    }
  });
}

test("L01: New API raw usernames do not change Sub2API email trimming or its 254-character limit", async (t) => {
  const { app, call, importAccounts } = await fixture(t);
  const imported = await importAccounts([{
    provider: "chatflows", site: "https://sub-email.example.invalid", id: "42", name: "original",
    username: "mail@example.invalid", email: "mail@example.invalid", token: "sub-email-access",
  }]);
  assert.equal(imported.status, 200, JSON.stringify(imported.data));
  const account = app.store.accounts[0];
  const identity = structuredClone(account.identity);
  const edited = await call("PUT", `/api/accounts/${account.id}`, {
    label: "edited", username: "  mail@example.invalid  ", verify: false,
  });
  assert.equal(edited.status, 200, JSON.stringify(edited.data));
  assert.equal(account.username, "mail@example.invalid");
  assert.deepEqual(account.identity, identity);
  const rejected = await call("PUT", `/api/accounts/${account.id}`, { username: "m".repeat(255), verify: false });
  assert.equal(rejected.status, 400);
  assert.equal(account.username, "mail@example.invalid");
});

function json(status, data, cookie) {
  const headers = new Headers({ "Content-Type": "application/json" });
  if (cookie) headers.append("Set-Cookie", cookie);
  return new Response(JSON.stringify(data), { status, headers });
}

async function loginGrantFixture(t) {
  t.mock.method(Date, "now", () => Date.parse("2026-12-08T12:00:00.000Z"));
  const users = {
    alice: { id: 1, username: "alice", quota: 400000, checked_in: true },
    bob: { id: 2, username: "bob", quota: 100000, checked_in: false },
    charlie: { id: 3, username: "charlie", quota: 600000, checked_in: true },
  };
  const logins = [];
  const fixtureValue = await fixture(t, async (input, init = {}) => {
    const route = `${init.method || "GET"} ${new URL(input).pathname}`;
    if (route === "GET /api/status") return json(200, { success: true, data: { system_name: "Login grant site" } });
    if (route === "GET /api/user/checkin") return json(200, { success: false, message: "无权进行此操作，权限不足" });
    if (route === "GET /api/user/login/encryption-key") return json(404, { success: false, message: "not found" });
    if (route === "POST /api/user/login") {
      const body = JSON.parse(init.body);
      const user = users[body.username];
      if (!user || body.password !== `${body.username}-password`) return json(401, { success: false, message: "invalid login" });
      logins.push(body.username);
      return json(200, { success: true, data: user }, `session=grant-${body.username}; Path=/; HttpOnly`);
    }
    if (route === "GET /api/user/self") {
      const cookies = new Headers(init.headers).get("cookie") || "";
      const user = Object.values(users).find((value) => cookies.includes(`session=grant-${value.username}`));
      return user ? json(200, { success: true, data: user }) : json(401, { success: false, message: "not logged in" });
    }
    return json(404, { success: false, message: "not found" });
  });
  const { app, call } = fixtureValue;
  const added = await call("POST", "/api/sites", { gateway: "newapi", baseUrl: "https://login-grant.example.invalid" });
  assert.equal(added.status, 200, JSON.stringify(added.data));
  assert.equal(added.data.site.info.loginCheckin, true, "use real New API detection and login-grant projection");
  const site = added.data.site;
  const create = async (username) => {
    const saved = await call("POST", "/api/accounts", { siteId: site.id, username, password: `${username}-password` });
    assert.equal(saved.status, 200, JSON.stringify(saved.data));
    assert.equal(saved.data.verify.ok, true, saved.data.verify.message);
    assert.equal(saved.data.account.status.checkedIn, true, "the initial login actually earned a grant");
    return app.store.account(saved.data.account.id);
  };
  const account = await create("alice");
  const unrelated = await create("charlie");
  account.schedule = { enabled: true, time: "08:05", jitter: 0 };
  account.retry = 2;
  account.nextRunAt = "2026-12-09T08:20:00.000Z";
  account.scheduleRunDate = "2026-12-09";
  await app.store.save();
  // A portable local ID matches the existing panel account while replacing its
  // upstream identity; a conflicting known numeric ID must remain distinct.
  const replacement = {
    provider: "newapi", site: site.baseUrl, id: account.id, name: "replacement",
    auth_mode: "password", username: "bob", password: "bob-password",
  };
  return { ...fixtureValue, account, unrelated, replacement, logins };
}

test("L03/P10/R05: replace import clears the old identity grant before Bob logs in without a new grant", async (t) => {
  const { app, call, importAccounts, account, unrelated, replacement, logins } = await loginGrantFixture(t);
  const unrelatedBefore = structuredClone(unrelated);
  const schedule = structuredClone(account.schedule);
  const replaced = await importAccounts([replacement], "replace");
  assert.equal(replaced.status, 200, JSON.stringify(replaced.data));
  assert.deepEqual(replaced.data, { added: 0, updated: 1, skipped: 0, total: 2 });
  assert.deepEqual(logins, ["alice", "charlie"], "import must not perform a reward login");
  assert.equal(app.store.account(account.id), account, "same-ID live object survives the durable replacement");
  assert.equal(account.identity, null);
  assert.equal(account.status, null);
  assert.equal(account.mark, null, "Alice's identity-owned grant must be cleared on the detached import candidate");
  assert.deepEqual(account.schedule, schedule);
  assert.equal(account.retry, 2);
  assert.equal(account.nextRunAt, "2026-12-09T08:20:00.000Z");
  assert.equal(account.scheduleRunDate, "2026-12-09");
  assert.deepEqual(unrelated, unrelatedBefore, "unrelated identities and grants remain untouched");
  const importedDisk = new Store(app.config.dataDir, app.store.box);
  assert.equal(importedDisk.account(account.id).mark, null, "cleared grant is durable before verification");
  assert.deepEqual(importedDisk.account(unrelated.id), unrelatedBefore);
  const loggedIn = await call("POST", `/api/accounts/${account.id}/login`, {});
  assert.equal(loggedIn.status, 200, JSON.stringify(loggedIn.data));
  assert.equal(loggedIn.data.ok, true, loggedIn.data.message);
  assert.deepEqual(logins, ["alice", "charlie", "bob"]);
  assert.equal(loggedIn.data.account.identity.userId, "2");
  assert.equal(loggedIn.data.account.status.checkedIn, false, "Bob has no grant; Alice's day must not make him checked in");
  assert.equal(loggedIn.data.account.status.canCheckin, true);
  assert.equal(loggedIn.data.account.status.todayRewardText, null);
  assert.equal(loggedIn.data.account.status.periodKey, null);
  assert.equal(account.mark?.day ?? null, null);
  const reloaded = new Store(app.config.dataDir, app.store.box);
  assert.equal(reloaded.account(account.id).status.checkedIn, false);
  assert.equal(reloaded.account(account.id).mark?.day ?? null, null);
  assert.deepEqual(unrelated, unrelatedBefore);
});

test("L03: skip import preserves the original login grant and unrelated identities", async (t) => {
  const { app, call, importAccounts, account, unrelated, replacement, logins } = await loginGrantFixture(t);
  const before = structuredClone(account);
  const unrelatedBefore = structuredClone(unrelated);
  const disk = fs.readFileSync(app.store.file, "utf8");
  const skipped = await importAccounts([replacement], "skip");
  assert.equal(skipped.status, 200, JSON.stringify(skipped.data));
  assert.deepEqual(skipped.data, { added: 0, updated: 0, skipped: 1, total: 2 });
  assert.equal(app.store.account(account.id), account);
  assert.deepEqual(account, before);
  assert.deepEqual(unrelated, unrelatedBefore);
  assert.equal(fs.readFileSync(app.store.file, "utf8"), disk);
  const status = await call("POST", `/api/accounts/${account.id}/status`, {});
  assert.equal(status.status, 200, JSON.stringify(status.data));
  assert.equal(status.data.ok, true, status.data.message);
  assert.equal(status.data.account.status.checkedIn, true);
  assert.equal(status.data.account.status.canCheckin, false);
  assert.equal(account.mark.day, before.mark.day);
  assert.equal(account.mark.at, before.mark.at);
  assert.equal(account.retry, before.retry);
  assert.equal(account.nextRunAt, before.nextRunAt);
  assert.deepEqual(logins, ["alice", "charlie"], "skip/status must not consume another login");
  assert.deepEqual(unrelated, unrelatedBefore);
  const reloaded = new Store(app.config.dataDir, app.store.box);
  assert.equal(reloaded.account(account.id).mark.day, before.mark.day);
  assert.equal(reloaded.account(account.id).status.checkedIn, true);
});
