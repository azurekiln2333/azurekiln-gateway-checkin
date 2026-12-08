import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { createApp } from "../server/index.js";
import { GatewayError } from "../server/gateways/common.js";
import { Scheduler, nextRunAt, zonedToUtc } from "../server/scheduler.js";

// Synthetic credentials accepted only by the injected transport.
const WEBHOOK = "https://notify.example.test/receive?key=synthetic-webhook-key";
const TOKEN = "123456:synthetic_bot_token";
const DEVICE = "synthetic-device-key";
const HEADER = "synthetic-header-secret";
const CHAT = "-10012345";
const SIX_HOURS = 6 * 3600000;
const quiet = { log() {}, warn() {}, error() {} };
const json = (status, data) => new Response(JSON.stringify(data), {
  status, headers: { "Content-Type": "application/json" },
});

function harness({ dataDir, clock = () => Date.now(), adminPassword = "", deliveryGate } = {}) {
  dataDir ||= fs.mkdtempSync(path.join(os.tmpdir(), "gc-notify-"));
  const deliveries = [];
  const mode = { result: "failed", reason: "站点维护", delivery: "ok", twoFactor: false, captcha: false };
  const fetchImpl = async (input, init) => {
    const url = new URL(input);
    const body = init.body ? JSON.parse(init.body) : undefined;
    if (url.hostname !== "gateway.example.test") {
      deliveries.push({ url: url.href, init, body });
      if (deliveryGate) await deliveryGate;
      if (mode.delivery === "throw") throw new Error(`${TOKEN} ${DEVICE} ${HEADER}`);
      if (mode.delivery === "redirect") return new Response("", { status: 302, headers: { Location: "https://evil.example.test" } });
      if (mode.delivery === "reject") return json(200, { ok: false, code: 400, description: TOKEN, message: DEVICE });
      if (url.hostname === "api.telegram.org") return json(200, { ok: true });
      if (url.pathname.endsWith("/push")) return json(200, { code: 200 });
      return json(200, { ok: true });
    }
    if (url.pathname === "/api/v1/auth/login") {
      if (mode.captcha) return json(403, { code: 403, message: "Turnstile 人机验证" });
      return json(200, { code: 0, data: { requires_2fa: true, temp_token: "mock-challenge" } });
    }
    if (url.pathname === "/api/checkin/status") {
      if (mode.result === "failed") return json(503, { code: 503, message: mode.reason });
      return json(200, { code: 0, data: { can_checkin: mode.result !== "already", checked_in: mode.result === "already" } });
    }
    if (url.pathname === "/api/checkin") return json(200, { code: 0, data: { amount: 5 } });
    return json(404, { message: "not found" });
  };
  const config = { dataDir, webDir: path.join(dataDir, "web"), adminPassword, secretKey: "",
    host: "127.0.0.1", port: 0, timezone: "Asia/Shanghai", renewAheadMinutes: 30,
    renewIntervalMinutes: 10, requestTimeoutMs: 5000 };
  const app = createApp({ config, fetchImpl, notificationNow: clock, log: quiet });
  return { app, dataDir, deliveries, mode, clock };
}

function account(app, id = "acct_one") {
  if (!app.store.site("site_test")) app.store.sites.push({ id: "site_test", gateway: "sub2api",
    name: "测试站", baseUrl: "https://gateway.example.test", info: {} });
  const entry = { id, siteId: "site_test", label: id, enabled: true, authMode: "token",
    schedule: { enabled: true, time: "08:00", jitter: 0 }, nextRunAt: null, history: [] };
  app.store.setSecrets(entry, { accessToken: "synthetic-access" });
  app.store.accounts.push(entry);
  return entry;
}

