import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SecretBox } from "../server/crypto.js";
import { SecretScope } from "../server/http.js";
import { Store } from "../server/store.js";
import { NotificationService } from "../server/notifications.js";

const DATE = "2026-12-08";
const NOW = Date.parse("2026-12-08T16:10:00Z"); // Following local day, before its summary time.
const URL = "https://notifications.example.test/receive";
const quiet = { warn() {}, error() {} };

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

async function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "gc-notification-store-"));
  const store = new Store(root, SecretBox.load(root));
  const deliveries = [];
  const notifications = new NotificationService({ store, config: { requestTimeoutMs: 5000 }, now: () => NOW, log: quiet,
    fetchImpl: async (url, init) => {
      deliveries.push({ url, body: JSON.parse(init.body) });
      return new Response(JSON.stringify({ ok: true }), { headers: { "Content-Type": "application/json" } });
    } });
  await notifications.update({ channels: { webhook: { enabled: true, url: URL } },
    events: { failure: false, attention: false, dailySummary: true, summaryTime: "23:59" } });
  const site = { id: "site_live", gateway: "sub2api", name: "original site", baseUrl: "https://gateway.example.test", info: {} };
  const accounts = ["acct_first", "acct_replaced", "acct_third"].map((id) => ({ id, siteId: site.id, label: id,
    authMode: "token", enabled: true, secrets: {}, history: [], obsolete: "remove on replacement",
    schedule: { enabled: true, time: "08:00", jitter: 0 }, scheduleRunDate: "2026-12-09",
    nextRunAt: "2026-12-09T00:00:00.000Z", retry: 0 }));
  store.sites.push(site);
  store.accounts.push(...accounts);
  for (const entry of accounts) store.setSecrets(entry, { accessToken: `access-${entry.id}` });
  store.state.activity.push({ id: "activity_original", accountId: accounts[0].id, message: "original activity" });
  await store.save();
  return { root, store, notifications, site, accounts, deliveries };
}

function reload(h) {
  const store = new Store(h.root, h.store.box);
  const deliveries = [];
  const notifications = new NotificationService({ store, config: { requestTimeoutMs: 5000 }, now: () => NOW, log: quiet,
    fetchImpl: async (url, init) => {
      deliveries.push({ url, body: JSON.parse(init.body) });
      return new Response(JSON.stringify({ ok: true }), { headers: { "Content-Type": "application/json" } });
    } });
  return { store, notifications, deliveries };
}

