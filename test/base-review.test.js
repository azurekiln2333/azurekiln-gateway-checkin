import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createApp } from "../server/index.js";
import { Store } from "../server/store.js";
import { Scheduler, dayKey, nextRunAt, zonedToUtc } from "../server/scheduler.js";
import { totp } from "../server/totp.js";

const TOTP_SECRET = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
const silent = { error() {}, warn() {}, log() {} };
const json = (status, data, cookies = []) => {
  const headers = new Headers({ "Content-Type": "application/json" });
  for (const cookie of cookies) headers.append("Set-Cookie", cookie);
  return new Response(JSON.stringify(data), { status, headers });
};
function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}
function fake(routes) {
  const calls = [];
  return {
    calls,
    fetchImpl: async (input, init = {}) => {
      const url = new URL(input);
      const headers = new Headers(init.headers);
      const body = init.body ? JSON.parse(init.body) : {};
      const key = `${init.method || "GET"} ${url.pathname}`;
      const call = { key, url, headers, body };
      calls.push(call);
      return routes[key]?.(call) ?? json(404, { message: "not found" });
    },
  };
}
async function fixture(t, { fetchImpl = async () => json(503, {}), adminPassword = "", log = silent } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "gc-base-review-"));
  const config = {
    host: "127.0.0.1", port: 0, dataDir: path.join(root, "web-data"), webDir: path.join(root, "web"),
    secretKey: "", adminPassword, timezone: "Asia/Shanghai", renewAheadMinutes: 30,
    renewIntervalMinutes: 10, requestTimeoutMs: 5000,
  };
  const app = createApp({ config, fetchImpl, log });
  await new Promise((resolve) => app.server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    await new Promise((resolve) => app.server.close(resolve));
    await app.store.writing.catch(() => {});
  });
  const { port } = app.server.address();
  const call = async (method, route, body) => {
    const response = await fetch(`http://127.0.0.1:${port}${route}`, {
      method, headers: body === undefined ? {} : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, data: await response.json() };
  };
  return { ...app, root, port, call };
}
async function seed(app, { gateway = "sub2api", secrets = { accessToken: "access-old", refreshToken: "refresh-old" }, ...input } = {}) {
  const site = { id: "site_test", gateway, baseUrl: "https://upstream.example.invalid", info: {}, name: "test" };
  app.store.sites.push(site);
  const account = {
    id: "acct_test", siteId: site.id, enabled: true, authMode: "token", username: "", userId: "7",
    secrets: {}, history: [], schedule: { enabled: false, time: "08:00", jitter: 0 },
    identity: { userId: "7", email: "old@example.invalid", username: "old" },
    ...input,
  };
  app.store.setSecrets(account, secrets);
  app.store.accounts.push(account);
  await app.store.save();
  return account;
}
const subStatus = (id = 7) => json(200, { code: 0, data: {
  user_id: id, email: `${id}@example.invalid`, checked_in: false, can_checkin: true, balance: 10,
} });
function raw(port, route, method = "GET") {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path: route, method }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString("utf8") }));
    });
    req.on("error", reject);
    req.end();
  });
}

// These are observable regression contracts; run only on GitHub-hosted Actions.
test("R01 static files stay inside WEB_DIR, including encoded separators", async (t) => {
  const app = await fixture(t, { adminPassword: "panel-test-password" });
  fs.mkdirSync(app.config.webDir, { recursive: true });
  fs.writeFileSync(path.join(app.config.webDir, "index.html"), "<div id=app>public page</div>");
  fs.writeFileSync(path.join(app.config.webDir, "ok.js"), "export const ok = true;");
  await app.store.save();
  for (const file of ["secret.key", "state.json"]) {
    const res = await raw(app.port, `/..%2Fweb-data%2F${file}`);
    assert.equal(res.status, 403, `${file} must not escape WEB_DIR without authentication`);
    assert.ok(!res.text.includes("enc:v1:"));
  }
  const normal = await raw(app.port, "/ok.js");
  assert.equal(normal.status, 200);
  assert.match(normal.text, /export const ok/);
  assert.equal((await raw(app.port, "/nested/spa-route")).status, 200);
});

