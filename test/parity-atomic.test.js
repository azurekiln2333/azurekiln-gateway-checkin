import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createApp } from "../server/index.js";

async function fixture(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "gc-parity-atomic-"));
  const app = createApp({
    config: {
      dataDir, webDir: path.join(dataDir, "web"), adminPassword: "", secretKey: "", timezone: "Asia/Shanghai",
      renewAheadMinutes: 30, requestTimeoutMs: 5000,
    },
    fetchImpl: async () => new Response("{}", { status: 404 }),
    log: { log() {}, warn() {}, error() {} },
  });
  await new Promise((resolve) => app.server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => app.server.close(resolve)));
  const call = async (method, pathname, body) => {
    const res = await fetch(`http://127.0.0.1:${app.server.address().port}${pathname}`, {
      method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, data: await res.json() };
  };
  const site = { id: "parity-site", gateway: "newapi", baseUrl: "https://parity.example.invalid", info: {} };
  const account = {
    id: "parity-existing", siteId: site.id, authMode: "token", userId: "7", username: "",
    identity: { userId: "7", username: "old-name", email: "" },
    secrets: {}, schedule: { enabled: true, time: "08:05", jitter: 10 }, retry: 2,
    nextRunAt: "2026-12-09T00:20:00.000Z", history: [],
  };
  app.store.setSecrets(account, { accessToken: "original-access" });
  app.store.sites.push(site);
  app.store.accounts.push(account);
  await app.store.save();
  const record = (patch = {}) => ({
    provider: "newapi", site: site.baseUrl, id: "7", username: "dana", password: "new-password", name: "replacement", ...patch,
  });
  const importAccounts = (accounts, policy = "replace") => call("POST", "/api/import", {
    file: JSON.stringify({ format: "gateway-checkin-accounts", version: 2, accounts }), policy,
  });
  const disk = () => fs.readFileSync(app.store.file, "utf8");
  return { app, call, site, account, record, importAccounts, disk };
}

test("replace import waits for live rotation and preserves live identity and schedule references", { timeout: 5000 }, async (t) => {
  const { app, account, record, importAccounts, disk } = await fixture(t);
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  t.after(() => release.resolve());
  const operation = app.engine.exclusive(account.id, async () => {
    entered.resolve();
    await release.promise;
    app.store.setSecrets(account, { accessToken: "rotated-access" });
    await app.store.save();
  });
  await entered.promise;
  const imported = importAccounts([record()]);
  release.resolve();
  await operation;
  const result = await imported;
  assert.equal(result.status, 200, JSON.stringify(result.data));
  assert.equal(result.data.updated, 1);
  assert.equal(app.store.account(account.id), account, "same ID keeps the actual surviving object");
  assert.equal(app.store.secrets(account).password, "new-password");
  assert.equal(app.store.secrets(account).accessToken, "", "replacement intentionally replaces credential capability");
  assert.deepEqual(account.schedule, { enabled: true, time: "08:05", jitter: 10 });
  assert.equal(account.retry, 2);
  assert.equal(account.nextRunAt, "2026-12-09T00:20:00.000Z");
  assert.equal(JSON.parse(disk()).accounts[0].secrets.password, account.secrets.password);
});

test("skip and unrelated additions preserve existing retries, schedule and object identity", async (t) => {
  const { app, account, record, importAccounts } = await fixture(t);
  const before = JSON.stringify(account);
  const skip = await importAccounts([record()], "skip");
  assert.equal(skip.status, 200);
  assert.equal(skip.data.skipped, 1);
  assert.equal(JSON.stringify(account), before);
  const added = await importAccounts([record({ id: "8", username: "other" })], "skip");
  assert.equal(added.status, 200, JSON.stringify(added.data));
  assert.equal(app.store.account(account.id), account);
  assert.equal(JSON.stringify(account), before);
});

test("same username with conflicting known IDs remains distinct across auth modes", async (t) => {
  const { app, account, record, importAccounts } = await fixture(t);
  account.username = "dana";
  const result = await importAccounts([record({ id: "8" })], "skip");
  assert.equal(result.status, 200, JSON.stringify(result.data));
  assert.equal(result.data.added, 1);
  assert.equal(app.store.accounts.length, 2);
});

test("an unverified legacy local ID falls back to username on its own round-trip", async (t) => {
  const { app, account, record, importAccounts } = await fixture(t);
  account.identity = null;
  account.userId = "old-local-id";
  account.username = "dana";
  const result = await importAccounts([record({ id: "legacy-export-local-id" })], "replace");
  assert.equal(result.status, 200, JSON.stringify(result.data));
  assert.equal(result.data.updated, 1);
  assert.equal(result.data.added, 0);
  assert.equal(app.store.account(account.id), account);
});