for (const accountFirst of [false, true]) {
  test(`one FIFO retains notification candidates with ${accountFirst ? "earlier" : "later"} account publication`, async (t) => {
    const h = await fixture();
    const [a, b, c] = h.accounts;
    const state = h.store.state;
    const settings = h.store.settings;
    const live = h.notifications.state;
    const dailyMap = live.daily;
    const receipts = live.sent;
    const dedup = live.dedup;
    const oldReason = "old-one-use-secret";
    const scope = new SecretScope();
    scope.remember(oldReason);
    const releaseScope = h.store.protect(b, scope);
    const siteDraft = { ...h.site, name: "committed site" };
    const replacement = structuredClone(b);
    replacement.label = "committed account";
    replacement.history = [{ message: `replaced context ${oldReason}; useful diagnostic` }];
    delete replacement.obsolete;
    h.store.setSecrets(replacement, { accessToken: "candidate-access", refreshToken: "candidate-refresh" });
    const created = { ...structuredClone(c), id: "acct_created", label: "created account" };
    const config = structuredClone({ channels: live.channels, events: live.events });
    config.events.summaryTime = "22:30";
    const first = { date: DATE, accountId: a.id, record: { result: "success", reason: "", label: "captured first", at: NOW } };
    const third = { date: DATE, accountId: c.id, record: { result: "failed", reason: "captured failure", label: "captured third", at: NOW } };
    const receipt = { kind: "sent", key: `webhook:${DATE}`, at: NOW };
    const gate = deferred();
    h.store.writing = h.store.writing.then(() => gate.promise);
    const descriptions = ["ordinary", ...(accountFirst ? ["accounts"] : []), "daily-first", "config",
      ...(accountFirst ? [] : ["accounts"]), "receipt", "daily-third", "ordinary"];
    const rename = fs.renameSync;
    const snapshots = [];
    const renameSpy = t.mock.method(fs, "renameSync", (...args) => {
      if (args[1] === h.store.file) {
        const kind = descriptions[snapshots.length];
        snapshots.push(JSON.parse(fs.readFileSync(args[0], "utf8")));
        const assertUnpublished = () => {
          assert.equal(h.store.state, state);
          assert.equal(h.notifications.state, live);
          if (kind === "accounts") {
            assert.equal(b.label, "acct_replaced");
            assert.equal(h.site.name, "original site");
            assert.equal(h.store.account(created.id), null);
          } else if (kind === "daily-first") assert.equal(live.daily[DATE], undefined);
          else if (kind === "daily-third") assert.equal(live.daily[DATE][c.id], undefined);
          else if (kind === "config") assert.equal(live.events.summaryTime, "23:59");
          else if (kind === "receipt") assert.equal(live.sent[`webhook:${DATE}`], undefined);
        };
        assertUnpublished();
        const result = rename(...args);
        assertUnpublished(); // Publication belongs after the successful writer returns.
        return result;
      }
      return rename(...args);
    });
    const writes = descriptions.map((kind) => {
      if (kind === "accounts") return h.store.commitAccounts({ sites: [siteDraft], accounts: [a, replacement, c, created] });
      if (kind === "daily-first") return h.store.save({ notificationDaily: first });
      if (kind === "daily-third") return h.store.save({ notificationDaily: third });
      if (kind === "config") return h.store.save({ notificationConfig: config });
      if (kind === "receipt") return h.store.save({ notificationReceipt: receipt });
      return h.store.save();
    });
    // Detached submission input stays frozen; live references are materialized later.
    siteDraft.name = "caller changed site";
    replacement.label = "caller changed account";
    replacement.history[0].message = "caller changed history";
    created.label = "caller changed new account";
    config.events.summaryTime = "21:00";
    first.record.label = "caller changed daily";
    third.record.reason = "caller changed reason";
    receipt.key = "caller-changed-key";
    receipt.at = 0;
    a.label = "latest live first";
    a.lastRun = { result: "success", message: "latest executed result" };
    h.store.setSecrets(a, { accessToken: "live-rotated-access" });
    h.store.settings.timezone = "Asia/Tokyo";
    h.store.state.activity.push({ id: "activity_late", accountId: a.id, message: "latest live activity" });
    live.dedup.retained = NOW;
    assert.equal(b.label, "acct_replaced");
    assert.deepEqual(live.daily, {});
    try {
      gate.resolve();
      await Promise.all(writes);
    } finally {
      gate.resolve();
      renameSpy.mock.restore();
      releaseScope();
    }
    assert.equal(snapshots.length, descriptions.length);
    const disk = JSON.parse(fs.readFileSync(h.store.file, "utf8"));
    for (const snapshot of snapshots) {
      assert.equal(snapshot.settings.timezone, "Asia/Tokyo");
      assert.equal(snapshot.accounts.find((item) => item.id === a.id).label, "latest live first");
      assert.equal(snapshot.activity.at(-1).id, "activity_late");
      assert.equal(JSON.stringify(snapshot).includes(oldReason), false, "source scopes protect detached account snapshots too");
    }
    assert.equal(h.store.state, state);
    assert.equal(h.store.settings, settings);
    assert.equal(h.store.site(h.site.id), h.site);
    assert.equal(h.site.name, "committed site");
    assert.equal(h.store.account(a.id), a);
    assert.equal(h.store.account(b.id), b);
    assert.equal(h.store.account(c.id), c);
    assert.equal(b.label, "committed account");
    assert.equal(Object.hasOwn(b, "obsolete"), false);
    assert.equal(h.store.account(created.id).label, "created account");
    assert.equal(h.store.secrets(a).accessToken, "live-rotated-access");
    assert.equal(h.store.secrets(b).refreshToken, "candidate-refresh");
    assert.equal(h.notifications.state, live);
    assert.equal(h.store.state.notifications, live);
    assert.equal(live.daily, dailyMap);
    assert.equal(live.sent, receipts);
    assert.equal(live.dedup, dedup);
    assert.deepEqual(live, disk.notifications);
    assert.equal(live.events.summaryTime, "22:30");
    assert.equal(live.daily[DATE][a.id].label, "captured first");
    assert.equal(live.daily[DATE][c.id].reason, "captured failure");
    assert.equal(live.sent[`webhook:${DATE}`], NOW);
    assert.equal(live.sent["caller-changed-key"], undefined);
    assert.equal(live.dedup.retained, NOW);
    const restored = reload(h);
    assert.deepEqual(restored.store.state.notifications, live);
    assert.equal(restored.store.account(b.id).label, "committed account");
  });
}