test("R23 reject inherited gateway keys before probe or persistence", async (t) => {
  let calls = 0;
  const app = await fixture(t, { fetchImpl: async () => { calls += 1; return json(200, { code: 0, data: {} }); } });
  for (const gateway of ["constructor", "toString", "__proto__"]) {
    const body = { gateway, baseUrl: "https://example.invalid", force: true };
    assert.equal((await app.call("POST", "/api/sites", body)).status, 400, gateway);
    assert.equal((await app.call("POST", "/api/sites/probe", body)).status, 400, gateway);
  }
  assert.equal(app.store.sites.length, 0);
  assert.equal(calls, 0);
  assert.throws(() => app.engine.adapter({ gateway: "constructor" }), /网关/);
  assert.equal((await app.call("POST", "/api/sites", { gateway: "sub2api", baseUrl: "https://valid.invalid" })).status, 200);
});

test("R03 failed save rejects its caller and a later save recovers", async (t) => {
  const app = await fixture(t);
  await app.store.save();
  const old = fs.readFileSync(app.store.file, "utf8");
  const temp = `${app.store.file}.${process.pid}.tmp`;
  fs.mkdirSync(temp);
  app.store.settings.timezone = "UTC";
  await assert.rejects(app.store.save(), /save|write|persist|保存|EISDIR|EACCES|EPERM/i);
  assert.equal(fs.readFileSync(app.store.file, "utf8"), old);
  const failed = await app.call("PUT", "/api/settings", { timezone: "UTC" });
  assert.equal(failed.status, 500, "HTTP must not claim durable success");
  fs.renameSync(temp, path.join(app.root, "blocked-write"));
  await app.store.save();
  assert.equal(JSON.parse(fs.readFileSync(app.store.file, "utf8")).settings.timezone, "UTC");
});

test("R04 editing credentials cannot race an older status context", async (t) => {
  const entered = deferred();
  const release = deferred();
  const upstream = fake({
    "GET /api/checkin/status": async () => { entered.resolve(); await release.promise; return subStatus(); },
  });
  const app = await fixture(t, upstream);
  const account = await seed(app);
  const status = app.engine.status(account.id);
  await entered.promise;
  const update = app.call("PUT", `/api/accounts/${account.id}`, {
    accessToken: "access-new", refreshToken: "refresh-new", verify: false,
  });
  // Let the HTTP request reach the route before releasing the in-flight read.
  await new Promise((resolve) => setTimeout(resolve, 50));
  release.resolve();
  const [, saved] = await Promise.all([status, update]);
  assert.equal(saved.status, 200);
  assert.equal(app.store.secrets(account).accessToken, "access-new");
  assert.equal(app.store.secrets(account).refreshToken, "refresh-new");
  const restored = new Store(app.config.dataDir, app.store.box);
  assert.equal(restored.secrets(restored.account(account.id)).accessToken, "access-new");
});

test("completed account edits report idle after saving and verification", async (t) => {
  const app = await fixture(t, fake({
    "GET /api/v1/auth/me": () => json(200, { code: 0, data: { id: 7, email: "old@example.invalid" } }),
    "GET /api/checkin/status": () => subStatus(),
  }));
  const account = await seed(app);
  for (const verify of [false, true]) {
    const edited = await app.call("PUT", `/api/accounts/${account.id}`, { label: "saved", verify });
    assert.equal(edited.status, 200);
    assert.equal(edited.data.account.busy, false, "the completed edit must release its own lock before projection");
    assert.equal(app.engine.isBusy(account.id), false);
    if (verify) assert.equal(edited.data.verify.ok, true);
  }
});

test("account edits still report a queued upstream operation as busy", async (t) => {
  const verifying = deferred();
  const releaseVerify = deferred();
  const reading = deferred();
  const releaseStatus = deferred();
  let statusCalls = 0;
  const app = await fixture(t, fake({
    "GET /api/v1/auth/me": async () => {
      verifying.resolve();
      await releaseVerify.promise;
      return json(200, { code: 0, data: { id: 7, email: "old@example.invalid" } });
    },
    "GET /api/checkin/status": async () => {
      if (++statusCalls === 2) {
        reading.resolve();
        await releaseStatus.promise;
      }
      return subStatus();
    },
  }));
  const account = await seed(app);
  const edit = app.call("PUT", `/api/accounts/${account.id}`, { label: "saved", verify: true });
  let status;
  try {
    await verifying.promise;
    status = app.engine.status(account.id);
    releaseVerify.resolve();
    const edited = await edit;
    await reading.promise;
    assert.equal(edited.status, 200);
    assert.equal(edited.data.verify.ok, true);
    assert.equal(edited.data.account.busy, true, "a queued operation remains visible after the edit releases its lock");
    assert.equal(app.engine.view(account).busy, true);
  } finally {
    releaseVerify.resolve();
    releaseStatus.resolve();
    await Promise.allSettled([edit, status]);
  }
  assert.equal(app.engine.view(account).busy, false);
});