async function listen(app) {
  await new Promise((resolve) => app.server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  return { base, close: () => new Promise((resolve) => app.server.close(resolve)),
    call: async (method, route, body, headers = {}) => {
      const res = await fetch(base + route, { method, headers: { "Content-Type": "application/json", ...headers },
        body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: res.status, data: await res.json() };
    } };
}

const allChannels = () => ({ channels: {
  webhook: { enabled: true, url: WEBHOOK, headers: { "X-Notify-Secret": HEADER } },
  telegram: { enabled: true, botToken: TOKEN, chatId: CHAT },
  bark: { enabled: true, serverUrl: "https://bark.example.test/base", deviceKey: DEVICE },
}, events: { failure: true, attention: true, dailySummary: false, summaryTime: "20:00" } });
const webhookOnly = () => ({ channels: { webhook: { enabled: true, url: WEBHOOK } },
  events: { failure: true, attention: true } });

function assertNoSecrets(value) {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  for (const secret of [WEBHOOK, TOKEN, DEVICE, HEADER, CHAT]) assert.ok(!text.includes(secret), "secret must not be disclosed");
}

test("notification API encrypts secrets, exposes only presence and preserves partial patches", async () => {
  const { app, dataDir } = harness();
  const api = await listen(app);
  try {
    const saved = await api.call("PUT", "/api/notifications", allChannels());
    assert.equal(saved.status, 200);
    assert.deepEqual(saved.data.channels.webhook, { enabled: true, hasUrl: true, hasHeaders: true });
    assert.deepEqual(saved.data.channels.telegram, { enabled: true, hasBotToken: true, hasChatId: true });
    assert.equal(saved.data.channels.bark.hasDeviceKey, true);
    assertNoSecrets(saved.data);
    assertNoSecrets((await api.call("GET", "/api/notifications")).data);
    const state = (await api.call("GET", "/api/state")).data;
    assertNoSecrets(state);
    assert.ok(!JSON.stringify(state).includes("enc:v1:"));
    const disk = fs.readFileSync(path.join(dataDir, "state.json"), "utf8");
    assertNoSecrets(disk);
    assert.match(disk, /enc:v1:/);
    const reloaded = harness({ dataDir }).app;
    assert.equal(reloaded.notifications.view().channels.telegram.hasBotToken, true);
    await api.call("PUT", "/api/notifications", { channels: { telegram: { botToken: "", enabled: false } }, events: { dailySummary: true } });
    let view = (await api.call("GET", "/api/notifications")).data;
    assert.equal(view.channels.telegram.hasBotToken, true);
    assert.equal(view.channels.webhook.enabled, true);
    assert.equal(view.events.failure, true);
    assert.equal(view.events.dailySummary, true);
    await api.call("PUT", "/api/notifications", { channels: { telegram: { botToken: null } } });
    view = (await api.call("GET", "/api/notifications")).data;
    assert.equal(view.channels.telegram.hasBotToken, false);
  } finally { await api.close(); }
});

test("Webhook, Telegram and Bark use bounded JSON POST with correct addresses and bodies", async () => {
  const { app, deliveries } = harness();
  const api = await listen(app);
  try {
    assert.equal((await api.call("PUT", "/api/notifications", allChannels())).status, 200);
    for (const channel of ["webhook", "telegram", "bark"]) {
      const res = await api.call("POST", "/api/notifications/test", { channel });
      assert.equal(res.status, 200);
      assert.equal(res.data.ok, true);
      assert.equal(res.data.channel, channel);
      assertNoSecrets(res.data);
    }
    assert.equal(deliveries.length, 3);
    const [webhook, telegram, bark] = deliveries;
    assert.equal(webhook.url, WEBHOOK);
    assert.equal(webhook.init.headers["X-Notify-Secret"], HEADER);
    assert.deepEqual({ ...webhook.body, at: "ISO" }, {
      event: "test", title: "网关签到 · 测试通知", message: "这是一条测试通知", at: "ISO",
    });
    assert.ok(Number.isFinite(Date.parse(webhook.body.at)));
    assert.equal(telegram.url, `https://api.telegram.org/bot${TOKEN}/sendMessage`);
    assert.deepEqual(telegram.body, { chat_id: CHAT, text: "网关签到 · 测试通知\n这是一条测试通知" });
    assert.equal(bark.url, "https://bark.example.test/base/push");
    assert.deepEqual(bark.body, { device_key: DEVICE, title: "网关签到 · 测试通知", body: "这是一条测试通知" });
    for (const { init } of deliveries) {
      assert.equal(init.method, "POST");
      assert.equal(init.redirect, "manual");
      assert.equal(init.headers["Content-Type"], "application/json");
      assert.ok(init.signal instanceof AbortSignal);
      assert.equal(init.dispatcher, undefined, "no TLS bypass dispatcher");
    }
    // Explicit tests use saved configuration even if automatic delivery is disabled.
    await api.call("PUT", "/api/notifications", { channels: { webhook: { enabled: false } } });
    assert.equal((await api.call("POST", "/api/notifications/test", { channel: "webhook" })).data.ok, true);
  } finally { await api.close(); }
});

test("notification input is validated atomically and routes enforce auth and origin", async () => {
  const { app } = harness({ adminPassword: "synthetic-admin" });
  const api = await listen(app);
  try {
    for (const [method, body] of [["GET", undefined], ["PUT", {}]]) {
      assert.equal((await api.call(method, "/api/notifications", body)).status, 401);
    }
    assert.equal((await api.call("POST", "/api/notifications/test", { channel: "webhook" })).status, 401);
    const login = await fetch(api.base + "/api/auth/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ password: "synthetic-admin" }) });
    const headers = { Cookie: login.headers.getSetCookie()[0].split(";")[0] };
    assert.equal((await api.call("PUT", "/api/notifications", webhookOnly(), headers)).status, 200);
    const before = JSON.stringify(app.notifications.view());
    for (const patch of [
      { events: { summaryTime: "24:00" }, channels: { webhook: { enabled: false } } },
      { channels: { webhook: { url: "http://public.example.test/hook" } } },
      { channels: { webhook: { url: "https://user:pw@example.test" } } },
      { channels: { webhook: { headers: { Host: "elsewhere.example.test" } } } },
      { channels: { webhook: { headers: { "X-Test": "line\r\nbreak" } } } },
      { channels: { telegram: { botToken: "../wrong", chatId: CHAT } } },
      { channels: { bark: { serverUrl: "https://bark.example.test/?secret=bad" } } },
      { channels: { email: { enabled: true } } },
      { events: { failure: "true" } },
    ]) {
      assert.equal((await api.call("PUT", "/api/notifications", patch, headers)).status, 400);
      assert.equal(JSON.stringify(app.notifications.view()), before);
    }
    assert.equal((await api.call("POST", "/api/notifications/test", { channel: "email" }, headers)).status, 400);
    assert.equal((await api.call("PUT", "/api/notifications", {}, { ...headers, Origin: "https://foreign.example.test" })).status, 403);
  } finally { await api.close(); }
});

test("failed check-in alerts deduplicate account/reason for six hours across restart", async () => {
  let now = Date.now();
  const h = harness({ clock: () => now });
  await h.app.notifications.update(webhookOnly());
  const entry = account(h.app);
  const first = await h.app.engine.checkin(entry.id, "schedule");
  assert.equal(first, entry);
  assert.equal(first.lastRun.result, "failed");
  await h.app.notifications.flush();
  assert.equal(h.deliveries.length, 1);
  assert.equal(h.deliveries[0].body.event, "failure");
  assert.equal(h.deliveries[0].body.account.id, entry.id);
  assert.match(h.deliveries[0].body.message, /站点维护/);
  now += SIX_HOURS - 1;
  await h.app.engine.checkin(entry.id);
  await h.app.notifications.flush();
  assert.equal(h.deliveries.length, 1);
  const restarted = harness({ dataDir: h.dataDir, clock: () => now });
  await restarted.app.engine.checkin(entry.id);
  await restarted.app.notifications.flush();
  assert.equal(restarted.deliveries.length, 0);
  now += 1;
  await restarted.app.engine.checkin(entry.id);
  await restarted.app.notifications.flush();
  assert.equal(restarted.deliveries.length, 1);
  restarted.mode.reason = "另一种失败";
  await restarted.app.engine.checkin(entry.id);
  await restarted.app.notifications.flush();
  assert.equal(restarted.deliveries.length, 2);
  const second = account(restarted.app, "acct_other");
  await restarted.app.engine.checkin(second.id);
  await restarted.app.notifications.flush();
  assert.equal(restarted.deliveries.length, 3);
});

test("incomplete channel preflight leaves alerts and summaries eligible", async () => {
  const clock = () => Date.parse("2026-12-08T12:00:00Z"); // 20:00 Shanghai
  const cases = [
    ["webhook", { url: null }],
    ["telegram", { botToken: null, chatId: null }],
    ["telegram", { botToken: null }],
    ["telegram", { chatId: null }],
    ["bark", { serverUrl: null, deviceKey: null }],
    ["bark", { serverUrl: null }],
    ["bark", { deviceKey: null }],
  ];
  for (const [channel, missing] of cases) {
    const h = harness({ clock });
    const complete = allChannels().channels[channel];
    await h.app.notifications.update({ channels: { [channel]: complete },
      events: { dailySummary: true, summaryTime: "20:00" } });
    await h.app.notifications.update({ channels: { [channel]: missing } });
    const entry = account(h.app, `acct_${channel}`);
    entry.lastRun = { message: "synthetic failure" };
    h.app.notifications.enqueueResult(entry, "failed", "schedule");
    await h.app.notifications.flush();
    await h.app.notifications.tick();
    assert.equal(h.deliveries.length, 0, `${channel} incomplete configuration starts no HTTP`);
    assert.deepEqual(h.app.notifications.state.dedup, {});
    assert.deepEqual(h.app.notifications.state.sent, {});
    const disk = JSON.parse(fs.readFileSync(h.app.store.file, "utf8")).notifications;
    assert.deepEqual(disk.dedup, {});
    assert.deepEqual(disk.sent, {});

    const restarted = harness({ dataDir: h.dataDir, clock });
    const restored = restarted.app.store.account(entry.id);
    restarted.app.notifications.enqueueResult(restored, "failed", "schedule");
    await restarted.app.notifications.flush();
    await restarted.app.notifications.tick();
    assert.equal(restarted.deliveries.length, 0);
    await restarted.app.notifications.update({ channels: { [channel]: complete } });
    // HTTP actually starts but fails uncertainly: retain the durable receipts.
    restarted.mode.delivery = "throw";
    restarted.app.notifications.enqueueResult(restored, "failed", "schedule");
    await restarted.app.notifications.flush();
    await restarted.app.notifications.tick();
    assert.equal(restarted.deliveries.length, 2, `${channel} attempts the eligible alert and summary`);
    const again = harness({ dataDir: h.dataDir, clock });
    again.app.notifications.enqueueResult(again.app.store.account(entry.id), "failed", "schedule");
    await again.app.notifications.flush();
    await again.app.notifications.tick();
    assert.equal(again.deliveries.length, 0, `${channel} genuine attempts remain suppressed after restart`);
  }
});

test("2FA, CAPTCHA and nonrenewable credentials notify attention without changing errors", async () => {
  for (const scenario of ["2fa", "captcha", "expired"]) {
    const { app, deliveries, mode } = harness();
    await app.notifications.update(webhookOnly());
    const entry = account(app);
    app.store.setSecrets(entry, { accessToken: null });
    if (scenario !== "expired") {
      entry.authMode = "password";
      entry.username = "synthetic@example.test";
      app.store.setSecrets(entry, { password: "synthetic-password" });
      mode.captcha = scenario === "captcha";
    }
    await assert.rejects(app.engine.renew(entry.id), (error) => error.kind === "attention");
    await app.notifications.flush();
    assert.equal(deliveries.length, 1);
    assert.equal(deliveries[0].body.event, "attention");
    assert.equal(entry.attention, scenario === "expired" ? "令牌已失效且无法续期：请重新填写令牌，或改用账号密码方式" : entry.attention);
    const reason = entry.attention;
    const updated = await app.engine.checkin(entry.id, "schedule");
    assert.equal(updated.lastRun.result, "attention");
    if (scenario === "2fa") {
      assert.match(reason, /填写 2FA 密钥/);
      assert.equal(updated.lastRun.message, "该账号开启了两步验证：请输入验证码");
      assert.notEqual(updated.lastRun.message, reason, "initial and pending hints describe the same manual-code requirement");
    }
    await app.notifications.flush();
    assert.equal(deliveries.length, 1, "renew and check-in share account/reason deduplication");
    await assert.rejects(app.engine.renew(entry.id), (error) => error.kind === "attention");
    await app.notifications.flush();
    assert.equal(deliveries.length, 1, "re-entering the original challenge also remains suppressed");
  }
});

test("manual-code prompt aliases deduplicate without merging other attention reasons", async (t) => {
  let now = Date.parse("2026-12-08T12:00:00Z");
  const h = harness({ clock: () => now });
  await h.app.notifications.update(webhookOnly());
  const entry = account(h.app);
  let failure;
  t.mock.method(h.app.engine, "readStatus", async () => { throw failure; });
  const prompts = [
    "该账号开启了两步验证：填写 2FA 密钥可全自动登录，或输入一次验证码",
    "该账号开启了两步验证：请输入一次验证码",
    "该账号开启了两步验证：请输入验证码",
  ];
  const cases = [
    ...prompts.map((message) => ({ message, extra: { needCode: true }, count: 1 })),
    { message: "两步验证码错误", extra: { needCode: true }, count: 2 },
    { message: "两步验证码错误", extra: { needCode: true }, count: 2 },
    { message: "Turnstile 登录验证失败", extra: { needCode: true, needTurnstile: true, turnstileKind: "login" }, count: 3 },
    { message: "登录凭据已失效", extra: {}, count: 4 },
    { message: "两步验证已过期", extra: { needCode: true, code: "UPSTREAM_FACTOR_EXPIRED" }, count: 5 },
    { message: "两步验证服务拒绝请求", extra: { needCode: true, code: "UPSTREAM_FACTOR_REJECTED" }, count: 6 },
    { message: prompts[2], extra: {}, count: 7 },
  ];
  for (const { message, extra, count } of cases) {
    failure = new GatewayError("attention", message, extra);
    await assert.rejects(h.app.engine.status(entry.id), (error) => error === failure);
    await h.app.notifications.flush();
    assert.equal(h.deliveries.length, count, message);
    assert.equal(entry.attention, message, "notification classification never rewrites the original attention");
  }
  assert.equal(h.deliveries[0].body.message, prompts[0]);
  assert.equal(Object.hasOwn(h.deliveries[0].body, "dedupReason"), false);
  now += SIX_HOURS - 1;
  const restarted = harness({ dataDir: h.dataDir, clock: () => now });
  const restored = restarted.app.store.account(entry.id);
  restored.needCode = true;
  restarted.app.notifications.enqueueResult(restored, "attention", "renew", { message: prompts[2] });
  await restarted.app.notifications.flush();
  assert.equal(restarted.deliveries.length, 0, "stable receipts survive restart until six hours");
  now += 1;
  restarted.app.notifications.enqueueResult(restored, "attention", "renew", { message: prompts[1] });
  await restarted.app.notifications.flush();
  assert.equal(restarted.deliveries.length, 1, "the same manual-code reason becomes eligible at six hours");
});

test("legacy manual-code message receipts suppress every alias across restart", async () => {
  const prompts = [
    "该账号开启了两步验证：填写 2FA 密钥可全自动登录，或输入一次验证码",
    "该账号开启了两步验证：请输入一次验证码",
    "该账号开启了两步验证：请输入验证码",
  ];
  for (const previous of prompts) {
    let now = Date.parse("2026-12-08T12:00:00Z");
    const h = harness({ clock: () => now });
    await h.app.notifications.update(webhookOnly());
    const entry = account(h.app);
    entry.needCode = true;
    const key = createHash("sha256").update(JSON.stringify(["webhook", entry.id, previous])).digest("hex");
    await h.app.store.save({ notificationReceipt: { kind: "dedup", key, at: now } });
    now += SIX_HOURS - 1;
    const restarted = harness({ dataDir: h.dataDir, clock: () => now });
    const restored = restarted.app.store.account(entry.id);
    for (const message of prompts) restarted.app.notifications.enqueueResult(restored, "attention", "status", { message });
    await restarted.app.notifications.flush();
    assert.equal(restarted.deliveries.length, 0, "old message hashes keep all synonymous prompts suppressed");
    assert.equal(restarted.app.notifications.state.dedup[key], now - SIX_HOURS + 1, "existing receipts are retained, not rewritten");
    now += 1;
    restarted.app.notifications.enqueueResult(restored, "attention", "status", { message: prompts[1] });
    await restarted.app.notifications.flush();
    assert.equal(restarted.deliveries.length, 1);
    const again = harness({ dataDir: h.dataDir, clock: () => now });
    again.app.notifications.enqueueResult(again.app.store.account(entry.id), "attention", "status", { message: prompts[0] });
    await again.app.notifications.flush();
    assert.equal(again.deliveries.length, 0, "the new stable receipt suppresses all aliases after another restart");
  }
});

test("delivery failure is isolated, sanitized, and other enabled channels still send", async () => {
  const h = harness();
  await h.app.notifications.update(allChannels());
  h.mode.delivery = "throw";
  const api = await listen(h.app);
  try {
    let res = await api.call("POST", "/api/notifications/test", { channel: "telegram" });
    assert.equal(res.status, 200);
    assert.equal(res.data.ok, false);
    assertNoSecrets(res.data);
    h.mode.delivery = "reject";
    for (const channel of ["telegram", "bark"]) {
      res = await api.call("POST", "/api/notifications/test", { channel });
      assert.equal(res.data.ok, false);
      assertNoSecrets(res.data);
    }
    h.mode.delivery = "redirect";
    res = await api.call("POST", "/api/notifications/test", { channel: "webhook" });
    assert.equal(res.data.ok, false);
    const entry = account(h.app);
    assert.equal((await h.app.engine.checkin(entry.id)).lastRun.result, "failed");
    await h.app.notifications.flush();
    assert.equal(h.deliveries.length, 7, "every channel gets an attempt despite transport failures");
    assertNoSecrets((await api.call("GET", "/api/state")).data);
  } finally { await api.close(); }
});

test("daily summary keeps latest scheduled counts/reasons, waits for work and sends once", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-08T11:59:00Z") }); // 19:59 Shanghai
  const h = harness();
  await h.app.notifications.update({ ...webhookOnly(), events: {
    failure: false, attention: false, dailySummary: true, summaryTime: "20:00",
  } });
  const a = account(h.app, "acct_success");
  const b = account(h.app, "acct_already");
  const c = account(h.app, "acct_retry");
  const d = account(h.app, "acct_attention");
  h.mode.result = "success";
  await h.app.engine.checkin(a.id, "schedule");
  h.mode.result = "already";
  await h.app.engine.checkin(b.id, "schedule");
  h.mode.result = "failed";
  await h.app.engine.checkin(c.id, "schedule");
  h.mode.result = "success";
  await h.app.engine.checkin(c.id, "schedule");
  h.app.store.setSecrets(d, { accessToken: null });
  await h.app.engine.checkin(d.id, "schedule");
  // A manual failure must not overwrite the scheduled summary's successful result.
  h.mode.result = "failed";
  await h.app.engine.checkin(a.id, "manual");
  h.app.store.state.activity = []; // Summary is not derived from a truncated activity feed.
  await h.app.notifications.tick(Date.now());
  await h.app.notifications.flush();
  assert.equal(h.deliveries.length, 0);
  t.mock.timers.tick(60000);
  c.nextRunAt = new Date(Date.now() + 60000).toISOString();
  c.retry = 1;
  await h.app.notifications.tick(Date.now());
  assert.equal(h.deliveries.length, 0, "wait for today's scheduled retries");
  c.nextRunAt = null;
  c.retry = 0;
  h.app.scheduler.running.add(a.id);
  await h.app.notifications.tick(Date.now());
  assert.equal(h.deliveries.length, 0, "wait for a scheduled run in progress");
  h.app.scheduler.running.clear();
  // Scheduler must invoke the daily-summary hook after its existing check-in/sweep work.
  h.app.scheduler.lastSweep = Date.now();
  await h.app.scheduler.tick();
  await h.app.notifications.flush();
  assert.equal(h.deliveries.length, 1);
  const payload = h.deliveries[0].body;
  assert.equal(payload.event, "dailySummary");
  assert.deepEqual({ ...payload.summary, failures: [] }, { date: "2026-12-08", success: 2, already: 1, failed: 1, failures: [] });
  assert.equal(payload.summary.failures[0].accountId, d.id);
  assert.match(payload.summary.failures[0].reason, /无法续期/);
  assert.match(payload.message, /成功 2/);
  assert.match(payload.message, /已签 1/);
  assert.match(payload.message, /失败 1/);
  assert.match(payload.message, /无法续期/);
  await h.app.notifications.tick(Date.now());
  assert.equal(h.deliveries.length, 1);
  const restarted = harness({ dataDir: h.dataDir });
  await restarted.app.notifications.tick(Date.now());
  await restarted.app.notifications.flush();
  assert.equal(restarted.deliveries.length, 0, "no duplicate daily summary after restart");
});

test("nominal scheduled dates survive cross-midnight retries and restart", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-08T15:49:00Z") }); // 23:49 Shanghai
  t.mock.method(Math, "random", () => 0);
  const h = harness();
  await h.app.notifications.update({ ...webhookOnly(), events: {
    failure: false, attention: false, dailySummary: true, summaryTime: "23:59",
  } });
  const entry = account(h.app);
  entry.schedule.time = "23:55";
  await h.app.scheduler.reschedule(entry);
  assert.equal(entry.scheduleRunDate, "2026-12-08");
  t.mock.timers.setTime(Date.parse("2026-12-08T15:55:00Z"));
  h.app.scheduler.lastSweep = Date.now();
  await h.app.scheduler.tick();
  assert.equal(entry.retry, 1);
  assert.equal(entry.nextRunAt, "2026-12-08T16:00:00.000Z");
  assert.equal(entry.scheduleRunDate, "2026-12-08", "retry keeps the original plan date");
  t.mock.timers.setTime(Date.parse("2026-12-08T15:59:00Z"));
  await h.app.scheduler.tick();
  assert.equal(h.deliveries.length, 0, "summary waits for the prior-day retry");

  t.mock.timers.setTime(Date.parse("2026-12-08T16:01:00Z")); // December 9
  const restarted = harness({ dataDir: h.dataDir });
  const restored = restarted.app.store.account(entry.id);
  assert.equal(restored.scheduleRunDate, "2026-12-08");
  assert.equal(restored.retry, 1);
  // Retry once more after midnight, then restart again before its final success.
  restarted.app.scheduler.lastSweep = Date.now();
  await restarted.app.scheduler.tick();
  assert.equal(restored.retry, 2);
  assert.equal(restored.scheduleRunDate, "2026-12-08");
  assert.equal(restarted.deliveries.length, 0);
  t.mock.timers.setTime(Date.parse(restored.nextRunAt));
  const finished = harness({ dataDir: h.dataDir });
  finished.mode.result = "success";
  finished.app.scheduler.lastSweep = Date.now();
  await finished.app.scheduler.tick();
  const finalAccount = finished.app.store.account(entry.id);
  assert.equal(finalAccount.retry, 0);
  assert.equal(finalAccount.scheduleRunDate, "2026-12-09");
  assert.equal(finished.app.notifications.state.daily["2026-12-08"][entry.id].result, "success");
  assert.equal(finished.app.notifications.state.daily["2026-12-09"], undefined);
  assert.equal(finished.deliveries.length, 1);
  assert.deepEqual(finished.deliveries[0].body.summary, {
    date: "2026-12-08", success: 1, already: 0, failed: 0, failures: [],
  });
  await finished.app.notifications.tick();
  assert.equal(finished.deliveries.length, 1);
  const again = harness({ dataDir: h.dataDir });
  await again.app.notifications.tick();
  assert.equal(again.deliveries.length, 0, "prior-day summary receipt survives restart");
});

test("jitter beyond midnight retains its nominal date and the next evening", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-08T15:40:00Z") });
  t.mock.method(Math, "random", () => 0.5); // 30 of 0..60 minutes
  const h = harness();
  await h.app.notifications.update({ ...webhookOnly(), events: {
    failure: false, attention: false, dailySummary: true, summaryTime: "23:59",
  } });
  const entry = account(h.app);
  entry.schedule = { enabled: true, time: "23:50", jitter: 60 };
  await h.app.scheduler.reschedule(entry);
  assert.equal(entry.nextRunAt, "2026-12-08T16:20:00.000Z");
  assert.equal(entry.scheduleRunDate, "2026-12-08", "do not derive nominal date from jittered nextRunAt");
  assert.equal(typeof nextRunAt("23:50", "Asia/Shanghai", Date.now(), 60, () => 0.5), "number");
  t.mock.timers.setTime(Date.parse("2026-12-08T15:59:00Z"));
  await h.app.notifications.tick();
  assert.equal(h.deliveries.length, 0, "nominal-day jittered work still blocks its summary");
  const restarted = harness({ dataDir: h.dataDir });
  assert.equal(restarted.app.store.account(entry.id).scheduleRunDate, "2026-12-08");
  t.mock.timers.setTime(Date.parse("2026-12-08T16:20:01Z"));
  t.mock.method(Math, "random", () => 0);
  restarted.mode.result = "success";
  restarted.app.scheduler.lastSweep = Date.now();
  await restarted.app.scheduler.tick();
  const restored = restarted.app.store.account(entry.id);
  assert.equal(restored.nextRunAt, "2026-12-09T15:50:00.000Z", "base R14 keeps the next local evening eligible");
  assert.equal(restored.scheduleRunDate, "2026-12-09");
  assert.equal(restarted.deliveries.length, 1);
  assert.equal(restarted.deliveries[0].body.summary.date, "2026-12-08");
  assert.equal(restarted.deliveries[0].body.summary.success, 1);
  const again = harness({ dataDir: h.dataDir });
  await again.app.notifications.tick();
  assert.equal(again.deliveries.length, 0);
  restored.schedule.enabled = false;
  await restarted.app.scheduler.reschedule(restored);
  assert.equal(restored.nextRunAt, null);
  assert.equal(restored.scheduleRunDate, null);
});

