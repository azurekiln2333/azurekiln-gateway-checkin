import { test } from "node:test";
import assert from "node:assert/strict";
import { state, freshStatus, displayStatus, checkedToday } from "../web/src/state.js";

const useTimezone = (t, timezone = "Asia/Shanghai") => {
  state.settings.timezone = timezone;
  t.after(() => { state.settings.timezone = "Asia/Shanghai"; });
};
const row = (statusAt, status = { checkedIn: true }) => ({ id: "display-account", statusAt, status });
const iso = (ms) => new Date(ms).toISOString();

test("freshStatus keeps its 60s cache while displayStatus extends a same-day read", (t) => {
  useTimezone(t);
  const readAt = Date.parse("2026-12-12T02:00:00.000Z");
  const account = row(iso(readAt), { checkedIn: true, nextResetAt: null });
  const before = structuredClone(account);
  assert.equal(freshStatus(account, readAt + 59000), account.status);
  assert.equal(freshStatus(account, readAt + 60000), null, "the 60s contract is unchanged");
  assert.equal(displayStatus(account, readAt + 60000), account.status);
  assert.equal(displayStatus(account, readAt + 3600000), account.status, "an hour later is still the same Shanghai day");
  assert.equal(checkedToday(account, readAt + 3600000), true, "the summary agrees with the card");
  assert.equal(displayStatus(account, Date.parse("2026-12-12T16:00:00.000Z")), null, "the next Shanghai day clears the read");
  assert.equal(checkedToday(account, Date.parse("2026-12-12T16:00:00.000Z")), false);
  assert.deepEqual(account, before, "displayStatus never mutates the account");
});

test("the latest unchecked read wins over older same-day history", (t) => {
  useTimezone(t);
  const now = Date.parse("2026-12-12T03:00:00.000Z");
  const account = { id: "display-account", statusAt: "2026-12-12T02:00:00.000Z",
    status: { checkedIn: false, canCheckin: true },
    checkins: [{ at: "2026-12-12T01:00:00.000Z", ok: true }], lastCheckedInAt: "2026-12-12T01:00:00.000Z" };
  assert.equal(displayStatus(account, now), account.status);
  assert.equal(checkedToday(account, now), false, "a same-day unchecked reading stays unchecked");
  assert.equal(freshStatus(account, now), null, "beyond the cache only displayStatus keeps the day's read");
  assert.equal(checkedToday(account, now + 3600000), false, "history cannot re-mark a later unchecked read as done");
});

test("an explicit valid reset bounds the displayed read", (t) => {
  useTimezone(t);
  const resetAt = Date.parse("2026-12-20T00:00:00.000Z");
  const account = row("2026-12-10T02:00:00.000Z", { checkedIn: true, nextResetAt: iso(resetAt) });
  assert.equal(displayStatus(account, resetAt - 1), account.status, "a reset outlives the cache and day boundary");
  assert.equal(checkedToday(account, resetAt - 1), true);
  assert.equal(displayStatus(account, resetAt), null, "the reset boundary is exclusive");
  assert.equal(checkedToday(account, resetAt + 1), false);
  const sameDayReset = row("2026-12-12T02:00:00.000Z", { checkedIn: true, nextResetAt: "2026-12-12T04:00:00.000Z" });
  assert.equal(displayStatus(sameDayReset, Date.parse("2026-12-12T04:00:00.000Z")), null,
    "an expired reset wins over the same-day rule");
  assert.equal(checkedToday(sameDayReset, Date.parse("2026-12-12T05:00:00.000Z")), false);
  const unreadableReset = row("2026-12-10T02:00:00.000Z", { checkedIn: true, nextResetAt: "not-a-date" });
  assert.equal(displayStatus(unreadableReset, Date.parse("2026-12-10T03:00:00.000Z")), unreadableReset.status,
    "an unreadable reset is no boundary, so the day rule applies");
  assert.equal(displayStatus(unreadableReset, Date.parse("2026-12-12T03:00:00.000Z")), null);
});

test("missing, unreadable, expired and future reads are hidden", (t) => {
  useTimezone(t);
  const now = Date.parse("2026-12-12T02:00:00.000Z");
  assert.equal(displayStatus({ id: "display-account", status: { checkedIn: true } }, now), null);
  assert.equal(displayStatus({ id: "display-account", statusAt: iso(now) }, now), null);
  assert.equal(displayStatus(row("not-a-date"), now), null);
  assert.equal(displayStatus(row(iso(now + 1)), now), null, "a future statusAt is not a read");
  assert.equal(displayStatus(row(iso(now - 86400000)), now), null, "the previous day without a reset expires");
  assert.equal(checkedToday(row("not-a-date"), now), false);
});

test("the same-day rule uses the configured settings time zone", (t) => {
  useTimezone(t);
  const account = row("2026-12-12T15:30:00.000Z");
  const now = Date.parse("2026-12-12T16:30:00.000Z");
  assert.equal(displayStatus(account, now), null, "Shanghai has already crossed midnight");
  state.settings.timezone = "UTC";
  assert.equal(displayStatus(account, now), account.status, "UTC is still on 12-12");
  state.settings.timezone = "America/Los_Angeles";
  assert.equal(displayStatus(account, now), account.status, "Los Angeles is still on 12-12");
  const laAccount = row("2026-12-13T05:30:00.000Z");
  const laNow = Date.parse("2026-12-13T09:00:00.000Z");
  assert.equal(displayStatus(laAccount, laNow), null, "Los Angeles has crossed its local midnight");
  state.settings.timezone = "UTC";
  assert.equal(displayStatus(laAccount, laNow), laAccount.status, "UTC is still on 12-13");
});
