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

test("an action response corrects a slow clock before rendering the new status", async (t) => {
  t.after(clearWorkspace);
  const server = Date.parse("2026-12-13T16:00:00.000Z");
  let local = server - 120000;
  t.mock.method(Date, "now", () => local);
  t.mock.method(globalThis, "fetch", async () => {
    // Most of this round trip is spent receiving the initial snapshot.
    local += 100;
    return snapshot(server, [row("a", server, false), row("b", server)]);
  });
  await refresh();
  local += 100;
  const confirmed = row("a", server + 200);
  const responseTime = new Date(server + 201).toISOString();
  replaceAccount(confirmed, responseTime);
  assert.deepEqual(state.accounts.map(account => checkedToday(account)), [true, true]);
  assert.equal(checkedToday(row("future", server + 5000)), false);
  replaceAccount(row("b", server + 50), new Date(server + 60).toISOString());
  assert.equal(checkedToday(state.accounts[0]), true, "a late response cannot roll back the clock");
  local += 86400000;
  assert.equal(checkedToday(state.accounts[0]), false);
});
