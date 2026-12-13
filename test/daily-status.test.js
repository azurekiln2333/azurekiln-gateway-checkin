import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createApp } from "../server/index.js";

/**
 * Daily status sweep contract (Engine.sweep):
 *
 * - every enabled account that holds a session is queried once per panel day,
 *   and the day marker plus the reported status survive a restart;
 * - the same panel day's later sweeps send no upstream request, and an account
 *   already confirmed signed for that day is not queried automatically;
 * - a failed read keeps the last valid status/statusAt and is not retried
 *   before the next panel day (no retry storm);
 * - disabled, session-less, attention and busy accounts are skipped, and a
 *   skipped account is not marked as queried, so it is read once it is eligible;
 * - a status sweep never signs in, never checks in and never reschedules.
 */

const NOW = Date.parse("2026-12-08T02:00:00Z"); // 10:00 in Asia/Shanghai.
const DAY = 86400000;

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status, headers: { "Content-Type": "application/json" },
  });
}

function fixture(t, { accounts: specs = [] } = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "gc-daily-status-"));
  const requests = [];
  const failing = new Set();
  const config = {
    host: "127.0.0.1", port: 0, dataDir, webDir: path.join(dataDir, "web"), adminPassword: "",
    secretKey: "", timezone: "Asia/Shanghai", renewAheadMinutes: 30, renewIntervalMinutes: 10,
    requestTimeoutMs: 5000,
  };
  const quiet = { log() {}, warn() {}, error() {} };
  const fetchImpl = async (input, init = {}) => {
    const url = new URL(input);
    const method = init.method || "GET";
    const userId = String(new Headers(init.headers).get("new-api-user") || "");
    requests.push({ method, path: url.pathname, userId });
    if (method !== "GET") throw new Error(`the daily sweep must not POST (${method} ${url.pathname})`);
    if (failing.has(userId)) return json({ success: false, message: "upstream unavailable" }, 503);
    if (url.pathname === "/api/user/self") {
      return json({ success: true, data: { id: Number(userId) || 1, username: `user-${userId}`, quota: 1000000 } });
    }
    if (url.pathname === "/api/user/checkin") {
      return json({ success: true, data: { enabled: true, stats: { checked_in_today: false, records: [] } } });
    }
    return json({ message: "not found" }, 404);
  };
  const app = createApp({ config, fetchImpl, log: quiet });
  const site = { id: "daily-site", gateway: "newapi", baseUrl: "https://daily.example.invalid", info: {} };
  app.store.sites.push(site);
  for (const spec of specs) {
    const account = {
      id: spec.id, siteId: site.id, label: spec.label || spec.id, enabled: spec.enabled !== false,
      authMode: "token", username: spec.username || "", userId: spec.userId || "",
      history: [], attention: spec.attention || null,
      attentionAt: spec.attention ? new Date(NOW).toISOString() : null,
    };
    if (spec.schedule) account.schedule = spec.schedule;
    if (spec.nextRunAt) account.nextRunAt = spec.nextRunAt;
    if (spec.session !== false) app.store.setSecrets(account, { accessToken: `synthetic-daily-token-${spec.id}` });
    if (spec.status) {
      account.status = structuredClone(spec.status);
      account.statusAt = spec.statusAt || new Date(NOW).toISOString();
    }
    if (spec.checkinCache) account.checkinCache = structuredClone(spec.checkinCache);
    app.store.accounts.push(account);
  }
  t.after(() => app.server.emit("close"));
  const readCount = (id) => requests.filter((entry) => entry.userId === String(app.store.account(id)?.userId)
    && entry.path === "/api/user/checkin").length;
  const postCount = () => requests.filter((entry) => entry.method !== "GET").length;
  return { app, site, config, quiet, requests, failing, readCount, postCount, dataDir };
}

test("the daily sweep queries every eligible account once per panel day and persists the read", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  const h = fixture(t, { accounts: [
    { id: "daily-a", userId: "11", schedule: { enabled: true, time: "08:00", jitter: 0 },
      nextRunAt: new Date(NOW + 3 * 3600000).toISOString() },
    { id: "daily-b", userId: "12" },
  ] });
  await h.app.store.save();
  const planned = h.app.store.account("daily-a").nextRunAt;

  await h.app.engine.sweep();
  assert.equal(h.readCount("daily-a"), 1, "the first eligible account is read once");
  assert.equal(h.readCount("daily-b"), 1, "every eligible account is read, not only the first one");
  const first = h.app.store.account("daily-a");
  assert.equal(first.status?.checkedIn, false, "the reported status is stored");
  assert.ok(first.statusAt, "a successful daily read persists its status time");
  assert.equal(first.lastRun, undefined, "a status sweep is not a check-in run");
  assert.equal(first.nextRunAt, planned, "the scheduled check-in plan is untouched");
  assert.equal(h.postCount(), 0, "a status sweep never signs in or checks in");

  await h.app.engine.sweep();
  assert.equal(h.readCount("daily-a"), 1, "a later sweep on the same panel day sends no request");
  assert.equal(h.readCount("daily-b"), 1);
  assert.equal(h.postCount(), 0);

  t.mock.timers.setTime(NOW + DAY);
  await h.app.engine.sweep();
  assert.equal(h.readCount("daily-a"), 2, "the next panel day queries again");
  assert.equal(h.readCount("daily-b"), 2);
});

