import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createApp } from "../server/index.js";
import { freshStatus, state } from "../web/src/state.js";

function fixture(t, { resetAt = null, confirmation = "current" } = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "gc-parity-freshness-"));
  let checkedIn = true;
  let posts = 0;
  let reads = 0;
  const app = createApp({
    config: { dataDir, webDir: path.join(dataDir, "web"), adminPassword: "", secretKey: "", timezone: "Asia/Shanghai", renewAheadMinutes: 30, requestTimeoutMs: 5000 },
    log: { log() {}, warn() {}, error() {} },
    fetchImpl: async (input, init = {}) => {
      const url = new URL(input);
      if (init.method === "POST" && url.pathname === "/api/user/checkin") {
        posts += 1;
        if (confirmation === "duplicate") return Response.json({ success: false, message: "已经签到" });
        checkedIn = confirmation !== "delayed";
        return new Response(JSON.stringify({ success: true, data: { quota_awarded: 250000 } }), { headers: { "Content-Type": "application/json" } });
      }
      if (url.pathname === "/api/user/checkin") reads += 1;
      if (posts && confirmation === "failed" && url.pathname === "/api/user/checkin") return new Response("offline", { status: 503 });
      const data = url.pathname === "/api/user/self"
        ? { success: true, data: { id: 7, username: "operator", quota: 1000000 } }
        : url.pathname === "/api/user/checkin"
          ? { success: true, data: { enabled: true, stats: { checked_in_today: checkedIn, records: checkedIn ? [{ checkin_date: "2026-12-07", quota_awarded: 250000 }] : [] } } }
          : { code: 0, data: { checked_in: true, can_checkin: false, period_key: "upstream-cycle", next_reset_at: resetAt } };
      return new Response(JSON.stringify(data), { headers: { "Content-Type": "application/json" } });
    },
  });
  const gateway = resetAt ? "sub2api" : "newapi";
  app.store.sites.push({ id: "freshness-site", gateway, baseUrl: "https://freshness.example.invalid", info: {} });
  const account = { id: "freshness-account", siteId: "freshness-site", authMode: "token", userId: "7", secrets: {} };
  app.store.setSecrets(account, { accessToken: "freshness-token" });
  app.store.accounts.push(account);
  t.after(() => { state.settings.timezone = "Asia/Shanghai"; });
  return { app, account, reads: () => reads, posts: () => posts, setUnchecked: () => { checkedIn = false; } };
}

test("verify to view never fabricates a reset in the dashboard timezone", async (t) => {
  const { app, account } = fixture(t);
  const verify = await app.engine.verify(account.id);
  assert.equal(verify.ok, true);
  const view = app.engine.view(account);
  const readAt = Date.parse(view.statusAt);
  assert.equal(view.status.nextResetAt, null);
  assert.equal(view.status.periodKey, "2026-12-07", "the site's historical day is not rewritten as panel today");
  for (const timezone of ["Asia/Shanghai", "UTC", "America/Los_Angeles"]) {
    state.settings.timezone = timezone;
    assert.equal(freshStatus(view, readAt + 59000), view.status, "a just-read site fact stays fresh despite differing day keys");
    assert.equal(freshStatus(view, readAt + 60000), null, "an unknown site clock uses a bounded refresh cache, not panel midnight");
  }
});

test("check-in to view retains unknown reset facts and exposes local confirmation separately", async (t) => {
  const { app, account, setUnchecked } = fixture(t);
  setUnchecked();
  await app.engine.checkin(account.id);
  const view = app.engine.view(account);
  assert.equal(view.lastRun.result, "success");
  assert.ok(view.status.checkedInAt);
  assert.equal(view.status.periodKey, null, "a successful POST need not report a period");
  assert.equal(view.status.nextResetAt, null);
  assert.equal(view.lastCheckedInAt, view.status.checkedInAt);
});

test("actual upstream reset remains authoritative beyond the fallback cache", async (t) => {
  const resetAt = new Date(Date.now() + 3600000).toISOString();
  const { app, account } = fixture(t, { resetAt });
  await app.engine.status(account.id);
  const view = app.engine.view(account);
  assert.equal(view.status.nextResetAt, resetAt);
  assert.equal(freshStatus(view, Date.parse(resetAt) - 1), view.status);
  assert.equal(freshStatus(view, Date.parse(resetAt)), null);
});

for (const confirmation of ["delayed", "failed", "duplicate"]) {
  test(`a confirmed check-in keeps the account and calendar in sync (${confirmation})`, async (t) => {
    const { app, account, posts, setUnchecked } = fixture(t, { confirmation });
    setUnchecked();
    await app.engine.checkin(account.id);
    const view = app.engine.view(account);
    assert.equal(view.lastRun.result, confirmation === "duplicate" ? "already" : "success");
    assert.equal(view.checkins.length, 1);
    assert.equal(view.status.checkedIn, true);
    assert.equal(view.status.canCheckin, false);
    assert.equal(view.status.checkedInAt, view.lastCheckedInAt);
    assert.equal(view.status.nextResetAt, null);
    assert.equal(posts(), 1);
    if (confirmation === "delayed") {
      await app.engine.status(account.id);
      assert.equal(app.engine.view(account).status.checkedIn, false, "a later explicit read can reveal a new round");
    }
  });
}

test("a saved confirmation repairs a stale view only for its original account", async (t) => {
  const { app, account, setUnchecked } = fixture(t);
  setUnchecked();
  await app.engine.checkin(account.id);
  // Prior releases could save the pre-submit flag next to a confirmed check-in.
  account.status.checkedIn = false;
  account.status.canCheckin = true;
  const restored = app.engine.view(account);
  assert.equal(restored.status.checkedIn, true);
  assert.equal(restored.status.canCheckin, false);
  assert.equal(account.status.checkedIn, false, "reading the view does not mutate saved status");
  account.userId = "8";
  assert.equal(app.engine.view(account).status.checkedIn, false);
});


test("reuse a current status and stop reading after check-in until the user requests a refresh", async (t) => {
  const { app, account, reads, posts, setUnchecked } = fixture(t);
  setUnchecked();
  await app.engine.status(account.id);
  assert.equal(reads(), 1);
  await app.engine.checkin(account.id);
  assert.equal(posts(), 1);
  assert.equal(reads(), 1);
  assert.equal(app.engine.view(account).status.checkedIn, true);
  await app.engine.checkin(account.id);
  await app.engine.checkin(account.id, "schedule");
  assert.equal(posts(), 1);
  assert.equal(reads(), 1);
  await app.engine.status(account.id);
  assert.equal(reads(), 2);
});
