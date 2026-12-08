import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createApp } from "../server/index.js";

const WEBHOOK = "https://notifications.example.test/receive";
const SITE_ID = "ephemeral-notification-site";
const SECRETS = {
  password: "synthetic-password",
  wrongCode: "WRONG-CODE",
  correctCode: "ABCD-EF12",
  firstTurnstile: "旧验证",
  secondTurnstile: "fresh-factor-answer",
  flow: "ephemeral-flow",
  issuedAccess: "first-issued-grant",
  finalAccess: "final-issued-grant",
  session: "ephemeral-session",
  header: "synthetic-header-value",
};

const json = (status, body, headers = {}) => new Response(JSON.stringify(body), {
  status,
  headers: { "Content-Type": "application/json", ...headers },
});

function siteFetch(state) {
  return async (input, init = {}) => {
    const url = new URL(input);
    const body = init.body ? JSON.parse(init.body) : {};
    if (url.hostname === "notifications.example.test") {
      state.receivers.push({ url: url.href, body });
      return json(200, { ok: true });
    }
    const headers = new Headers(init.headers);
    const request = { route: `${init.method || "GET"} ${url.pathname}`, body,
      turnstile: url.searchParams.get("turnstile"), cookie: headers.get("cookie") };
    state.requests.push(request);
    if (url.hostname !== "ephemeral-upstream.example.invalid") {
      state.unexpected.push(request);
      return json(404, { message: "unexpected host" });
    }
    if (request.route === "GET /api/user/login/encryption-key") return json(404, { success: false });
    if (request.route === "POST /api/user/login") {
      state.logins += 1;
      return json(200, { success: true, data: {
        require_verification: true, flow_token: SECRETS.flow, access_token: SECRETS.issuedAccess,
        methods: [{ method: "2fa", available: true }],
      } }, { "Set-Cookie": `session=${SECRETS.session}; Path=/; HttpOnly`, Authorization: `Bearer ${SECRETS.header}` });
    }
    if (request.route === "POST /api/user/login/verify") {
      state.verifications.push(request);
      if (body.flow_token !== SECRETS.flow || !request.cookie?.includes(`session=${SECRETS.session}`)) {
        return json(400, { success: false, message: "missing bound challenge" });
      }
      if (body.code === SECRETS.wrongCode) {
        return json(400, { success: false,
          message: `verification rejected: ${[SECRETS.password, SECRETS.firstTurnstile, body.code,
            SECRETS.flow, SECRETS.issuedAccess, SECRETS.session, SECRETS.header].join(" | ")}; contact support`,
        });
      }
      if (body.code !== SECRETS.correctCode || request.turnstile !== SECRETS.secondTurnstile) {
        return json(400, { success: false, message: "验证码错误" });
      }
      return json(200, { success: true, data: {
        access_token: SECRETS.finalAccess, user: { id: 7, username: "ephemeral-user" },
      } });
    }
    const authenticated = request.cookie?.includes(`session=${SECRETS.session}`)
      && headers.get("authorization") === `Bearer ${SECRETS.finalAccess}` && headers.get("new-api-user") === "7";
    if (request.route === "GET /api/user/self") return authenticated
      ? json(200, { success: true, data: { id: 7, username: "ephemeral-user", quota: 0 } })
      : json(401, { success: false, message: "未登录" });
    if (request.route === "GET /api/user/checkin") return authenticated
      ? json(200, { success: true, data: { enabled: true, stats: {
        checked_in_today: state.checkins > 0,
        records: state.checkins ? [{ checkin_date: "2026-12-08", quota_awarded: 0 }] : [],
      } } }) : json(401, { success: false, message: "未登录" });
    if (request.route === "POST /api/user/checkin") {
      if (!authenticated) return json(401, { success: false, message: "未登录" });
      state.checkins += 1;
      return json(200, { success: true, data: { quota_awarded: 0 } });
    }
    state.unexpected.push(request);
    return json(404, { message: "unexpected synthetic route" });
  };
}

async function listen(app) {
  await new Promise((resolve) => app.server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  let cookie = "";
  return {
    call: async (route, body) => {
      const response = await fetch(base + route, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}) },
        body: JSON.stringify(body),
      });
      const setCookie = response.headers.getSetCookie()[0];
      if (setCookie) cookie = setCookie.split(";")[0];
      return { status: response.status, data: await response.json(), cookie };
    },
    close: () => new Promise((resolve) => app.server.close(resolve)),
  };
}

