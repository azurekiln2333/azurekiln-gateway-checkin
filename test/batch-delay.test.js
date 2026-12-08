import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Engine } from "../server/engine.js";
import { createApp } from "../server/index.js";

const account = (id, enabled = true) => ({
  id,
  siteId: "batch-site",
  enabled,
  label: id,
});

function createEngine(accounts, { sleep, checkin, errors = [] } = {}) {
  const store = {
    accounts,
    site: () => ({ id: "batch-site", name: "Test site", gateway: "sub2api" }),
  };
  const engine = new Engine({
    store,
    config: {},
    sleep,
    log: { error: (message) => errors.push(message) },
  });
  if (checkin) engine.checkin = checkin;
  return engine;
}

async function flushUntil(predicate) {
  for (let turn = 0; turn < 100 && !predicate(); turn += 1) await new Promise(setImmediate);
  assert.ok(predicate(), "batch should reach the expected state");
}

test("batch waits three seconds between enabled accounts, including after a failed attempt", async () => {
  const accounts = [account("first"), account("disabled", false), account("second"), account("third")];
  const attempts = [];
  const delays = [];
  const releases = [];
  const errors = [];
  const engine = createEngine(accounts, {
    errors,
    sleep: (ms) => {
      delays.push(ms);
      return new Promise((resolve) => releases.push(resolve));
    },
    checkin: async (id, source, { beforeAttempt }) => {
      await beforeAttempt();
      attempts.push(id);
      if (id === "first") throw new Error("synthetic check-in failure");
      return { id, lastRun: { result: "success", message: "checked in", rewardText: null } };
    },
  });

  const batch = engine.checkinAll();
  await flushUntil(() => attempts.length === 1);
  assert.deepEqual(attempts, ["first"], "the first attempt starts without a delay");
  assert.equal(batch.running, true);
  assert.equal(engine.checkinAll(), batch, "a concurrent click reuses the active batch");
  await flushUntil(() => delays.length === 1);
  assert.equal(delays[0], 3000);
  assert.deepEqual(attempts, ["first"], "the next account waits for the inter-account pause");
  assert.equal(batch.done, 1);
  assert.equal(batch.results[0].result, "failed");
  assert.equal(batch.results.length, 1);
  assert.equal(batch.running, true);
  assert.match(errors[0], /first: synthetic check-in failure/);

  releases.shift()();
  await flushUntil(() => delays.length === 2);
  assert.deepEqual(attempts, ["first", "second"]);
  assert.equal(batch.done, 2);
  assert.equal(batch.results[1].accountId, "second");
  assert.equal(batch.running, true);

  releases.shift()();
  await flushUntil(() => batch.running === false);
  assert.deepEqual(attempts, ["first", "second", "third"]);
  assert.deepEqual(delays, [3000, 3000], "there is no delay after the final account");
  assert.equal(batch.total, 3, "disabled accounts are not batch targets");
  assert.equal(batch.done, 3);
  assert.equal(batch.results.length, 3);
  assert.deepEqual(batch.results.map((result) => result.accountId), ["first", "second", "third"]);
  assert.ok(batch.finishedAt);
});

test("one-account and empty batches finish without an inter-account delay", async () => {
  for (const accounts of [[account("only")], []]) {
    const delays = [];
    const attempts = [];
    const engine = createEngine(accounts, {
      sleep: async (ms) => { delays.push(ms); },
      checkin: async (id, source, { beforeAttempt }) => {
        await beforeAttempt();
        attempts.push(id);
        return { id, lastRun: { result: "already", message: "already checked in" } };
      },
    });

    const batch = engine.checkinAll();
    await flushUntil(() => batch.running === false);
    assert.deepEqual(delays, []);
    assert.deepEqual(attempts, accounts.map(({ id }) => id));
    assert.equal(batch.total, accounts.length);
    assert.equal(batch.done, accounts.length);
    assert.equal(batch.results.length, accounts.length);
    assert.ok(batch.finishedAt);
  }
});

