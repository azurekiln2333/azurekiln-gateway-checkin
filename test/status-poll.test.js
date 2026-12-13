import { test } from "node:test";
import assert from "node:assert/strict";
import { state, checkedToday, clearWorkspace, refresh, replaceAccount } from "../web/src/state.js";

const row = (id, at, checkedIn = true) => ({ id, statusAt: new Date(at).toISOString(), status: { checkedIn } });
const snapshot = (at, accounts) => Response.json({ meta: { now: new Date(at).toISOString() }, accounts,
  settings: { timezone: "Asia/Shanghai" } });

test("a browser behind the server clock sees today's readings for all sites", async (t) => {
  t.after(clearWorkspace);
  const server = Date.parse("2026-12-13T16:01:00Z");
  t.mock.method(Date, "now", () => server - 120000);
  t.mock.method(globalThis, "fetch", async () => snapshot(server, [row("a", server - 20000), row("b", server - 1000)]));
  await refresh();
  assert.deepEqual(state.accounts.map(a => checkedToday(a)), [true, true]);
  assert.equal(checkedToday(row("c", server + 10000)), false);
  assert.equal(checkedToday(row("d", server - 90000)), false);
});

test("an older poll cannot undo a manual refresh or check-in", async (t) => {
  t.after(clearWorkspace);
  const now = Date.now();
  const delayed = Promise.withResolvers();
  t.mock.method(globalThis, "fetch", () => delayed.promise);
  state.accounts = [row("a", now - 1000, false), row("b", now - 1000, false)];
  const poll = refresh();
  replaceAccount(row("a", now));
  replaceAccount(row("b", now));
  delayed.resolve(snapshot(now - 1000, [{ id: "a" }, row("b", now - 1000, false)]));
  await poll;
  assert.deepEqual(state.accounts.map(a => checkedToday(a)), [true, true]);
});