test("scheduled engine entry snapshots the date before an async reschedule", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-08T16:10:00Z") });
  const h = harness();
  const entry = account(h.app);
  entry.scheduleRunDate = "2026-12-08";
  h.mode.result = "success";
  const readStatus = h.app.engine.readStatus.bind(h.app.engine);
  t.mock.method(h.app.engine, "readStatus", async (...args) => {
    entry.scheduleRunDate = "2026-12-09";
    return readStatus(...args);
  });
  // Change the live plan before the exclusive callback starts, then again
  // inside upstream work; neither mutation may relabel this occurrence.
  const scheduled = h.app.engine.checkin(entry.id, "schedule");
  entry.scheduleRunDate = "2026-12-10";
  await scheduled;
  assert.equal(h.app.notifications.state.daily["2026-12-08"][entry.id].result, "success");
  assert.equal(h.app.notifications.state.daily["2026-12-09"], undefined);
  await h.app.notifications.flush();
});

test("a timezone reschedule cannot publish a still-running prior occurrence", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-08T15:49:00Z") });
  const h = harness();
  await h.app.notifications.update({ ...webhookOnly(), events: {
    failure: false, attention: false, dailySummary: true, summaryTime: "23:59",
  } });
  const entry = account(h.app);
  entry.schedule.time = "23:50";
  await h.app.scheduler.reschedule(entry);
  t.mock.timers.setTime(Date.parse("2026-12-08T15:50:00Z"));
  h.app.scheduler.lastSweep = Date.now();
  await h.app.scheduler.tick();
  assert.equal(entry.retry, 1);
  assert.equal(h.app.notifications.state.daily["2026-12-08"][entry.id].result, "failed");

  let release;
  let started;
  const gate = new Promise((resolve) => { release = resolve; });
  const upstreamStarted = new Promise((resolve) => { started = resolve; });
  const fetchImpl = h.app.engine.fetchImpl;
  t.mock.method(h.app.engine, "fetchImpl", async (...args) => {
    started();
    await gate;
    return fetchImpl(...args);
  });
  const capturedDates = [];
  const capture = h.app.notifications.captureResult.bind(h.app.notifications);
  t.mock.method(h.app.notifications, "captureResult", (...args) => {
    capturedDates.push(args[3].scheduleRunDate);
    return capture(...args);
  });
  const api = await listen(h.app);
  h.mode.result = "success";
  t.mock.timers.setTime(Date.parse(entry.nextRunAt));
  const running = h.app.scheduler.tick();
  try {
    await upstreamStarted;
    assert.equal(h.app.engine.isBusy(entry.id), true);
    assert.equal(h.app.scheduler.running.has(entry.id), true);
    assert.equal(h.app.scheduler.runningDates.get(entry.id), "2026-12-08");
    const changed = await api.call("PUT", "/api/settings", { timezone: "Pacific/Auckland" });
    assert.equal(changed.status, 200);
    await h.app.store.writing;
    assert.equal(entry.scheduleRunDate, "2026-12-09", "actual timezone route replaces the live plan");
    assert.equal(entry.retry, 0);
    assert.equal(h.app.scheduler.runningDates.get(entry.id), "2026-12-08", "active occurrence is not relabeled");
    await h.app.notifications.tick();
    assert.equal(h.deliveries.length, 0, "do not reserve yesterday's summary before its retry completes");
    assert.deepEqual(h.app.notifications.state.sent, {});
  } finally {
    release();
    await running;
    await api.close();
  }
  assert.deepEqual(capturedDates, ["2026-12-08"]);
  assert.equal(h.app.scheduler.runningDates.has(entry.id), false);
  assert.equal(h.app.notifications.state.daily["2026-12-08"][entry.id].result, "success");
  assert.equal(h.app.notifications.state.daily["2026-12-09"], undefined);
  assert.equal(h.deliveries.length, 1);
  assert.deepEqual(h.deliveries[0].body.summary, {
    date: "2026-12-08", success: 1, already: 0, failed: 0, failures: [],
  });
  await h.app.notifications.tick();
  const restarted = harness({ dataDir: h.dataDir });
  await restarted.app.notifications.tick();
  assert.equal(h.deliveries.length, 1);
  assert.equal(restarted.deliveries.length, 0, "only the completed occurrence is summarized, once across restart");
});