test("R05 replacing access credentials detaches the previous refresh identity", async (t) => {
  let revoked = false;
  const upstream = fake({
    "GET /api/v1/auth/me": () => json(200, { code: 0, data: { id: 8, email: "b@example.invalid" } }),
    "GET /api/checkin/status": () => revoked ? json(401, { code: 401, message: "expired" }) : subStatus(8),
    "POST /api/v1/auth/refresh": () => json(200, { code: 0, data: { access_token: "access-a", refresh_token: "refresh-a2", expires_in: 3600 } }),
  });
  const app = await fixture(t, upstream);
  const account = await seed(app, { mark: { day: "2026-12-08", rewardText: "+1" } });
  app.engine.pending.set(account.id, { expiresAt: Date.now() + 60000, token: "pending-old" });
  const unchanged = await app.call("PUT", `/api/accounts/${account.id}`, { accessToken: "access-old", verify: false });
  assert.equal(unchanged.status, 200);
  assert.equal(app.store.secrets(account).refreshToken, "refresh-old", "no-op edits preserve a usable pair");
  assert.deepEqual(account.mark, { day: "2026-12-08", rewardText: "+1" });
  assert.ok(app.engine.pending.has(account.id), "same credentials preserve a pending challenge");
  const edited = await app.call("PUT", `/api/accounts/${account.id}`, { accessToken: "access-b" });
  assert.equal(edited.data.verify.ok, true);
  assert.equal(app.store.secrets(account).refreshToken, "", "an old refresh chain cannot follow another access identity");
  assert.equal(account.mark, null, "a new identity clears the old check-in mark");
  assert.equal(app.engine.pending.has(account.id), false, "a new identity clears the old pending challenge");
  revoked = true;
  await app.call("POST", `/api/accounts/${account.id}/checkin`);
  assert.equal(upstream.calls.filter((entry) => entry.key === "POST /api/v1/auth/refresh").length, 0);
});

test("R05 clearing refresh keeps the active access session and mark", async (t) => {
  const app = await fixture(t);
  const account = await seed(app, {
    session: { expiresAt: "2099-01-01T00:00:00Z", issuedAt: "2026-12-08T00:00:00Z", sessionId: "sid-active" },
    mark: { day: "2026-12-08", rewardText: "+1" },
  });
  const result = await app.call("PUT", `/api/accounts/${account.id}`, { refreshToken: null, verify: false });
  assert.equal(result.status, 200);
  assert.equal(app.store.secrets(account).accessToken, "access-old");
  assert.equal(app.store.secrets(account).refreshToken, "");
  assert.deepEqual(account.session, { expiresAt: "2099-01-01T00:00:00Z", issuedAt: "2026-12-08T00:00:00Z", sessionId: "sid-active" });
  assert.deepEqual(account.mark, { day: "2026-12-08", rewardText: "+1" });
});

test("R05 replacing an access identity without verification clears old grants", async (t) => {
  const app = await fixture(t);
  const account = await seed(app, {
    secrets: { accessToken: "access-old", refreshToken: "refresh-old", cookies: { session: "cookie-old" } },
    session: { expiresAt: "2099-01-01T00:00:00Z", issuedAt: "2026-12-08T00:00:00Z", sessionId: "sid-legacy" },
    status: { checkedIn: true }, statusAt: "2026-12-08T00:00:00Z",
    mark: { day: "2026-12-08", rewardText: "+1" }, attention: "old attention", needCode: true,
  });
  app.engine.pending.set(account.id, { token: "pending-old", expiresAt: Date.now() + 300000 });
  const res = await app.call("PUT", `/api/accounts/${account.id}`, { accessToken: "access-b", verify: false });
  assert.equal(res.status, 200);
  assert.equal(res.data.verify, null);
  assert.equal(app.store.secrets(account).accessToken, "access-b");
  assert.equal(app.store.secrets(account).refreshToken, "");
  assert.equal(account.session.sessionId, "");
  assert.deepEqual(app.store.secrets(account).cookies, {});
  assert.equal(account.session.expiresAt, null);
  assert.equal(account.session.issuedAt, null);
  assert.equal(account.identity, null);
  assert.equal(account.status, null);
  assert.equal(account.mark, null);
  assert.equal(account.attention, null);
  assert.equal(account.needCode, false);
  assert.equal(app.engine.pending.has(account.id), false);
  const restored = new Store(app.config.dataDir, app.store.box);
  assert.equal(restored.secrets(restored.account(account.id)).refreshToken, "");
  const pair = await app.call("PUT", `/api/accounts/${account.id}`, {
    accessToken: "access-c", refreshToken: "refresh-c", verify: false,
  });
  assert.equal(pair.status, 200);
  assert.equal(app.store.secrets(account).accessToken, "access-c");
  assert.equal(app.store.secrets(account).refreshToken, "refresh-c");
});

