import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SecretBox } from "../server/crypto.js";
import { Store } from "../server/store.js";

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "gc-store-candidate-"));
  const store = new Store(root, SecretBox.load(root), { timezone: "UTC" });
  const site = { id: "site-1", gateway: "sub2api", baseUrl: "https://site.invalid", info: {} };
  const first = { id: "acct-1", siteId: site.id, label: "first", mark: { day: "2026-12-08" }, secrets: {}, history: [] };
  const second = { id: "acct-2", siteId: site.id, label: "second", retry: 2, nextRunAt: "2026-12-09T00:05:00.000Z", secrets: {}, history: [] };
  store.state.sites.push(site);
  store.state.accounts.push(first, second);
  store.state.activity.push({ id: "activity-1", accountId: first.id, siteId: site.id, kind: "status", ok: true, message: "unchanged" });
  store.state.notifications = { daily: { "2026-12-08": { [first.id]: { result: "success" } } }, latest: "notification-live" };
  return { root, store, site, first, second };
}

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

test("commitAccounts publishes only after atomic write and preserves live references", async () => {
  const { store, site, first } = fixture();
  await store.save();
  const beforeDisk = fs.readFileSync(store.file, "utf8");
  const notifications = store.state.notifications;
  const live = store.account(first.id);
  const candidate = structuredClone(live);
  candidate.label = "replacement";
  delete candidate.mark;
  const blocked = `${store.file}.${process.pid}.tmp`;
  fs.mkdirSync(blocked);
  await assert.rejects(store.commitAccounts({ sites: [site], accounts: [candidate] }), { code: "STORE_WRITE_FAILED" });
  assert.equal(store.account(first.id), live);
  assert.equal(live.label, "first");
  assert.deepEqual(live.mark, { day: "2026-12-08" });
  assert.equal(store.state.notifications, notifications);
  assert.equal(store.state.notifications.latest, "notification-live");
  assert.deepEqual(store.state.notifications.daily["2026-12-08"][first.id], { result: "success" });
  assert.equal(fs.readFileSync(store.file, "utf8"), beforeDisk);
  fs.rmSync(blocked, { recursive: true });

  await store.save();
  const recovered = new Store(store.dataDir, store.box);
  assert.equal(recovered.account(first.id).label, "first");
  assert.deepEqual(recovered.account(first.id).mark, { day: "2026-12-08" });
  assert.deepEqual(recovered.state.notifications, store.state.notifications);

  await store.commitAccounts({ sites: [site], accounts: [candidate] });
  assert.equal(store.account(first.id), live);
  assert.equal(live.label, "replacement");
  assert.equal(Object.hasOwn(live, "mark"), false, "removed candidate fields must be removed from the live object");
  const restored = new Store(store.dataDir, store.box);
  assert.equal(restored.account(first.id).label, "replacement");
  assert.equal(Object.hasOwn(restored.account(first.id), "mark"), false);
});

test("commitAccounts snapshots detached candidates and keeps queued live state current", async () => {
  const { store, site, first, second } = fixture();
  await store.save();
  const gate = deferred();
  store.writing = gate.promise;
  const liveFirst = store.account(first.id);
  const liveSecond = store.account(second.id);
  const replacement = structuredClone(liveSecond);
  replacement.label = "queued replacement";
  delete replacement.retry;
  const commit = store.commitAccounts({ sites: [site], accounts: [liveFirst, replacement] });
  replacement.label = "caller mutation after enqueue";
  liveFirst.label = "latest live edit";
  store.settings.timezone = "Asia/Tokyo";
  const laterSave = store.save();
  gate.resolve();
  await commit;
  await laterSave;

  assert.equal(store.account(first.id), liveFirst);
  assert.equal(liveFirst.label, "latest live edit");
  assert.equal(store.account(second.id), liveSecond);
  assert.equal(liveSecond.label, "queued replacement");
  assert.equal(Object.hasOwn(liveSecond, "retry"), false);
  assert.equal(liveSecond.nextRunAt, second.nextRunAt);
  assert.equal(store.settings.timezone, "Asia/Tokyo");
  assert.equal(store.state.activity[0].id, "activity-1");
  const persisted = JSON.parse(fs.readFileSync(store.file, "utf8"));
  assert.equal(persisted.accounts.find((item) => item.id === first.id).label, "latest live edit");
  assert.equal(persisted.accounts.find((item) => item.id === second.id).label, "queued replacement");
  assert.equal(persisted.settings.timezone, "Asia/Tokyo");
});
