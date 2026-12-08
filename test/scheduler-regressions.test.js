import { test } from "node:test";
import assert from "node:assert/strict";
import { Scheduler, nextRunAt, zonedToUtc } from "../server/scheduler.js";

const successful = { lastRun: { result: "success" } };

function scheduledAccount(id, nextRunAt, time, jitter = 0) {
  return { id, nextRunAt, schedule: { enabled: true, time, jitter } };
}

function schedulerFor(accounts, checkin) {
  const scheduler = new Scheduler({
    engine: { checkin, sweep: async () => {} },
    store: { accounts, settings: { timezone: "Asia/Shanghai" }, save: async () => {} },
    config: { renewIntervalMinutes: 10 },
    log: { error() {} },
  });
  scheduler.lastSweep = Date.now();
  return scheduler;
}

test("the evening after a run delayed past midnight remains eligible", async (t) => {
  // The December 8 plan at 23:50 ran 30 minutes late, on December 9 at 00:20.
  t.mock.method(Date, "now", () => Date.parse("2026-12-08T16:20:01Z"));
  t.mock.method(Math, "random", () => 0);
  const account = scheduledAccount("late", "2026-12-08T16:20:00Z", "23:50", 60);
  let runs = 0;
  const scheduler = schedulerFor([account], async () => {
    runs += 1;
    return successful;
  });

  await scheduler.tick();
  assert.equal(runs, 1);
  assert.equal(account.nextRunAt, "2026-12-09T15:50:00.000Z");
});

test("overlapping ticks do not run an account whose due time already advanced", async (t) => {
  t.mock.method(Date, "now", () => Date.parse("2026-12-08T00:00:01Z"));
  const due = "2026-12-08T00:00:00Z";
  const accounts = [scheduledAccount("first", due, "08:00"), scheduledAccount("second", due, "08:00")];
  const runs = [];
  let releaseFirst;
  const firstRun = new Promise((resolve) => { releaseFirst = resolve; });
  const scheduler = schedulerFor(accounts, async (id) => {
    runs.push(id);
    if (id === "first") await firstRun;
    return successful;
  });

  const firstTick = scheduler.tick();
  try {
    await scheduler.tick();
    assert.equal(accounts[1].nextRunAt, "2026-12-09T00:00:00.000Z");
  } finally {
    releaseFirst();
    await firstTick;
  }
  assert.deepEqual(runs, ["first", "second"]);
});

test("valid wall times keep their exact instant when offsets differ", () => {
  const zone = "America/New_York";
  assert.equal(zonedToUtc({ year: 2027, month: 3, day: 14, hour: 3, minute: 30 }, zone),
    Date.parse("2027-03-14T07:30:00Z"));
  assert.equal(zonedToUtc({ year: 2027, month: 1, day: 15, hour: 12 }, zone),
    Date.parse("2027-01-15T17:00:00Z"));
});

test("a half-hour DST gap advances the wall time by half an hour", () => {
  assert.equal(zonedToUtc({ year: 2024, month: 10, day: 6, hour: 2, minute: 15 }, "Australia/Lord_Howe"),
    Date.parse("2024-10-05T15:45:00Z")); // 02:45 on Lord Howe.
});

test("a repeated wall time has one occurrence in the daily schedule", () => {
  const zone = "America/New_York";
  const first = nextRunAt("01:30", zone, Date.parse("2027-11-07T04:00:00Z"));
  assert.equal(first, Date.parse("2027-11-07T05:30:00Z"));
  assert.equal(nextRunAt("01:30", zone, first, 0), Date.parse("2027-11-08T06:30:00Z"));
});