test("a restart on the same panel day does not repeat the daily query", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  const first = fixture(t, { accounts: [{ id: "daily-restart", userId: "21" }] });
  await first.app.store.save();
  await first.app.engine.sweep();
  assert.equal(first.readCount("daily-restart"), 1);
  await first.app.store.save();
  first.app.server.emit("close");

  const before = first.requests.length;
  const restarted = createApp({ config: first.config, log: first.quiet, fetchImpl: async (input, init = {}) => {
    const url = new URL(input);
    first.requests.push({ method: init.method || "GET", path: url.pathname,
      userId: String(new Headers(init.headers).get("new-api-user") || "") });
    if (url.pathname === "/api/user/checkin") {
      return json({ success: true, data: { enabled: true, stats: { checked_in_today: false, records: [] } } });
    }
    return json({ success: true, data: { id: 21, username: "user-21", quota: 1000000 } });
  } });
  t.after(() => restarted.server.emit("close"));
  await restarted.engine.sweep();
  assert.equal(first.requests.length, before,
    "the day marker is durable, so a restart keeps the single daily read");
  const restored = restarted.store.account("daily-restart");
  assert.equal(restored.status?.checkedIn, false, "the persisted read survives the restart");
  assert.ok(restored.statusAt, "the persisted read time survives the restart");
  assert.equal(restarted.scheduler.lastSweep, 0, "the restart cannot know the previous process tick");

  // The restart must not reset the day marker either: an explicit status read is
  // still allowed, but the automatic daily budget for this panel day is spent.
  t.mock.timers.setTime(NOW + DAY);
  await restarted.engine.sweep();
  assert.equal(first.readCount("daily-restart"), 2, "the day marker survives the restart, then the next day reads again");
});

test("a verification with a failed temporary read keeps the same identity's status", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  const h = fixture(t, { accounts: [{ id: "daily-verify", userId: "61" }] });
  await h.app.store.save();
  await h.app.engine.status("daily-verify");
  const account = h.app.store.account("daily-verify");
  const validStatus = structuredClone(account.status);
  const validAt = account.statusAt;
  h.requests.length = 0;

  // Same account, same resolved identity, but /api/user/checkin answers 503.
  h.failing.add("61");
  const verified = await h.app.engine.verify("daily-verify");
  assert.equal(verified.ok, true, "the identity check itself succeeded");
  assert.match(verified.message, /验证通过/);
  assert.deepEqual(account.status, validStatus,
    "a failed status read during verification must not clear the same identity's valid status");
  assert.equal(account.statusAt, validAt, "the surviving status keeps its original read time");
  assert.equal(account.attention, null, "a transient read failure is not a human-attention state");
  assert.equal(h.postCount(), 0, "verification did not sign in or check in on an existing session");

  // Recovering later on the same day refreshes the same identity's reading.
  h.failing.delete("61");
  const refreshed = await h.app.engine.status("daily-verify");
  assert.equal(refreshed.status?.checkedIn, false);
  assert.notEqual(refreshed.statusAt, validAt, "a successful read moves the status time");
});

test("a verification that resolves a different identity does not reuse the old status", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  const h = fixture(t, { accounts: [{ id: "daily-switch", userId: "71" }] });
  await h.app.store.save();
  await h.app.engine.status("daily-switch");
  const account = h.app.store.account("daily-switch");
  const previous = structuredClone(account.status);
  h.requests.length = 0;
  // The session now belongs to another upstream user and the status route fails.
  account.userId = "72";
  h.failing.add("72");

  const verified = await h.app.engine.verify("daily-switch");
  assert.equal(verified.ok, true);
  assert.equal(account.status, null,
    "a read that cannot be attributed to the previous identity must not keep its status");
  assert.notEqual(account.status, previous);
});