test("R06 rotated refresh credentials are durable before the next upstream read", async (t) => {
  const entered = deferred();
  const release = deferred();
  const upstream = fake({
    "POST /api/v1/auth/refresh": () => json(200, { code: 0, data: { access_token: "access-rotated", refresh_token: "refresh-rotated", expires_in: 3600 } }),
    "GET /api/checkin/status": async () => { entered.resolve(); await release.promise; return subStatus(); },
  });
  const app = await fixture(t, upstream);
  const account = await seed(app, { session: { expiresAt: "2000-01-01T00:00:00Z" } });
  const operation = app.engine.status(account.id);
  await entered.promise;
  try {
    const restored = new Store(app.config.dataDir, app.store.box);
    assert.equal(restored.secrets(restored.account(account.id)).refreshToken, "refresh-rotated");
  } finally {
    release.resolve();
    await operation;
  }
});

test("R06 failed rotation checkpoint stops dependent upstream calls", async (t) => {
  const upstream = fake({
    "POST /api/v1/auth/refresh": () => json(200, { code: 0, data: { access_token: "access-rotated", refresh_token: "refresh-rotated", expires_in: 3600 } }),
    "GET /api/checkin/status": () => subStatus(),
  });
  const app = await fixture(t, upstream);
  const account = await seed(app, { session: { expiresAt: "2000-01-01T00:00:00Z" } });
  const temp = `${app.store.file}.${process.pid}.tmp`;
  fs.mkdirSync(temp);
  const outcome = await app.call("POST", `/api/accounts/${account.id}/status`);
  assert.equal(upstream.calls.filter((entry) => entry.key === "GET /api/checkin/status").length, 0);
  assert.ok(outcome.status >= 400 || outcome.data.ok === false);
});

test("R07 rejected account updates leave live and durable state unchanged", async (t) => {
  const app = await fixture(t);
  const account = await seed(app, { gateway: "newapi", secrets: { accessToken: "pat-valid" } });
  const before = JSON.stringify(account);
  const disk = fs.readFileSync(app.store.file, "utf8");
  for (const input of [
    { accessToken: null, verify: false },
    { username: "wrong", password: "wrong", schedule: { time: "25:00" } },
  ]) {
    const res = await app.call("PUT", `/api/accounts/${account.id}`, input);
    assert.equal(res.status, 400);
    assert.equal(JSON.stringify(account), before, "invalid input must not mutate the live account");
    assert.equal(fs.readFileSync(app.store.file, "utf8"), disk);
  }
});

test("R12 a TOTP-only edit performs default verification and clears attention", async (t) => {
  const upstream = fake({
    "POST /api/v1/auth/login": () => json(200, { code: 0, data: { requires_2fa: true, temp_token: "pending" } }),
    "POST /api/v1/auth/login/2fa": ({ body }) => body.totp_code === totp(TOTP_SECRET)
      ? json(200, { code: 0, data: { access_token: "fresh", refresh_token: "fresh-refresh", expires_in: 3600 } })
      : json(400, { code: 400, message: "invalid code" }),
    "GET /api/v1/auth/me": () => json(200, { code: 0, data: { id: 7, email: "me@example.invalid" } }),
    "GET /api/checkin/status": () => subStatus(),
  });
  const app = await fixture(t, upstream);
  const account = await seed(app, {
    authMode: "password", username: "me@example.invalid", identity: null,
    attention: "需要两步验证", attentionAt: new Date().toISOString(),
    secrets: { password: "pw" },
  });
  const res = await app.call("PUT", `/api/accounts/${account.id}`, { totp: TOTP_SECRET });
  assert.equal(res.status, 200);
  assert.equal(res.data.verify?.ok, true, "the credential edit must not return verify:null");
  assert.equal(res.data.account.attention, null);
  assert.equal(res.data.account.session.state, "valid");
});