for (const rejected of ["accounts", "config", "receipt", "daily-empty", "daily-prior"]) {
  test(`failed ${rejected} candidate cannot revive through the other Store API`, async (t) => {
    const h = await fixture();
    const [a, b, c] = h.accounts;
    if (["daily-prior", "config", "receipt"].includes(rejected)) await h.store.save({ notificationDaily: {
      date: DATE, accountId: a.id, record: { result: "already", reason: "", label: "previous attempt", at: NOW - 1 },
    } });
    const state = h.store.state;
    const live = h.notifications.state;
    const previous = structuredClone(live);
    const before = fs.readFileSync(h.store.file, "utf8");
    const siteDraft = { ...h.site, name: "rejected site" };
    const replacement = { ...structuredClone(b), label: "rejected account" };
    h.store.setSecrets(replacement, { accessToken: "rejected-access" });
    const config = structuredClone({ channels: live.channels, events: live.events });
    config.events.summaryTime = "01:00";
    config.channels.webhook.enabled = false;
    config.channels.webhook.url = h.store.box.seal("https://rejected.example.test/receive");
    const daily = { date: DATE, accountId: a.id, record: { result: "success", reason: "", label: "rejected daily", at: NOW } };
    const receipt = { kind: "sent", key: `webhook:${DATE}`, at: NOW };
    const rename = fs.renameSync;
    let failed = false;
    let pending;
    const renameSpy = t.mock.method(fs, "renameSync", (...args) => {
      if (args[1] === h.store.file && !failed) {
        failed = true;
        pending = JSON.parse(fs.readFileSync(args[0], "utf8"));
        assert.deepEqual(live, previous, "the candidate is not published even during the failed rename");
        assert.equal(b.label, "acct_replaced");
        throw Object.assign(new Error("synthetic rename rejection"), { code: "EIO" });
      }
      return rename(...args);
    });
    try {
      const write = rejected === "accounts" ? h.store.commitAccounts({ sites: [siteDraft], accounts: [a, replacement, c] })
        : h.store.save(rejected === "config" ? { notificationConfig: config }
          : rejected === "receipt" ? { notificationReceipt: receipt } : { notificationDaily: daily });
      await assert.rejects(write, { code: "STORE_WRITE_FAILED" });
    } finally { renameSpy.mock.restore(); }
    assert.equal(failed, true);
    assert.ok(pending, "a real complete candidate reached atomic replacement");
    if (rejected === "accounts") {
      assert.equal(pending.accounts.find((item) => item.id === b.id).label, "rejected account");
      assert.equal(pending.sites[0].name, "rejected site");
    } else if (rejected === "config") assert.equal(pending.notifications.events.summaryTime, "01:00");
    else if (rejected === "receipt") assert.equal(pending.notifications.sent[receipt.key], NOW);
    else assert.equal(pending.notifications.daily[DATE][a.id].label, "rejected daily");
    assert.equal(fs.readFileSync(h.store.file, "utf8"), before);
    assert.deepEqual(live, previous);
    assert.equal(h.notifications.state, live);
    assert.equal(h.store.state, state);
    assert.equal(h.deliveries.length, 0);
    // Executed live work remains authoritative; no notification repair rolls it back.
    a.lastRun = { result: "success", message: "executed before the rejected capture" };
    h.store.setSecrets(a, { accessToken: "rotated-live-access" });
    h.store.record(a, "checkin", true, "executed live result");
    if (rejected === "accounts") {
      await h.notifications.update({ events: { attention: true } });
      await h.store.save({ notificationDaily: {
        date: DATE, accountId: c.id, record: { result: "failed", reason: "accepted reason", label: "third", at: NOW },
      } });
      await h.store.save({ notificationReceipt: { kind: "dedup", key: "accepted-receipt", at: NOW } });
    } else {
      const accepted = { ...structuredClone(b), label: "accepted account" };
      await h.store.commitAccounts({ sites: [{ ...h.site, name: "accepted site" }], accounts: [a, accepted, c] });
    }
    await h.store.save();
    assert.equal(h.store.account(a.id), a);
    assert.equal(h.store.account(b.id), b);
    assert.equal(h.store.site(h.site.id), h.site);
    assert.equal(h.store.state.notifications, live);
    assert.equal(h.notifications.state, live);
    const restored = reload(h);
    assert.equal(restored.store.account(a.id).lastRun.result, "success");
    assert.equal(restored.store.secrets(restored.store.account(a.id)).accessToken, "rotated-live-access");
    assert.equal(restored.store.account(a.id).history[0].kind, "checkin");
    assert.equal(restored.notifications.decryptConfig().webhook.url, URL);
    assert.equal(restored.notifications.view().channels.webhook.enabled, true);
    assert.equal(restored.notifications.view().events.summaryTime, "23:59");
    assert.equal(restored.store.account(b.id).label, rejected === "accounts" ? "acct_replaced" : "accepted account");
    assert.notEqual(restored.store.secrets(restored.store.account(b.id)).accessToken, "rejected-access");
    if (rejected !== "accounts") assert.deepEqual(restored.notifications.state, previous, "no rejected notification fields revived in an account commit");
    else {
      assert.equal(restored.notifications.state.daily[DATE][c.id].reason, "accepted reason");
      assert.equal(restored.notifications.state.dedup["accepted-receipt"], NOW);
    }
    await restored.notifications.tick();
    assert.equal(restored.deliveries.length, rejected === "daily-empty" ? 0 : 1);
    if (["daily-prior", "config", "receipt"].includes(rejected)) assert.deepEqual(restored.deliveries[0].body.summary, {
      date: DATE, success: 0, already: 1, failed: 0, failures: [],
    });
    if (rejected === "accounts") assert.equal(restored.deliveries[0].body.summary.failures[0].reason, "accepted reason");
    const again = reload(h);
    await again.notifications.tick();
    assert.equal(again.deliveries.length, 0, "neither a failed candidate nor an already sent summary revives after restart");
    if (rejected.startsWith("daily")) assert.deepEqual(again.notifications.state.daily, previous.daily);
  });
}