test("ephemeral preview and checkin-once never enter notification persistence or delivery", async (t) => {
  const state = { receivers: [], requests: [], unexpected: [], verifications: [], logins: 0, checkins: 0 };
  const logs = [];
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "gc-notification-parity-"));
  const app = createApp({
    config: {
      dataDir,
      webDir: path.join(dataDir, "web"),
      adminPassword: "",
      secretKey: "",
      timezone: "UTC",
      renewAheadMinutes: 30,
      requestTimeoutMs: 3000,
    },
    fetchImpl: siteFetch(state),
    log: { log: (...args) => logs.push(args), warn: (...args) => logs.push(args), error: (...args) => logs.push(args) },
  });
  const site = {
    id: SITE_ID,
    gateway: "newapi",
    name: "Ephemeral notification site",
    baseUrl: "https://ephemeral-upstream.example.invalid",
    info: { checkin: { variant: "user" }, original: "must-remain" },
  };
  const saved = { id: "saved-unrelated", siteId: SITE_ID, authMode: "token", secrets: {},
    history: [{ kind: "checkin", ok: true, message: "existing history" }] };
  app.store.sites.push(site);
  app.store.accounts.push(saved);
  app.store.setSecrets(saved, { accessToken: "saved-unrelated-access" });
  app.store.state.activity.push({ id: "existing-activity", accountId: saved.id, message: "existing activity" });
  const savedPending = { type: "flow", token: "saved-unrelated-flow", expiresAt: Date.now() + 300000 };
  app.engine.pending.set(saved.id, savedPending);
  await app.notifications.update({
    channels: { webhook: { enabled: true, url: WEBHOOK } },
    events: { failure: true, attention: true, dailySummary: true, summaryTime: "23:59" },
  });
  const notifications = app.store.state.notifications;
  const { daily, sent, dedup } = notifications;
  daily["2026-12-07"] = { [saved.id]: { result: "success", reason: "", label: "existing daily", at: 1 } };
  sent["webhook:2026-12-07"] = 1;
  dedup["existing-reason"] = 1;
  await app.store.save();
  const before = fs.readFileSync(app.store.file, "utf8");
  const baseline = structuredClone(app.store.state);
  const accounts = app.store.accounts;
  const activity = app.store.state.activity;
  const globalPending = app.engine.pending;
  const pendingBefore = structuredClone([...globalPending]);
  const siteInfo = site.info;
  const contexts = [];
  let clears = 0;
  const originalContext = app.engine.context.bind(app.engine);
  t.mock.method(app.engine, "context", (...args) => {
    const context = originalContext(...args);
    contexts.push(context);
    const clear = context.clearSecrets;
    context.clearSecrets = () => { clears += 1; clear(); };
    return context;
  });
  let saves = 0;
  const originalSave = app.store.save.bind(app.store);
  t.mock.method(app.store, "save", (...args) => { saves += 1; return originalSave(...args); });
  let records = 0;
  const originalRecord = app.store.record.bind(app.store);
  t.mock.method(app.store, "record", (...args) => { records += 1; return originalRecord(...args); });
  let enqueues = 0;
  const originalEnqueue = app.notifications.enqueueResult.bind(app.notifications);
  t.mock.method(app.notifications, "enqueueResult", (...args) => { enqueues += 1; return originalEnqueue(...args); });
  const http = await listen(app);
  t.after(async () => { await http.close(); });
  const assertUnchanged = async () => {
    await app.notifications.flush();
    await app.store.writing;
    assert.equal(saves, 0, "ephemeral operations never write through the real Store.save");
    assert.equal(records, 0, "ephemeral notes never enter saved history or activity");
    assert.equal(enqueues, 0);
    assert.equal(state.receivers.length, 0);
    assert.equal(app.store.state.notifications, notifications);
    assert.equal(notifications.daily, daily);
    assert.equal(notifications.sent, sent);
    assert.equal(notifications.dedup, dedup);
    assert.deepEqual(notifications, baseline.notifications);
    assert.deepEqual(daily, baseline.notifications.daily);
    assert.deepEqual(sent, baseline.notifications.sent);
    assert.deepEqual(dedup, baseline.notifications.dedup);
    assert.equal(app.store.accounts, accounts);
    assert.equal(app.store.account(saved.id), saved);
    assert.deepEqual(app.store.accounts, baseline.accounts);
    assert.equal(app.store.state.activity, activity);
    assert.deepEqual(activity, baseline.activity);
    assert.equal(app.engine.pending, globalPending);
    assert.equal(globalPending.get(saved.id), savedPending);
    assert.deepEqual([...globalPending], pendingBefore);
    assert.equal(site.info, siteInfo);
    assert.deepEqual(site.info, baseline.sites[0].info);
    assert.deepEqual(app.store.state, baseline);
    const disk = fs.readFileSync(app.store.file, "utf8");
    assert.equal(disk, before);
    assert.deepEqual(JSON.parse(disk).notifications, baseline.notifications);
  };

  const credentials = { siteId: SITE_ID, authMode: "password", username: "ephemeral-user", password: SECRETS.password };
  const first = await http.call("/api/accounts/preview", {
    ...credentials, code: SECRETS.wrongCode, turnstile: SECRETS.firstTurnstile,
  });
  assert.equal(first.status, 200, JSON.stringify(first.data));
  assert.equal(first.data.ok, false);
  assert.equal(first.data.needCode, true);
  assert.match(first.data.message, /verification rejected/);
  assert.match(first.data.message, /已隐藏/);
  assert.match(first.cookie, /^gc_ephemeral=/);
  assert.equal(contexts.length, 1);
  const retainedContext = contexts[0];
  assert.notEqual(retainedContext.site, site, "ephemeral work uses detached site metadata");
  assert.equal(retainedContext.hasPending(), true);
  assert.equal(retainedContext.creds.turnstile, "");
  assert.equal(clears, 0, "a caller-bound retry retains its secret accumulator");
  assert.notEqual(retainedContext.safeMessage(SECRETS.firstTurnstile), SECRETS.firstTurnstile);
  await assertUnchanged();

  const second = await http.call("/api/accounts/checkin-once", {
    ...credentials, code: SECRETS.correctCode, turnstile: SECRETS.secondTurnstile,
  });
  assert.equal(second.status, 200, JSON.stringify(second.data));
  assert.equal(second.data.ok, true, second.data.message);
  assert.equal(second.data.status.checkedIn, true);
  assert.equal(second.cookie, first.cookie, "preview and checkin-once keep the same browser binding");
  assert.equal(contexts.length, 1, "continuation reuses the same ephemeral operation context");
  assert.equal(state.logins, 1, "continuation never replays the password login");
  assert.equal(state.checkins, 1);
  assert.deepEqual(state.verifications.map((request) => request.body.code), [SECRETS.wrongCode, SECRETS.correctCode]);
  assert.deepEqual(state.verifications.map((request) => request.body.flow_token), [SECRETS.flow, SECRETS.flow]);
  assert.deepEqual(state.verifications.map((request) => request.turnstile), [null, SECRETS.secondTurnstile]);
  assert.equal(state.requests.find((request) => request.route === "POST /api/user/login").turnstile, SECRETS.firstTurnstile);
  assert.equal(state.requests.find((request) => request.route === "POST /api/user/checkin").turnstile, null);
  assert.deepEqual(state.unexpected, []);
  assert.equal(retainedContext.hasPending(), false, "successful adoption consumes only the ephemeral pending flow");
  assert.equal(retainedContext.creds.turnstile, "");
  assert.equal(clears, 1, "successful one-off discard disposes the accumulated secret scope once");
  assert.equal(retainedContext.safeMessage(SECRETS.firstTurnstile), SECRETS.firstTurnstile, "disposed scope no longer retains the first answer");
  assert.equal(retainedContext.safeMessage(SECRETS.wrongCode), SECRETS.wrongCode, "disposed scope no longer retains the rejected code");
  await assertUnchanged();
  const output = JSON.stringify({ first: first.data, second: second.data, logs, disk: fs.readFileSync(app.store.file, "utf8") });
  for (const secret of Object.values(SECRETS)) assert.equal(output.includes(secret), false, "a synthetic ephemeral secret escaped");
});