test("prior-day summaries ignore unrelated next-day work but wait on their occurrence", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-08T16:10:00Z") });
  const h = harness();
  await h.app.notifications.update({ ...webhookOnly(), events: { dailySummary: true, summaryTime: "23:59" } });
  const entry = account(h.app);
  entry.scheduleRunDate = "2026-12-08";
  h.app.notifications.enqueueResult(entry, "success", "schedule");
  await h.app.notifications.flush();
  entry.nextRunAt = new Date(Date.now() + 60000).toISOString();
  await h.app.notifications.tick();
  assert.equal(h.deliveries.length, 0);
  entry.scheduleRunDate = "2026-12-09";
  entry.retry = 1;
  entry.nextRunAt = new Date().toISOString();
  h.mode.result = "success";
  let release;
  let started;
  const gate = new Promise((resolve) => { release = resolve; });
  const upstreamStarted = new Promise((resolve) => { started = resolve; });
  const fetchImpl = h.app.engine.fetchImpl;
  t.mock.method(h.app.engine, "fetchImpl", async (...args) => {
    started();
    await gate;
    return fetchImpl(...args);
  });
  h.app.scheduler.lastSweep = Date.now();
  const running = h.app.scheduler.tick();
  try {
    await upstreamStarted;
    assert.equal(h.app.engine.isBusy(entry.id), true);
    assert.equal(h.app.scheduler.runningDates.get(entry.id), "2026-12-09");
    await h.app.notifications.tick();
    assert.equal(h.deliveries.length, 1, "actual next-day busy/retry work does not hold yesterday");
    assert.equal(h.deliveries[0].body.summary.date, "2026-12-08");
  } finally { release(); await running; }
  assert.equal(h.app.notifications.state.daily["2026-12-09"][entry.id].result, "success");
  assert.equal(h.deliveries.length, 1, "the next-day result waits for its own summary time");
});