test("disabled, session-less and attention accounts are skipped without consuming the day", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  const h = fixture(t, { accounts: [
    { id: "daily-attention", userId: "31", attention: "需要验证码" },
    { id: "daily-disabled", userId: "32", enabled: false },
    { id: "daily-no-session", userId: "33", session: false },
    { id: "daily-ok", userId: "34" },
  ] });
  await h.app.engine.sweep();
  assert.equal(h.readCount("daily-attention"), 0, "an account needing a human is not queried");
  assert.equal(h.readCount("daily-disabled"), 0, "a disabled account is not queried");
  assert.equal(h.readCount("daily-no-session"), 0, "an account without a session is never logged in silently");
  assert.equal(h.readCount("daily-ok"), 1, "the healthy account is still queried");
  assert.equal(h.postCount(), 0, "no automatic login or check-in");

  // The skipped account did not consume its daily read.
  const attention = h.app.store.account("daily-attention");
  attention.attention = null;
  attention.attentionAt = null;
  await h.app.engine.sweep();
  assert.equal(h.readCount("daily-attention"), 1, "once eligible it is read without waiting for tomorrow");
  assert.equal(h.readCount("daily-ok"), 1, "an already-read account stays read");
});

test("an account already confirmed signed for the day is not queried automatically", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  const h = fixture(t, { accounts: [
    { id: "daily-signed", userId: "35" },
    { id: "daily-open", userId: "36" },
  ] });
  const signed = h.app.store.account("daily-signed");
  signed.status = { enabled: true, checkedIn: true, canCheckin: false, balanceText: "$1.00",
    todayRewardText: "+$0.10", rewardRangeText: null, periodKey: "2026-12-08",
    checkedInAt: new Date(NOW).toISOString(), nextResetAt: null, monthRecords: [], lastCheckinDate: "2026-12-08" };
  signed.statusAt = new Date(NOW).toISOString();
  signed.checkinCache = { at: new Date(NOW).toISOString(), checkedIn: true, nextResetAt: null,
    rewardText: "+$0.10", binding: h.app.engine.checkinBinding(signed) };

  await h.app.engine.sweep();
  assert.equal(h.readCount("daily-signed"), 0, "a known signed day is not re-read");
  assert.equal(h.readCount("daily-open"), 1, "the unsigned account is read");
  assert.equal(signed.status.todayRewardText, "+$0.10", "the confirmed status is untouched");
  assert.equal(h.postCount(), 0);

  t.mock.timers.setTime(NOW + DAY);
  await h.app.engine.sweep();
  assert.equal(h.readCount("daily-signed"), 1, "the stale confirmation no longer suppresses the next day's read");
});

test("a failed daily read keeps the last valid status and is not retried before the next day", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  const h = fixture(t, { accounts: [{ id: "daily-fail", userId: "41" }] });
  await h.app.engine.status("daily-fail");
  const account = h.app.store.account("daily-fail");
  const keptStatus = structuredClone(account.status);
  const keptAt = account.statusAt;
  const readsBefore = h.readCount("daily-fail");
  h.failing.add("41");

  await h.app.engine.sweep();
  assert.equal(h.readCount("daily-fail"), readsBefore + 1, "the failing read is attempted once");
  assert.deepEqual(account.status, keptStatus, "a failed read must not clear or replace the valid status");
  assert.equal(account.statusAt, keptAt, "a failed read must not move the status time");
  assert.equal(account.attention, null, "a transient failure is not a human-attention state");

  await h.app.engine.sweep();
  await h.app.engine.sweep();
  assert.equal(h.readCount("daily-fail"), readsBefore + 1, "repeated sweeps on the same day do not retry the failure");

  t.mock.timers.setTime(NOW + DAY);
  await h.app.engine.sweep();
  assert.equal(h.readCount("daily-fail"), readsBefore + 2, "the next day retries at most once");
  assert.deepEqual(account.status, keptStatus, "the last valid status still survives");
  await h.app.engine.sweep();
  assert.equal(h.readCount("daily-fail"), readsBefore + 2, "the failed next-day attempt is not retried either");
});

test("a busy account is skipped and read once after its own operation ends", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  const h = fixture(t, { accounts: [
    { id: "daily-busy", userId: "51" },
    { id: "daily-idle", userId: "52" },
  ] });
  const busy = h.app.store.account("daily-busy");
  busy.status = { enabled: true, checkedIn: false, canCheckin: true, balanceText: "$9.99",
    todayRewardText: null, rewardRangeText: "$0.10 – $1.00", periodKey: null, checkedInAt: null,
    nextResetAt: null, monthRecords: [], lastCheckinDate: null };
  busy.statusAt = new Date(NOW).toISOString();
  const inFlight = structuredClone(busy.status);

  let release;
  const held = h.app.engine.exclusive("daily-busy", () => new Promise((resolve) => { release = resolve; }));
  await h.app.engine.sweep();
  assert.equal(h.readCount("daily-busy"), 0, "an account with an operation in flight is skipped");
  assert.equal(h.readCount("daily-idle"), 1, "the rest of the accounts are still queried");
  assert.deepEqual(busy.status, inFlight, "an in-flight result is not overwritten");

  release();
  await held;
  await h.app.engine.sweep();
  assert.equal(h.readCount("daily-busy"), 1, "the skipped day is not consumed, so it is read after the lock");
  assert.equal(h.readCount("daily-idle"), 1, "an already-read account is not queried twice");
});