test("R12 TOTP-only edits honor verify:false and unchanged values", async (t) => {
  const app = await fixture(t);
  const account = await seed(app, {
    authMode: "password", username: "me@example.invalid", secrets: { password: "pw" },
    attention: "needs two-factor", attentionAt: "2026-12-08T00:00:00Z",
  });
  const checks = [];
  t.mock.method(app.engine, "verifyUnlocked", async (id) => { checks.push(id); return { ok: true }; });
  const skipped = await app.call("PUT", `/api/accounts/${account.id}`, { totp: TOTP_SECRET, verify: false });
  assert.equal(skipped.status, 200);
  assert.equal(skipped.data.verify, null);
  assert.equal(account.attention, "needs two-factor");
  const unchanged = await app.call("PUT", `/api/accounts/${account.id}`, { totp: TOTP_SECRET.toLowerCase() });
  assert.equal(unchanged.status, 200);
  assert.equal(unchanged.data.verify, null);
  assert.equal(checks.length, 0);
  const cleared = await app.call("PUT", `/api/accounts/${account.id}`, { totp: null });
  assert.equal(cleared.status, 200);
  assert.equal(cleared.data.verify.ok, true);
  assert.equal(app.store.hasSecret(account, "totp"), false);
  assert.deepEqual(checks, [account.id]);
});

test("R13 metadata edits preserve a pending retry", async (t) => {
  const app = await fixture(t);
  const retryAt = new Date(Date.now() + 300000).toISOString();
  const account = await seed(app, {
    retry: 1, nextRunAt: retryAt, schedule: { enabled: true, time: "08:00", jitter: 0 },
  });
  for (const input of [
    { label: "new label", verify: false },
    { schedule: { enabled: true, time: "08:00", jitter: 0 }, verify: false },
    { enabled: true, verify: false },
  ]) {
    const res = await app.call("PUT", `/api/accounts/${account.id}`, input);
    assert.equal(res.status, 200);
    assert.equal(account.nextRunAt, retryAt);
    assert.equal(account.retry, 1);
  }
  const changed = await app.call("PUT", `/api/accounts/${account.id}`, { schedule: { time: "09:00" }, verify: false });
  assert.equal(changed.status, 200);
  assert.notEqual(account.nextRunAt, retryAt);
  assert.equal(account.retry, 0);
  const disabled = await app.call("PUT", `/api/accounts/${account.id}`, { enabled: false, verify: false });
  assert.equal(disabled.status, 200);
  assert.equal(account.nextRunAt, null);
  assert.equal(account.retry, 0);
});

test("R14 a completed jittered schedule advances to the next date", async (t) => {
  const app = await fixture(t);
  const now = Date.parse("2026-12-08T00:00:01Z");
  t.mock.method(Date, "now", () => now);
  t.mock.method(Math, "random", () => 0.5);
  const account = await seed(app, {
    nextRunAt: "2026-12-08T00:00:00Z", schedule: { enabled: true, time: "08:00", jitter: 60 },
  });
  let runs = 0;
  const scheduler = new Scheduler({
    store: app.store, config: app.config, log: silent,
    engine: { checkin: async () => { runs += 1; return { lastRun: { result: "success" } }; }, sweep: async () => {} },
  });
  scheduler.lastSweep = now;
  await scheduler.tick();
  assert.equal(dayKey(Date.parse(account.nextRunAt), "Asia/Shanghai"), "2026-12-09");
  await scheduler.tick();
  assert.equal(runs, 1);
});

test("R15 a missing DST wall time runs after the gap, never before it", () => {
  const parts = { year: 2027, month: 3, day: 14, hour: 2, minute: 30 };
  assert.equal(zonedToUtc(parts, "America/New_York"), Date.parse("2027-03-14T07:30:00Z"));
  assert.equal(nextRunAt("02:30", "America/New_York", Date.parse("2027-03-14T05:00:00Z"), 0), Date.parse("2027-03-14T07:30:00Z"));
  assert.equal(zonedToUtc({ year: 2027, month: 7, day: 1, hour: 12 }, "America/New_York"), Date.parse("2027-07-01T16:00:00Z"));
});