test("notification metadata preserves the base DST and overlapping-tick rules", async (t) => {
  assert.equal(zonedToUtc({ year: 2027, month: 3, day: 14, hour: 2, minute: 30 }, "America/New_York"),
    Date.parse("2027-03-14T07:30:00Z"));
  assert.equal(zonedToUtc({ year: 2027, month: 3, day: 14, hour: 3, minute: 30 }, "America/New_York"),
    Date.parse("2027-03-14T07:30:00Z"));
  assert.equal(zonedToUtc({ year: 2024, month: 10, day: 6, hour: 2, minute: 15 }, "Australia/Lord_Howe"),
    Date.parse("2024-10-05T15:45:00Z"));
  const first = nextRunAt("01:30", "America/New_York", Date.parse("2027-11-07T04:00:00Z"));
  assert.equal(first, Date.parse("2027-11-07T05:30:00Z"));
  assert.equal(nextRunAt("01:30", "America/New_York", first), Date.parse("2027-11-08T06:30:00Z"));
  assert.equal(nextRunAt("invalid", "UTC"), null);

  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-08T00:00:01Z") });
  const accounts = ["first", "second"].map((id) => ({ id, nextRunAt: "2026-12-08T00:00:00Z",
    scheduleRunDate: "2026-12-08", schedule: { enabled: true, time: "08:00", jitter: 0 } }));
  const runs = [];
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const scheduler = new Scheduler({
    engine: { checkin: async (id) => {
      runs.push(id);
      if (id === "first") await gate;
      return { lastRun: { result: "success" } };
    }, sweep: async () => {} },
    store: { accounts, settings: { timezone: "Asia/Shanghai" }, save: async () => {} },
    config: { renewIntervalMinutes: 10 }, log: quiet,
  });
  scheduler.lastSweep = Date.now();
  const pending = scheduler.tick();
  try { await scheduler.tick(); }
  finally { release(); await pending; }
  assert.deepEqual(runs, ["first", "second"]);
  assert.equal(scheduler.runningDates.size, 0);
  for (const item of accounts) {
    assert.equal(item.nextRunAt, "2026-12-09T00:00:00.000Z");
    assert.equal(item.scheduleRunDate, "2026-12-09");
  }
});

