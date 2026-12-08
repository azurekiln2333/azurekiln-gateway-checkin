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


