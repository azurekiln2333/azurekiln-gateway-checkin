import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createApp } from "../server/index.js";
import { nextRunAt } from "../server/scheduler.js";
import { Store } from "../server/store.js";

const NOW = Date.parse("2026-12-08T00:00:00.000Z");
const NEXT_TIMEZONE = "Asia/Tokyo";

async function fixture(t, fetchImpl = async () => new Response("{}", { status: 404 })) {
  t.mock.method(Date, "now", () => NOW);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "gc-parity-timezone-"));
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
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(5000),
    });
    return { status: response.status, data: await response.json() };
  };
  const site = { id: "timezone-site", gateway: "newapi", baseUrl: "https://timezone.example.invalid", info: {} };
  const accounts = ["08:05", "21:30"].map((time, index) => ({
    id: `timezone-account-${index}`, siteId: site.id, enabled: true, authMode: "token",
    username: `timezone-user-${index}`, userId: String(index + 7), label: "original", secrets: {}, history: [],
    schedule: { enabled: true, time, jitter: 0 }, retry: 2,
    nextRunAt: new Date(nextRunAt(time, "UTC", NOW, 0) + 5 * 60000).toISOString(),
  }));
  for (const account of accounts) app.store.setSecrets(account, { accessToken: `timezone-access-${account.userId}` });
  app.store.sites.push(site);
  app.store.accounts.push(...accounts);
  await app.store.save();
  return { app, call, site, accounts };
}

function plan(account) {
  return structuredClone(Object.fromEntries(["schedule", "nextRunAt", "retry", "scheduleRunDate"]
    .filter((key) => Object.hasOwn(account, key)).map((key) => [key, account[key]])));
}

for (const mutation of ["PUT", "replace import"]) {
  test(`timezone serialization: a FIFO-blocked ${mutation} cannot publish an obsolete detached plan`, { timeout: 15000 }, async (t) => {
    const { app, call, site, accounts: [account, unrelated] } = await fixture(t);
    const beforeDisk = fs.readFileSync(app.store.file, "utf8");
    const gate = Promise.withResolvers();
    const candidateQueued = Promise.withResolvers();
    const settingsReached = Promise.withResolvers();
    const commitAccounts = app.store.commitAccounts.bind(app.store);
    const exclusive = app.engine.exclusive.bind(app.engine);
    const rescheduleAll = app.scheduler.rescheduleAll.bind(app.scheduler);
    let rescheduledPlans;
    let candidatePublished = false;
    let rescheduledBeforePublication;
    t.mock.method(app.store, "commitAccounts", (candidate) => {
      // Observe the real API after it has frozen the detached input in its FIFO.
      const write = commitAccounts(candidate);
      candidateQueued.resolve(candidate.accounts.find((item) => item.id === account.id));
      return write.then((result) => { candidatePublished = true; return result; });
    });
    t.mock.method(app.scheduler, "rescheduleAll", (options) => {
      const result = rescheduleAll(options);
      rescheduledBeforePublication = !candidatePublished;
      rescheduledPlans = app.store.accounts.map((item) => ({ id: item.id, plan: plan(item) }));
      settingsReached.resolve();
      return result;
    });
    // Use the real Store FIFO: an ordinary save and the route candidate queue
    // behind the barrier. Neither the writer nor publication is replaced.
    app.store.writing = app.store.writing.then(() => gate.promise);
    const blockedSave = app.store.save();
    const pending = [blockedSave];
    try {
      const changed = mutation === "PUT"
        ? call("PUT", `/api/accounts/${account.id}`, { label: "metadata edit", verify: false })
        : call("POST", "/api/import", {
          policy: "replace",
          file: JSON.stringify({
            format: "gateway-checkin-accounts", version: 2,
            accounts: [{
              provider: "newapi", site: site.baseUrl, id: account.userId, username: "replacement-user",
              password: "replacement-password", name: "replacement import",
            }],
          }),
        });
      pending.push(changed);
      const detached = await candidateQueued.promise;
      assert.notEqual(detached, account, "the route must submit a detached account, not mutate live state");
      assert.equal(app.store.settings.timezone, "UTC");
      assert.equal(app.store.account(account.id), account);
      assert.equal(account.label, "original");
      assert.equal(fs.readFileSync(app.store.file, "utf8"), beforeDisk, "the FIFO is still blocked");
      // Both versions reach this observation without a timing sleep: the fixed
      // route requests structure; the old route instead mutates/reschedules.
      t.mock.method(app.engine, "exclusive", (id, work) => {
        const result = exclusive(id, work);
        if (typeof id === "symbol") settingsReached.resolve();
        return result;
      });
      const settings = call("PUT", "/api/settings", { timezone: NEXT_TIMEZONE });
      pending.push(settings);
      await settingsReached.promise;
      const timezoneWhileBlocked = app.store.settings.timezone;
      gate.resolve();
      const [changedResult, settingsResult] = await Promise.all([changed, settings]);
      await app.store.writing;
      assert.equal(changedResult.status, 200, JSON.stringify(changedResult.data));
      assert.equal(settingsResult.status, 200, JSON.stringify(settingsResult.data));
      assert.deepEqual(settingsResult.data, { settings: { timezone: NEXT_TIMEZONE } });
      assert.equal(app.store.account(account.id), account, "candidate publication retains the actual same-ID account");
      assert.equal(app.store.account(unrelated.id), unrelated);
      const reloaded = new Store(app.config.dataDir, app.store.box);
      assert.equal(reloaded.settings.timezone, NEXT_TIMEZONE);
      for (const live of [account, unrelated]) {
        const expectedAt = new Date(nextRunAt(live.schedule.time, NEXT_TIMEZONE, NOW, 0)).toISOString();
        assert.equal(live.nextRunAt, expectedAt, "final live plans must use the final timezone, not the queued draft");
        assert.equal(live.retry, 0);
        assert.deepEqual(plan(live), rescheduledPlans.find((item) => item.id === live.id).plan,
          "no candidate may overwrite any timezone-rescheduled plan field");
        assert.deepEqual(plan(reloaded.account(live.id)), plan(live), "the same complete plan survives reload");
      }
      assert.equal(timezoneWhileBlocked, "UTC", "timezone mutation must wait for the structural candidate");
      assert.equal(rescheduledBeforePublication, false, "reschedule runs after candidate publication, not before it");
    } finally {
      gate.resolve();
      await Promise.allSettled(pending);
      await app.store.writing;
    }
  });
}