test("failed config commits never activate and concurrent updates preserve receipts", async (t) => {
  const h = harness();
  await h.app.notifications.update(webhookOnly());
  const live = h.app.notifications.state;
  const original = h.app.store.save.bind(h.app.store);
  let fail = true;
  t.mock.method(h.app.store, "save", async (options) => {
    if (options?.notificationConfig && fail) {
      fail = false;
      const error = new Error("synthetic storage failure");
      error.code = "STORE_WRITE_FAILED";
      throw error;
    }
    return original(options);
  });
  const rejected = h.app.notifications.update({ channels: { webhook: { url: "https://rejected.example.test/hook", enabled: false } } });
  const accepted = h.app.notifications.update({ events: { summaryTime: "21:30" } });
  await assert.rejects(rejected, { code: "STORE_WRITE_FAILED" });
  await accepted;
  assert.equal(h.app.notifications.view().channels.webhook.enabled, true);
  assert.equal(h.app.notifications.view().events.summaryTime, "21:30");
  await h.app.notifications.test("webhook");
  assert.equal(h.deliveries[0].url, WEBHOOK);
  assert.equal(h.app.notifications.state, live);
  assert.equal(h.app.store.state.notifications, live);
  await h.app.store.save();
  const reloaded = harness({ dataDir: h.dataDir });
  await reloaded.app.notifications.test("webhook");
  assert.equal(reloaded.deliveries[0].url, WEBHOOK, "unrelated save/restart cannot revive rejected destination");

  // A regular save queued before a config commit executes against current state.
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  h.app.store.writing = h.app.store.writing.then(() => gate);
  const ordinary = original();
  const first = h.app.notifications.update({ channels: { telegram: { botToken: TOKEN, chatId: CHAT } } });
  const second = h.app.notifications.update({ channels: { bark: { serverUrl: "https://bark.example.test", deviceKey: DEVICE } } });
  live.dedup.synthetic = 123;
  live.daily["2026-12-08"] = { acct_saved: { result: "success", reason: "", label: "saved", at: 123 } };
  live.sent["webhook:2026-12-08"] = 456;
  release();
  await Promise.all([ordinary, first, second]);
  const state = JSON.parse(fs.readFileSync(h.app.store.file, "utf8")).notifications;
  assert.equal(state.dedup.synthetic, 123);
  assert.equal(state.sent["webhook:2026-12-08"], 456);
  assert.equal(state.daily["2026-12-08"].acct_saved.result, "success");
  assert.equal(h.app.notifications.view().channels.telegram.hasBotToken, true);
  assert.equal(h.app.notifications.view().channels.bark.hasDeviceKey, true);
  assert.equal(h.app.notifications.state, live);
});