const NOW = Date.parse("2026-12-08T12:00:00Z");
function realEngine(t, count = 1) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "gc-batch-skip-"));
  const requests = [];
  const checked = new Map();
  const app = createApp({
    config: { dataDir, webDir: path.join(dataDir, "web"), adminPassword: "", secretKey: "",
      timezone: "Asia/Shanghai", renewAheadMinutes: 30, requestTimeoutMs: 5000 },
    log: { log() {}, warn() {}, error() {} },
    fetchImpl: async (input, init = {}) => {
      const url = new URL(input);
      const id = new Headers(init.headers).get("new-api-user");
      const route = `${init.method || "GET"} ${url.pathname}`;
      requests.push({ id, route });
      let data;
      if (route === "GET /api/user/self") data = { id: Number(id), username: `user-${id}`, quota: 0 };
      else if (route === "GET /api/user/checkin") data = { enabled: true, stats: {
        checked_in_today: checked.get(id) === true,
        records: checked.get(id) ? [{ checkin_date: "2026-12-08", quota_awarded: 0 }] : [],
      } };
      else if (route === "POST /api/user/checkin") { checked.set(id, true); data = { quota_awarded: 0 }; }
      else throw new Error(`unexpected synthetic route ${route}`);
      return new Response(JSON.stringify({ success: true, data }), { headers: { "Content-Type": "application/json" } });
    },
  });
  const site = { id: "skip-site", gateway: "newapi", baseUrl: "https://skip.example.invalid", info: {} };
  app.store.sites.push(site);
  for (let index = 1; index <= count; index += 1) {
    const entry = { id: `skip-${index}`, siteId: site.id, label: `Account ${index}`, authMode: "token",
      userId: String(index), enabled: true, history: [], scheduleRunDate: "2026-12-08" };
    app.store.setSecrets(entry, { accessToken: `synthetic-skip-token-${index}` });
    app.store.accounts.push(entry);
    checked.set(String(index), true);
  }
  t.after(() => app.server.emit("close"));
  return { ...app, site, requests, checked };
}

test("batch and schedule skip confirmed accounts before context or HTTP while manual queries still run", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  const h = realEngine(t);
  const entry = h.store.accounts[0];
  await h.engine.status(entry.id);
  delete entry.checkinCache; // Existing saved accounts migrate without a status request.
  const status = structuredClone(entry.status);
  const statusAt = entry.statusAt;
  const timeline = structuredClone(entry.checkins || []);
  h.requests.length = 0;
  const context = h.engine.context.bind(h.engine);
  let contexts = 0;
  t.mock.method(h.engine, "context", (...args) => { contexts += 1; return context(...args); });
  const batch = h.engine.checkinAll();
  await flushUntil(() => !batch.running);
  assert.equal(batch.results[0].result, "already");
  assert.match(batch.results[0].message, /已跳过上游请求/);
  await h.engine.checkin(entry.id, "schedule");
  assert.deepEqual(h.requests, []);
  assert.equal(contexts, 0);
  assert.deepEqual(entry.status, status);
  assert.equal(entry.statusAt, statusAt, "skipping cannot extend the confirmation window");
  assert.deepEqual(entry.checkins || [], timeline, "a local skip never invents a timeline check-in");
  assert.equal(h.notifications.state.daily["2026-12-08"][entry.id].result, "already");
  const restarted = createApp({ config: h.config, log: { log() {}, warn() {}, error() {} },
    fetchImpl: async () => { throw new Error("a restored confirmation must not contact upstream"); } });
  t.after(() => restarted.server.emit("close"));
  await restarted.engine.checkin(entry.id, "schedule");
  assert.equal(restarted.store.account(entry.id).lastRun.result, "already");
  await h.engine.status(entry.id);
  assert.ok(h.requests.length > 0, "explicit status still contacts the upstream");
  assert.equal(contexts, 1);
});

