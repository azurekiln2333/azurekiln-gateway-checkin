import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { sub2api } from "../server/gateways/sub2api.js";
import { createApp } from "../server/index.js";

const ROUTE = "/api/v1/redeem/checkin";
const BASE = "https://redeem.example.invalid";
const DAY = "2026-12-09";
const stateData = (patch = {}) => ({ checked_in: false, reward: 10, date: DAY, balance: 1601.25, ...patch });
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const ok = (data) => json(200, { code: 0, message: "success", data });

function fixture(routes = {}, checkin = { variant: "redeem" }) {
  const calls = [];
  const fetchImpl = async (input, init = {}) => {
    const url = new URL(input);
    const call = { key: `${init.method || "GET"} ${url.pathname}`, headers: new Headers(init.headers),
      body: init.body, url };
    calls.push(call);
    return routes[call.key]?.(call) ?? json(404, null);
  };
  const ctx = { site: { baseUrl: BASE, info: { checkin } }, timeoutMs: 5000, fetch: fetchImpl,
    creds: {}, session: { accessToken: "synthetic-access" }, mark: {}, note() {} };
  return { ctx, calls, fetchImpl };
}

test("Sub2API discovers redeem by anonymous GET after the other families are absent", async () => {
  const h = fixture({
    "GET /api/v1/settings/public": () => ok({ site_name: "Redeem site" }),
    [`GET ${ROUTE}`]: () => json(401, { code: "UNAUTHORIZED", message: "Authorization header is required" }),
  }, undefined);
  const result = await sub2api.probe(h.ctx);
  assert.deepEqual(result.info.checkin, { variant: "redeem" });
  assert.deepEqual(h.calls.map((call) => call.key), [
    "GET /api/v1/settings/public", "GET /api/checkin/status", "GET /api/v1/check-in/status",
    "GET /api/v1/user/checkin", `GET ${ROUTE}`,
  ]);
  assert.equal(h.calls.some((call) => call.headers.has("authorization")), false);
});

test("redeem status keeps its strict claim flag, reward, balance and upstream date", async () => {
  let data = stateData();
  const h = fixture({ [`GET ${ROUTE}`]: () => ok(data) });
  const before = await sub2api.status(h.ctx);
  assert.equal(before.canCheckin, true);
  assert.equal(before.checkedIn, false);
  assert.equal(before.balanceText, "1,601.25");
  assert.equal(before.rewardRangeText, "10");
  assert.equal(before.periodKey, DAY);
  assert.equal(before.nextResetAt, null, "no reset time is invented from a date");
  data = stateData({ checked_in: true, reward: "0", balance: "0" });
  const after = await sub2api.status(h.ctx);
  assert.equal(after.checkedIn, true);
  assert.equal(after.canCheckin, false);
  assert.equal(after.enabled, false);
  assert.equal(after.todayRewardText, "+0");
  assert.equal(after.lastCheckinDate, DAY);
  data = { checked_in: false, reward: 10 };
  const unknown = await sub2api.status(h.ctx);
  assert.equal(unknown.periodKey, null);
  assert.equal(unknown.balanceText, null);
});

test("redeem refuses malformed flags, dates and numeric fields without submitting", async () => {
  for (const patch of [ { checked_in: "false" }, { reward: null }, { reward: -1 }, { reward: "not-a-number" },
    { balance: "bad" }, { date: "2026-02-30" }, { date: "2026-13-01" }, { date: "2026-12-09T00:00:00Z" } ]) {
    const h = fixture({ [`GET ${ROUTE}`]: () => ok(stateData(patch)) });
    await assert.rejects(() => sub2api.status(h.ctx), (error) => error.kind === "upstream");
    assert.equal(h.calls.length, 1);
    assert.equal(h.calls[0].key, `GET ${ROUTE}`);
  }
});

test("redeem is rediscovered for an existing null or migrated route without POST probing", async () => {
  for (const old of [null, { variant: "legacy" }]) {
    const h = fixture({ [`GET ${ROUTE}`]: () => ok(stateData()) }, old);
    const status = await sub2api.status(h.ctx);
    assert.equal(status.canCheckin, true);
    assert.deepEqual(h.ctx.site.info.checkin, { variant: "redeem" });
    assert.equal(h.ctx.mark.siteInfo, true);
    assert.equal(h.calls.filter((call) => call.key.startsWith("POST")).length, 0);
    if (old === null) assert.deepEqual(h.calls.map((call) => call.key), [`GET ${ROUTE}`]);
  }
  const absent = fixture({}, null);
  assert.equal((await sub2api.status(absent.ctx)).enabled, false);
  assert.equal(absent.ctx.site.info.checkin, null);
  await assert.rejects(() => sub2api.checkin(absent.ctx), (error) => error.kind === "disabled");
  assert.deepEqual(absent.calls.map((call) => call.key), [`GET ${ROUTE}`]);
});