test("R24 expired two-factor challenges do not advertise needCode", async (t) => {
  const app = await fixture(t);
  const account = await seed(app, { needCode: true });
  app.engine.pending.set(account.id, { token: "expired-challenge", expiresAt: Date.now() - 1 });
  let res = await app.call("GET", "/api/state");
  assert.equal(res.data.accounts[0].needCode, false);
  assert.equal(app.engine.pending.has(account.id), false);
  app.engine.pending.set(account.id, { token: "live-challenge", expiresAt: Date.now() + 300000 });
  account.needCode = true;
  res = await app.call("GET", "/api/state");
  assert.equal(res.data.accounts[0].needCode, true);
});

test("R02 password errors retain diagnostics but redact actual short and Unicode secrets", async (t) => {
  const password = "汉字口令!";
  const logs = [];
  const upstream = fake({
    "POST /api/v1/auth/login": ({ body }) => json(400, { code: 400, message: `account rejected: ${body.password}; contact support` }),
  });
  const app = await fixture(t, { ...upstream, log: { warn: (text) => logs.push(text), error: (text) => logs.push(text) } });
  const account = await seed(app, { authMode: "password", username: "me@example.invalid", secrets: { password } });
  const result = await app.call("POST", `/api/accounts/${account.id}/login`);
  await app.engine.sweep();
  const surfaces = [JSON.stringify(result), JSON.stringify((await app.call("GET", "/api/state")).data),
    fs.readFileSync(app.store.file, "utf8"), JSON.stringify(logs)];
  surfaces.forEach((surface, index) => assert.ok(!surface.includes(password), `actual password leaked in surface ${index}`));
  assert.match(result.data.message, /account rejected/);
  assert.match(result.data.message, /contact support/);
});

test("R02 one-time codes, pending tokens and cookies never escape the operation", async (t) => {
  const secrets = ["123456", "human-once", "flow-pending", "cookie-old", "short-pw"];
  const upstream = fake({
    "POST /api/user/login/verify": () => json(200, { success: false, message: `verification rejected: ${secrets.join(" | ")}` }),
  });
  const app = await fixture(t, upstream);
  const account = await seed(app, { gateway: "newapi", authMode: "password", username: "me", secrets: {
    password: "short-pw", cookies: { session: "cookie-old" },
  } });
  app.engine.pending.set(account.id, { type: "flow", token: "flow-pending", expiresAt: Date.now() + 300000 });
  // Model the agreed p3 context field without adding its feature to this branch.
  const original = app.engine.context.bind(app.engine);
  t.mock.method(app.engine, "context", (...args) => {
    const ctx = original(...args);
    ctx.creds.turnstile = "human-once";
    return ctx;
  });
  const result = await app.call("POST", `/api/accounts/${account.id}/login`, { code: "123456" });
  const surfaces = [JSON.stringify(result), JSON.stringify((await app.call("GET", "/api/state")).data), fs.readFileSync(app.store.file, "utf8")];
  for (const [index, surface] of surfaces.entries()) {
    for (const secret of secrets) assert.ok(!surface.includes(secret), `secret ${secrets.indexOf(secret)} leaked in surface ${index}`);
  }
  assert.match(result.data.message, /verification rejected/);
});

test("R02 a rotation does not forget the old or newly issued credentials", async (t) => {
  const values = ["access-old", "refresh-old", "access-next", "refresh-next"];
  const upstream = fake({
    "POST /api/v1/auth/refresh": () => json(200, { code: 0, data: { access_token: "access-next", refresh_token: "refresh-next", expires_in: 3600 } }),
    "GET /api/checkin/status": () => json(400, { code: 400, message: `status rejected: ${values.join(" | ")}` }),
  });
  const app = await fixture(t, upstream);
  const account = await seed(app, { session: { expiresAt: "2000-01-01T00:00:00Z" } });
  const result = await app.call("POST", `/api/accounts/${account.id}/status`);
  const surfaces = [JSON.stringify(result), JSON.stringify((await app.call("GET", "/api/state")).data), fs.readFileSync(app.store.file, "utf8")];
  for (const [index, surface] of surfaces.entries()) {
    for (const value of values) assert.ok(!surface.includes(value), `rotation value ${values.indexOf(value)} leaked in surface ${index}`);
  }
  assert.match(result.data.message, /status rejected/);
});