test("only runnable accounts consume batch pauses, including leading, middle and trailing skips", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  const h = realEngine(t, 5);
  const delays = [];
  h.engine.sleep = async (ms) => { delays.push(ms); };
  for (const entry of h.store.accounts) await h.engine.status(entry.id);
  for (const index of [1, 3]) {
    const entry = h.store.accounts[index];
    h.checked.set(entry.userId, false);
    await h.engine.status(entry.id);
  }
  h.requests.length = 0;
  const batch = h.engine.checkinAll();
  await flushUntil(() => !batch.running);
  assert.deepEqual(delays, [3000]);
  assert.deepEqual(batch.results.map((entry) => entry.result), ["already", "success", "already", "success", "already"]);
  assert.deepEqual([...new Set(h.requests.map((entry) => entry.id))], ["2", "4"]);
  assert.equal(h.requests.filter((entry) => entry.route === "POST /api/user/checkin").length, 2);
});

test("background suppression expires at real reset or configured scheduling day and rejects invalid bindings", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  const h = realEngine(t);
  const entry = h.store.accounts[0];
  await h.engine.status(entry.id);
  assert.equal(h.engine.checkedInForBackground(entry, NOW + 3600000), true);
  assert.equal(h.engine.checkedInForBackground(entry, Date.parse("2026-12-08T16:00:00Z")), false, "Shanghai scheduling day rolled over");
  entry.checkinCache.at = "2026-12-07T12:00:00Z";
  assert.equal(h.engine.checkedInForBackground(entry, NOW), false, "an imported prior-day confirmation is expired");
  entry.checkinCache.at = new Date(NOW).toISOString();
  entry.checkinCache.nextResetAt = "2026-12-09T12:00:00Z";
  assert.equal(h.engine.checkedInForBackground(entry, Date.parse("2026-12-08T16:00:00Z")), true, "a real reset overrides the scheduling-day fallback");
  assert.equal(h.engine.checkedInForBackground(entry, Date.parse("2026-12-09T12:00:00Z")), false);
  const cached = structuredClone(entry.checkinCache);
  for (const at of ["not-a-date", new Date(NOW + 1).toISOString()]) {
    entry.checkinCache = { ...cached, at };
    assert.equal(h.engine.checkedInForBackground(entry, NOW), false);
  }
  entry.checkinCache = structuredClone(cached);
  entry.checkinCache.nextResetAt = "invalid-reset";
  assert.equal(h.engine.checkedInForBackground(entry, NOW), false);
  entry.checkinCache = structuredClone(cached);
  h.site.baseUrl = "https://changed.example.invalid";
  assert.equal(h.engine.checkedInForBackground(entry, NOW), false);
  h.site.baseUrl = "https://skip.example.invalid";
  const identity = structuredClone(entry.identity);
  entry.identity = { ...identity, userId: "other-verified-user" };
  assert.equal(h.engine.checkedInForBackground(entry, NOW), false, "renewal into a different verified identity cannot reuse the old confirmation");
  entry.identity = identity;
  entry.userId = "other-user";
  assert.equal(h.engine.checkedInForBackground(entry, NOW), false);
  entry.userId = "1";
  entry.status = null;
  assert.equal(h.engine.checkedInForBackground(entry, NOW), false, "an identity edit that clears status invalidates its prior confirmation");
});

test("the next scheduling day performs a real check-in and failed skip persistence cannot enqueue daily data", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  const h = realEngine(t);
  const entry = h.store.accounts[0];
  await h.engine.status(entry.id);
  h.requests.length = 0;
  const save = h.store.save.bind(h.store);
  let enqueues = 0;
  t.mock.method(h.notifications, "enqueueResult", () => { enqueues += 1; });
  t.mock.method(h.store, "save", (options) => {
    assert.equal(options.notificationDaily.record.result, "already");
    throw Object.assign(new Error("synthetic save failure"), { code: "STORE_WRITE_FAILED" });
  });
  await assert.rejects(h.engine.checkin(entry.id, "schedule"), { code: "STORE_WRITE_FAILED" });
  assert.equal(enqueues, 0);
  assert.equal(h.notifications.state.daily["2026-12-08"], undefined);
  assert.deepEqual(h.requests, []);
  h.store.save.mock.restore();
  t.mock.timers.setTime(Date.parse("2026-12-08T16:00:00Z"));
  h.checked.set(entry.userId, false);
  await h.engine.checkin(entry.id, "schedule");
  assert.equal(entry.lastRun.result, "success");
  assert.equal(h.requests.filter((entry) => entry.route === "POST /api/user/checkin").length, 1);
  await save();
});