test("ambiguous imported username identities reject before any publication", async (t) => {
  const { app, record, importAccounts, disk } = await fixture(t);
  const before = JSON.stringify(app.store.state);
  const beforeDisk = disk();
  for (const accounts of [
    [record({ id: "unknown-local-id" }), record({ id: "8" })],
    [record({ id: "8" }), record({ id: "unknown-local-id" })],
  ]) {
    const result = await importAccounts(accounts);
    assert.equal(result.status, 400);
    assert.equal(JSON.stringify(app.store.state), before);
    assert.equal(disk(), beforeDisk);
  }
});

test("candidate rejection leaves live arrays, objects, pending state and disk unchanged", async (t) => {
  const { app, account, record, importAccounts, disk } = await fixture(t);
  const accounts = app.store.accounts;
  const sites = app.store.sites;
  const before = JSON.stringify(app.store.state);
  const beforeDisk = disk();
  const pending = { token: "pending-test", expiresAt: Date.now() + 60000 };
  app.engine.pending.set(account.id, pending);
  app.store.commitAccounts = async () => { throw new Error("synthetic candidate write rejection"); };
  const result = await importAccounts([record()]);
  assert.equal(result.status, 500);
  assert.equal(app.store.accounts, accounts);
  assert.equal(app.store.sites, sites);
  assert.equal(app.store.account(account.id), account);
  assert.equal(app.engine.pending.get(account.id), pending);
  assert.equal(JSON.stringify(app.store.state), before);
  assert.equal(disk(), beforeDisk);
});

for (const method of ["PUT", "DELETE"]) {
  test(`${method} candidate rejection does not mutate the live account`, async (t) => {
    const { app, account, call, disk } = await fixture(t);
    const before = JSON.stringify(app.store.state);
    const beforeDisk = disk();
    app.store.commitAccounts = async () => { throw new Error("synthetic candidate write rejection"); };
    const result = await call(method, `/api/accounts/${account.id}`, method === "PUT" ? { label: "must-not-publish", verify: false } : undefined);
    assert.equal(result.status, 500);
    assert.equal(app.store.account(account.id), account);
    assert.equal(JSON.stringify(app.store.state), before);
    assert.equal(disk(), beforeDisk);
  });
}

test("an import waiting on an account cannot lose a concurrent account creation", { timeout: 5000 }, async (t) => {
  const { app, account, site, call, record, importAccounts } = await fixture(t);
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const requestedLock = Promise.withResolvers();
  t.after(() => release.resolve());
  const original = app.engine.exclusive.bind(app.engine);
  const busy = original(account.id, async () => { entered.resolve(); await release.promise; });
  await entered.promise;
  app.engine.exclusive = (id, work) => {
    if (id === account.id) requestedLock.resolve();
    return original(id, work);
  };
  const imported = importAccounts([record()]);
  await requestedLock.promise;
  const created = call("POST", "/api/accounts", {
    siteId: site.id, authMode: "token", userId: "9", accessToken: "new-account-token", verify: false,
  });
  release.resolve();
  await busy;
  const [importedResult, createdResult] = await Promise.all([imported, created]);
  assert.equal(importedResult.status, 200);
  assert.equal(createdResult.status, 200);
  assert.equal(app.store.accounts.length, 2);
  assert.equal(app.store.accounts.some((item) => item.userId === "9"), true);
});

test("a queued delete removes the surviving imported object without resurrection", { timeout: 5000 }, async (t) => {
  const { app, account, call, record, importAccounts } = await fixture(t);
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const requestedLock = Promise.withResolvers();
  t.after(() => release.resolve());
  const original = app.engine.exclusive.bind(app.engine);
  const busy = original(account.id, async () => { entered.resolve(); await release.promise; });
  await entered.promise;
  app.engine.exclusive = (id, work) => {
    if (id === account.id) requestedLock.resolve();
    return original(id, work);
  };
  const imported = importAccounts([record()]);
  await requestedLock.promise;
  const deleted = call("DELETE", `/api/accounts/${account.id}`);
  release.resolve();
  await busy;
  const [importedResult, deletedResult] = await Promise.all([imported, deleted]);
  assert.equal(importedResult.status, 200);
  assert.equal(deletedResult.status, 200);
  assert.equal(app.store.account(account.id), null);
});