test("timezone serialization: the real settings route reschedules an upstream-running account without waiting for its operation lock", { timeout: 15000 }, async (t) => {
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  let checkedIn = false;
  let firstStatus = true;
  const { app, call, accounts: [account] } = await fixture(t, async (input, init = {}) => {
    const pathname = new URL(input).pathname;
    let data;
    if (pathname === "/api/user/checkin" && (init.method || "GET") === "GET") {
      if (firstStatus) {
        firstStatus = false;
        entered.resolve();
        await release.promise;
      }
      data = { enabled: true, min_quota: 0, max_quota: 0, stats: { checked_in_today: checkedIn, records: [] } };
    } else if (pathname === "/api/user/checkin" && init.method === "POST") {
      checkedIn = true;
      data = { quota_awarded: 0, checkin_date: "2026-12-08" };
    } else if (pathname === "/api/user/self") {
      data = { id: 7, username: "timezone-user-0", quota: 0 };
    } else {
      return new Response("{}", { status: 404 });
    }
    return new Response(JSON.stringify({ success: true, data }), { headers: { "Content-Type": "application/json" } });
  });
  account.nextRunAt = new Date(NOW - 1000).toISOString();
  app.scheduler.lastSweep = NOW;
  const running = app.scheduler.tick();
  try {
    await entered.promise;
    assert.equal(app.scheduler.running.has(account.id), true);
    assert.equal(app.engine.isBusy(account.id), true);
    const result = await call("PUT", "/api/settings", { timezone: NEXT_TIMEZONE });
    assert.equal(result.status, 200, JSON.stringify(result.data));
    assert.equal(app.scheduler.running.has(account.id), true, "the scheduled occurrence is still inside upstream I/O");
    assert.equal(app.engine.isBusy(account.id), true, "timezone must not acquire all account-operation locks");
    assert.equal(account.nextRunAt, new Date(nextRunAt(account.schedule.time, NEXT_TIMEZONE, NOW, 0)).toISOString());
    assert.equal(account.retry, 0);
    const reloaded = new Store(app.config.dataDir, app.store.box);
    assert.equal(reloaded.settings.timezone, NEXT_TIMEZONE);
    assert.deepEqual(plan(reloaded.account(account.id)), plan(account));
  } finally {
    release.resolve();
    await running;
    await app.store.writing;
  }
  assert.equal(app.scheduler.running.has(account.id), false);
  assert.equal(app.engine.isBusy(account.id), false);
});