test("Store config candidate is detached and rename failure leaves committed state", async (t) => {
  const h = harness();
  await h.app.notifications.update(webhookOnly());
  const previous = JSON.stringify(h.app.notifications.view());
  const rename = fs.renameSync;
  let failed = false;
  t.mock.method(fs, "renameSync", (...args) => {
    if (!failed && args[1] === h.app.store.file) {
      failed = true;
      throw Object.assign(new Error("synthetic disk failure"), { code: "EIO" });
    }
    return rename(...args);
  });
  await assert.rejects(h.app.notifications.update({ channels: { webhook: { enabled: false } } }), { code: "STORE_WRITE_FAILED" });
  assert.equal(JSON.stringify(h.app.notifications.view()), previous);
  await h.app.store.save();
  assert.equal(harness({ dataDir: h.dataDir }).app.notifications.view().channels.webhook.enabled, true);

  let release;
  h.app.store.writing = new Promise((resolve) => { release = resolve; });
  const candidate = structuredClone({ channels: h.app.notifications.state.channels, events: h.app.notifications.state.events });
  candidate.events.summaryTime = "22:00";
  const commit = h.app.store.save({ notificationConfig: candidate });
  candidate.events.summaryTime = "23:00";
  const ordinary = h.app.store.save();
  release();
  await Promise.all([commit, ordinary]);
  assert.equal(h.app.notifications.view().events.summaryTime, "22:00");
  assert.equal(harness({ dataDir: h.dataDir }).app.notifications.view().events.summaryTime, "22:00");
});

test("failed durable alert reservation sends nothing and remains eligible after restart", async (t) => {
  const h = harness();
  await h.app.notifications.update(webhookOnly());
  const entry = account(h.app);
  entry.lastRun = { message: "synthetic failure" };
  const original = h.app.store.save.bind(h.app.store);
  let fail = true;
  t.mock.method(h.app.store, "save", async (options) => {
    if (options?.notificationReceipt && fail) {
      fail = false;
      throw Object.assign(new Error("synthetic disk failure"), { code: "STORE_WRITE_FAILED" });
    }
    return original(options);
  });
  h.app.notifications.enqueueResult(entry, "failed");
  await h.app.notifications.flush();
  assert.equal(h.deliveries.length, 0);
  assert.deepEqual(h.app.notifications.state.dedup, {});
  await h.app.store.save();
  const restarted = harness({ dataDir: h.dataDir });
  restarted.mode.delivery = "throw";
  const restored = restarted.app.store.account(entry.id);
  restarted.app.notifications.enqueueResult(restored, "failed");
  restarted.app.notifications.enqueueResult(restored, "failed");
  await restarted.app.notifications.flush();
  assert.equal(restarted.deliveries.length, 1, "concurrent same reason gets one actual attempt");
  const again = harness({ dataDir: h.dataDir });
  again.app.notifications.enqueueResult(again.app.store.account(entry.id), "failed");
  await again.app.notifications.flush();
  assert.equal(again.deliveries.length, 0, "a network failure retains its durable suppression");
});

test("failed daily reservation remains eligible and config commits retain receipts", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-08T12:00:00Z") });
  const h = harness();
  await h.app.notifications.update({ ...webhookOnly(), events: { failure: false, dailySummary: true, summaryTime: "20:00" } });
  const entry = account(h.app);
  h.app.notifications.enqueueResult(entry, "success", "schedule");
  await h.app.notifications.flush();
  const rename = fs.renameSync;
  let fail = true;
  t.mock.method(fs, "renameSync", (...args) => {
    if (args[1] === h.app.store.file && fail) {
      fail = false;
      throw Object.assign(new Error("synthetic disk failure"), { code: "EIO" });
    }
    return rename(...args);
  });
  await h.app.notifications.tick();
  assert.equal(h.deliveries.length, 0);
  assert.deepEqual(h.app.notifications.state.sent, {});
  await h.app.store.save();
  const restarted = harness({ dataDir: h.dataDir });
  await Promise.all([
    restarted.app.notifications.tick(),
    restarted.app.notifications.update({ events: { attention: false } }),
  ]);
  assert.equal(restarted.deliveries.length, 1);
  assert.equal(restarted.app.notifications.state.sent["webhook:2026-12-08"], Date.now());
  assert.equal(restarted.app.notifications.view().events.attention, false);
  assert.equal(restarted.app.notifications.state.daily["2026-12-08"][entry.id].result, "success");
  const again = harness({ dataDir: h.dataDir });
  await again.app.notifications.tick();
  assert.equal(again.deliveries.length, 0);
});

test("scheduled outcomes persist before a blocked notification transport can drain", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-08T12:00:00Z") });
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const h = harness({ deliveryGate: gate });
  try {
    await h.app.notifications.update({ ...webhookOnly(), events: { dailySummary: true, summaryTime: "20:00" } });
    const a = account(h.app, "acct_blocking");
    const b = account(h.app, "acct_completed");
    await h.app.engine.checkin(a.id, "schedule");
    for (let turn = 0; !h.deliveries.length && turn < 10; turn += 1) await Promise.resolve();
    assert.equal(h.deliveries.length, 1);
    h.mode.result = "success";
    const finished = await h.app.engine.checkin(b.id, "schedule");
    assert.equal(finished, b, "channel HTTP never becomes part of check-in completion");
    assert.equal(finished.lastRun.result, "success");
    // The account's own completed save includes the daily record: no flush or
    // shutdown-only extra save is needed to survive restart.
    const disk = JSON.parse(fs.readFileSync(h.app.store.file, "utf8"));
    assert.equal(disk.notifications.daily["2026-12-08"][b.id].result, "success");
    const restarted = harness({ dataDir: h.dataDir });
    await restarted.app.notifications.tick();
    assert.equal(restarted.deliveries.length, 1);
    assert.equal(restarted.deliveries[0].body.summary.success, 1);
    assert.equal(restarted.deliveries[0].body.summary.failed, 1);
    assert.equal(h.deliveries.length, 1, "original transport is still blocked");
  } finally { release(); await h.app.notifications.flush(); }
});