test("absent redeem JSON routes preserve external-only status and safe fallback", async () => {
  for (const statusCode of [404, 405]) {
    for (const stored of [null, { variant: "redeem" }]) {
      const h = fixture({ [`GET ${ROUTE}`]: () => json(statusCode, { code: statusCode, message: "not found" }) }, stored);
      if (stored === null) {
        assert.equal((await sub2api.status(h.ctx)).enabled, false);
        assert.deepEqual(h.calls.map((call) => call.key), [`GET ${ROUTE}`]);
      } else {
        await assert.rejects(() => sub2api.status(h.ctx), (error) => error.kind === "disabled");
        assert.equal(h.calls.filter((call) => call.key === `GET ${ROUTE}`).length, 1);
      }
      assert.equal(h.ctx.site.info.checkin, null);
      assert.equal(h.calls.some((call) => call.key.startsWith("POST")), false);
    }
  }
});

test("redeem submits one empty-body Bearer request and accepts a confirmed zero reward", async () => {
  const h = fixture({ [`POST ${ROUTE}`]: () => ok(stateData({ checked_in: true, reward: 0 })) });
  assert.deepEqual(await sub2api.checkin(h.ctx), { rewardText: "+0" });
  assert.equal(h.calls.length, 1);
  const [call] = h.calls;
  assert.equal(call.body, undefined);
  assert.equal(call.headers.get("authorization"), "Bearer synthetic-access");
  assert.equal(call.headers.get("x-user-ui-request"), "1");
  assert.equal(call.headers.get("origin"), BASE);
  assert.equal(call.headers.get("referer"), `${BASE}/`);
});

test("redeem duplicate, unconfirmed and ambiguous responses never trigger another POST", async () => {
  const responses = [
    { response: () => json(409, { code: 409, message: "already checked in" }), kind: "already" },
    { response: () => json(200, { code: 0, message: "今天已签到", data: stateData({ checked_in: true }) }), kind: "already" },
    { response: () => ok(stateData({ checked_in: false })), kind: "upstream" },
    { response: () => json(503, { code: 503, message: "temporarily unavailable" }), kind: "transient" },
    { response: () => { throw new Error("synthetic disconnected response"); }, kind: "transient" },
  ];
  for (const entry of responses) {
    const h = fixture({ [`POST ${ROUTE}`]: entry.response });
    await assert.rejects(() => sub2api.checkin(h.ctx), (error) => error.kind === entry.kind);
    assert.deepEqual(h.calls.map((call) => call.key), [`POST ${ROUTE}`]);
  }
});

test("real Engine refresh persists the rotated pair before redeem and skips an already claimed POST", async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "gc-redeem-"));
  let claimed = false;
  let app;
  const h = fixture({
    "POST /api/v1/auth/refresh": ({ body }) => {
      assert.deepEqual(JSON.parse(body), { refresh_token: "synthetic-refresh-old" });
      return ok({ access_token: "synthetic-access-new", refresh_token: "synthetic-refresh-new", expires_in: 3600 });
    },
    [`GET ${ROUTE}`]: ({ headers }) => {
      assert.equal(headers.get("authorization"), "Bearer synthetic-access-new");
      const disk = JSON.parse(fs.readFileSync(app.store.file, "utf8"));
      const saved = app.store.secrets(disk.accounts[0]);
      assert.equal(saved.refreshToken, "synthetic-refresh-new", "rotation checkpoint precedes status");
      return ok(stateData({ checked_in: claimed }));
    },
    [`POST ${ROUTE}`]: () => { claimed = true; return ok(stateData({ checked_in: true })); },
  });
  app = createApp({ config: { dataDir, webDir: path.join(dataDir, "web"), adminPassword: "", secretKey: "",
    timezone: "Asia/Shanghai", renewAheadMinutes: 30, renewIntervalMinutes: 10, requestTimeoutMs: 5000 },
  fetchImpl: h.fetchImpl, log: { log() {}, warn() {}, error() {} } });
  t.after(() => app.server.emit("close"));
  app.store.sites.push({ id: "redeem-site", gateway: "sub2api", baseUrl: BASE, info: { checkin: { variant: "redeem" } } });
  const account = { id: "redeem-account", siteId: "redeem-site", authMode: "token", enabled: true, secrets: {}, history: [] };
  app.store.accounts.push(account);
  app.store.setSecrets(account, { refreshToken: "synthetic-refresh-old" });
  await app.store.save();
  await app.engine.checkin(account.id);
  assert.equal(account.lastRun.result, "success");
  assert.equal(account.lastRun.rewardText, "+10");
  assert.equal(account.status.periodKey, DAY);
  assert.equal(account.status.checkedIn, true);
  assert.equal(app.store.secrets(account).refreshToken, "synthetic-refresh-new");
  await app.engine.checkin(account.id);
  assert.equal(account.lastRun.result, "already");
  assert.equal(h.calls.filter((call) => call.key === `POST ${ROUTE}`).length, 1);
  assert.equal(h.calls.filter((call) => call.key === "POST /api/v1/auth/refresh").length, 1);
  assert.equal(h.calls.filter((call) => call.key === "POST /api/v1/auth/login").length, 0);
});