test("Store daily candidates are detached and merge with concurrent notification commits", async () => {
  const h = harness({ clock: () => Date.parse("2026-12-08T12:00:00Z") });
  await h.app.notifications.update(webhookOnly());
  const a = account(h.app, "acct_first");
  const b = account(h.app, "acct_second");
  a.scheduleRunDate = b.scheduleRunDate = "2026-12-08";
  await h.app.store.save({ notificationDaily: h.app.notifications.captureResult(a, "already", "schedule").daily });
  const live = h.app.notifications.state;
  const dailyMap = live.daily;
  const sent = live.sent;
  const first = h.app.notifications.captureResult(a, "success", "schedule").daily;
  const second = h.app.notifications.captureResult(b, "failed", "schedule", { message: "synthetic reason" }).daily;
  assert.equal(live.daily["2026-12-08"][a.id].result, "already", "capture alone never publishes a candidate");
  assert.equal(live.daily["2026-12-08"][b.id], undefined);

  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  h.app.store.writing = h.app.store.writing.then(() => gate);
  const config = structuredClone({ channels: live.channels, events: live.events });
  config.events.summaryTime = "22:30";
  const writes = [
    h.app.store.save(),
    h.app.store.save({ notificationDaily: first }),
    h.app.store.save({ notificationConfig: config }),
    h.app.store.save({ notificationReceipt: { kind: "sent", key: "webhook:2026-12-07", at: 123 } }),
    h.app.store.save({ notificationDaily: second }),
    h.app.store.save(),
  ];
  first.record.result = "failed";
  second.record.reason = "mutated after submission";
  live.daily["2026-12-07"] = { retained: { result: "success", reason: "", label: "retained", at: 123 } };
  live.dedup.retained = 456;
  assert.equal(live.daily["2026-12-08"][a.id].result, "already");
  assert.equal(live.daily["2026-12-08"][b.id], undefined);
  assert.equal(live.events.summaryTime, "20:00");
  try { release(); await Promise.all(writes); }
  finally { release(); }
  assert.equal(h.app.notifications.state, live);
  assert.equal(h.app.store.state.notifications, live);
  assert.equal(live.daily, dailyMap);
  assert.equal(live.sent, sent);
  const disk = JSON.parse(fs.readFileSync(h.app.store.file, "utf8")).notifications;
  assert.equal(disk.daily["2026-12-08"][a.id].result, "success");
  assert.equal(disk.daily["2026-12-08"][b.id].reason, "synthetic reason");
  assert.equal(disk.daily["2026-12-07"].retained.result, "success");
  assert.equal(disk.dedup.retained, 456);
  assert.equal(disk.sent["webhook:2026-12-07"], 123);
  assert.equal(disk.events.summaryTime, "22:30");
  assert.deepEqual(live.daily, disk.daily);
});

test("failed daily captures cannot leak through an unrelated save, reload or summary tick", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-08T16:10:00Z") });
  for (const previousResult of [null, "already"]) {
    const h = harness();
    await h.app.notifications.update({ ...webhookOnly(), events: {
      failure: false, attention: false, dailySummary: true, summaryTime: "23:59",
    } });
    const entry = account(h.app);
    entry.scheduleRunDate = "2026-12-08";
    if (previousResult) {
      h.mode.result = previousResult;
      await h.app.engine.checkin(entry.id, "schedule");
      await h.app.notifications.flush();
    } else await h.app.store.save();
    // An explicit status refresh can discover a new eligible upstream round
    // without replacing the prior scheduled aggregate being protected here.
    h.mode.result = "success";
    await h.app.engine.status(entry.id);
    assert.equal(entry.status.checkedIn, false);
    const previousDaily = structuredClone(h.app.notifications.state.daily);
    const before = fs.readFileSync(h.app.store.file, "utf8");
    const rename = fs.renameSync;
    let failed = false;
    let pending;
    let dailyAtRename;
    const renameMock = t.mock.method(fs, "renameSync", (...args) => {
      if (!failed && args[1] === h.app.store.file) {
        failed = true;
        pending = JSON.parse(fs.readFileSync(args[0], "utf8"));
        dailyAtRename = structuredClone(h.app.notifications.state.daily);
        throw Object.assign(new Error("synthetic disk failure"), { code: "EIO" });
      }
      return rename(...args);
    });
    const readStatus = h.app.engine.readStatus.bind(h.app.engine);
    const statusMock = t.mock.method(h.app.engine, "readStatus", async (account, ctx, adapter) => {
      const status = await readStatus(account, ctx, adapter);
      ctx.session.accessToken = "synthetic-rotated-credential";
      return status;
    });
    try {
      await assert.rejects(h.app.engine.checkin(entry.id, "schedule"), { code: "STORE_WRITE_FAILED" });
    } finally {
      renameMock.mock.restore();
      statusMock.mock.restore();
    }
    assert.equal(failed, true);
    assert.equal(pending.notifications.daily["2026-12-08"][entry.id].result, "success");
    assert.deepEqual(dailyAtRename, previousDaily, "candidate is not live even during rename");
    await h.app.notifications.flush();
    assert.equal(h.deliveries.length, 0);
    assert.deepEqual(h.app.notifications.state.daily, previousDaily);
    assert.equal(fs.readFileSync(h.app.store.file, "utf8"), before, "failed replacement leaves the disk unchanged");
    assert.equal(entry.lastRun.result, "success", "keep the base Engine's existing live result semantics");
    assert.equal(h.app.store.secrets(entry).accessToken, "synthetic-rotated-credential");
    h.app.scheduler.reschedule(entry, { save: false });
    h.app.store.site(entry.siteId).name = "unrelated site edit";
    await h.app.store.save();
    const reloaded = harness({ dataDir: h.dataDir });
    assert.deepEqual(reloaded.app.notifications.state.daily, previousDaily, "later saves cannot revive a rejected aggregate");
    const restored = reloaded.app.store.account(entry.id);
    assert.equal(restored.lastRun.result, "success", "a later successful save may persist the prior live account result");
    assert.equal(reloaded.app.store.secrets(restored).accessToken, "synthetic-rotated-credential", "never roll back rotated grants");
    assert.equal(restored.history[0].kind, "checkin");
    await reloaded.app.notifications.tick();
    assert.equal(reloaded.deliveries.length, previousResult ? 1 : 0);
    if (previousResult) assert.deepEqual(reloaded.deliveries[0].body.summary, {
      date: "2026-12-08", success: 0, already: 1, failed: 0, failures: [],
    });
    const again = harness({ dataDir: h.dataDir });
    await again.app.notifications.tick();
    assert.equal(again.deliveries.length, 0, "no failed capture is published by summary ticks or restart");
    assert.deepEqual(again.app.notifications.state.daily, previousDaily);
  }
});

test("outcome capture precedes the account save without hiding save failure", async (t) => {
  const h = harness({ clock: () => Date.parse("2026-12-08T12:00:00Z") });
  await h.app.notifications.update(webhookOnly());
  const entry = account(h.app);
  h.mode.result = "success";
  const order = [];
  const capture = h.app.notifications.captureResult.bind(h.app.notifications);
  t.mock.method(h.app.notifications, "captureResult", (...args) => {
    order.push("capture");
    return capture(...args);
  });
  t.mock.method(h.app.notifications, "enqueueResult", () => { order.push("enqueue"); });
  t.mock.method(h.app.store, "save", async (options) => {
    order.push("save");
    assert.equal(options.notificationDaily.date, "2026-12-08");
    assert.equal(options.notificationDaily.accountId, entry.id);
    assert.equal(options.notificationDaily.record.result, "success");
    assert.equal(h.app.notifications.state.daily["2026-12-08"], undefined, "capture is detached until a successful save");
    throw Object.assign(new Error("synthetic disk failure"), { code: "STORE_WRITE_FAILED" });
  });
  await assert.rejects(h.app.engine.checkin(entry.id, "schedule"), { code: "STORE_WRITE_FAILED" });
  assert.deepEqual(order, ["capture", "save"], "failed account save never enqueues delivery or returns success");
  assert.equal(h.deliveries.length, 0);
  const disk = JSON.parse(fs.readFileSync(h.app.store.file, "utf8"));
  assert.equal(disk.notifications.daily["2026-12-08"], undefined);
});
