import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createApp } from "../server/index.js";

const WEBHOOK = "https://notifications.example.test/receive";
const DATE = "2026-12-08";
const NOW = Date.parse(`${DATE}T12:00:00Z`);
const OLD = { password: "汉字口令!", accessToken: "old-a7", refreshToken: "old-r8",
  cookies: { session: "old-c9" }, sessionId: "sid-s5" };
const SEED = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
const FLOW = "flow-f2";
const COOKIE = "new-c3";
const HEADER = "hdr-h4";
const CODE = "654321";

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

const json = (status, body, extra = {}) => new Response(JSON.stringify(body), {
  status, headers: { "Content-Type": "application/json", ...extra },
});

function assertProtected(value, secrets) {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  for (const secret of secrets) assert.ok(!text.includes(secret), "a synthetic operation secret escaped its scope");
}

async function fixture({ operation = "status" } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "gc-notification-integration-"));
  const config = { dataDir: root, webDir: path.join(root, "web"), secretKey: "", adminPassword: "",
    timezone: "Asia/Shanghai", renewAheadMinutes: 30, renewIntervalMinutes: 10, requestTimeoutMs: 5000 };
  const deliveries = [];
  const requests = [];
  const logs = [];
  let diagnostic = "";
  let sentCode = "";
  const secretValues = () => [...Object.values(OLD).flatMap((value) => typeof value === "object" ? Object.values(value) : [value]),
    FLOW, COOKIE, HEADER, ...(operation === "login" ? [] : [SEED]), sentCode || CODE];
  const fetchImpl = async (input, init) => {
    const url = new URL(input);
    const body = init.body ? JSON.parse(init.body) : {};
    if (url.hostname === "notifications.example.test") {
      deliveries.push({ url: url.href, body });
      return json(200, { ok: true });
    }
    requests.push({ path: url.pathname, method: init.method, body });
    if (url.pathname === "/api/user/login/encryption-key") return json(404, { success: false });
    if (url.pathname === "/api/user/login") return json(200, { success: true, data: {
      require_verification: true, flow_token: FLOW, methods: [{ method: "2fa", available: true }],
    } }, { "Set-Cookie": `new_api_refresh=${COOKIE}; HttpOnly; Path=/`, Authorization: `Bearer ${HEADER}` });
    if (url.pathname === "/api/user/login/verify") {
      sentCode = body.code;
      diagnostic = `verification rejected: ${secretValues().join(" | ")}; contact support`;
      return json(400, { success: false, message: diagnostic });
    }
    return json(404, { success: false, message: "unexpected synthetic route" });
  };
  const app = createApp({ config, fetchImpl, notificationNow: () => NOW, log: {
    warn: (message) => logs.push(message), error: (message) => logs.push(message), log() {},
  } });
  await app.notifications.update({ channels: { webhook: { enabled: true, url: WEBHOOK } } });
  const site = { id: "site_scope", gateway: "newapi", name: "scope fixture", baseUrl: "https://gateway.example.test", info: {} };
  const account = { id: "acct_scope", siteId: site.id, label: "scope account", authMode: "password", username: "operator",
    userId: "7", enabled: true, history: [], session: { expiresAt: "2000-01-01T00:00:00Z" },
    schedule: { enabled: true, time: "08:00", jitter: 0 }, scheduleRunDate: DATE, nextRunAt: null };
  app.store.sites.push(site);
  app.store.accounts.push(account);
  app.store.setSecrets(account, { ...OLD, totp: operation === "login" ? null : SEED });
  await app.store.save();
  const run = () => operation === "schedule" ? app.engine.checkin(account.id, "schedule")
    : operation === "login" ? app.engine.login(account.id, { code: CODE }) : app.engine[operation](account.id);
  return { ...app, root, site, account, deliveries, requests, logs, secretValues, run,
    diagnostic: () => diagnostic, sentCode: () => sentCode };
}

// Real Engine -> protected HTTP -> adapter -> Store -> detached notification.
// Spies observe the existing owners; none replace finish, persist or capture.
for (const operation of ["status", "login", "renew", "verify", "schedule"]) {
  for (const failSave of [false, true]) {
    test(`${operation} captures safe notifications before cleanup${failSave ? " and rejects failed persistence" : " and delivers only after persistence"}`, async (t) => {
      const h = await fixture({ operation });
      const order = [];
      const saveEntered = deferred();
      const saveGate = deferred();
      const deliveryGate = deferred();
      const notificationState = h.notifications.state;
      const before = fs.readFileSync(h.store.file, "utf8");
      let cleared = false;
      let postClearReads = 0;
      let captured;
      const context = h.engine.context.bind(h.engine);
      t.mock.method(h.engine, "context", (...args) => {
        const ctx = context(...args);
        const clear = ctx.clearSecrets;
        ctx.clearSecrets = () => {
          clear();
          cleared = true;
          order.push("clear");
          ctx.safeMessage = () => { postClearReads += 1; throw new Error("notification re-read a cleared context"); };
        };
        return ctx;
      });
      const capture = h.notifications.captureResult.bind(h.notifications);
      t.mock.method(h.notifications, "captureResult", (...args) => {
        order.push("capture");
        assert.equal(cleared, false);
        assertProtected(args[3].safeMessage(h.diagnostic()), h.secretValues());
        captured = capture(...args);
        assertProtected(captured, h.secretValues());
        return captured;
      });
      const finish = h.engine.finish.bind(h.engine);
      t.mock.method(h.engine, "finish", async (...args) => {
        order.push("finish");
        await finish(...args);
        order.push("finished");
      });
      const save = h.store.save.bind(h.store);
      const saveSpy = t.mock.method(h.store, "save", (options) => {
        order.push("save");
        saveEntered.resolve();
        if (operation === "schedule") {
          assert.equal(options.notificationDaily, captured.daily, "the original save carries the captured record");
          assert.equal(h.notifications.state.daily[DATE], undefined);
        }
        return save(options);
      });
      const enqueue = h.notifications.enqueueResult.bind(h.notifications);
      t.mock.method(h.notifications, "enqueueResult", (...args) => {
        order.push("enqueue");
        assert.equal(cleared, operation !== "schedule", "checkin clears in its outer finally, attention paths inside finish");
        assert.deepEqual(Object.keys(args[3]), ["outcome"]);
        assert.equal(args[3].outcome, captured);
        return enqueue(...args);
      });
      const rename = fs.renameSync;
      let rejectedRename = false;
      const renameSpy = t.mock.method(fs, "renameSync", (...args) => {
        if (args[1] === h.store.file && failSave && !rejectedRename) {
          rejectedRename = true;
          throw Object.assign(new Error("synthetic atomic replacement failure"), { code: "EIO" });
        }
        return rename(...args);
      });
      h.store.writing = h.store.writing.then(() => saveGate.promise);
      h.notifications.queue = h.notifications.queue.then(() => deliveryGate.promise);
      let outcome;
      let failure;
      const running = h.run().then((value) => { outcome = value; }, (error) => { failure = error; });
      try {
        await saveEntered.promise;
        assert.ok(captured);
        assert.equal(h.deliveries.length, 0, "no delivery before the original account save completes");
        assert.equal(cleared, false, "the secret scope survives through the original save");
        assert.equal(order.includes("enqueue"), false);
        assert.equal(fs.readFileSync(h.store.file, "utf8"), before);
        saveGate.resolve();
        await running;
        saveSpy.mock.restore();
        renameSpy.mock.restore();
        assert.equal(cleared, true);
        assert.equal(h.store.secretScopes.has(h.account), false, "finish/outer finally releases the real Store protection");
        assert.equal(postClearReads, 0);
        assert.equal(h.engine.isBusy(h.account.id), false);
        assert.equal(h.requests.filter((item) => item.path === "/api/user/login").length, 1);
        assert.equal(h.requests.filter((item) => item.path === "/api/user/login/verify").length, 1);
        assert.equal(h.requests.find((item) => item.path === "/api/user/login/verify").body.flow_token, FLOW);
        assert.match(h.sentCode(), /^\d{6}$/);
        assert.equal(h.store.secrets(h.account).accessToken, "", "the old access grant was replaced before capture");
        assert.deepEqual(h.store.secrets(h.account).cookies, { new_api_refresh: COOKIE });
        assert.equal(h.engine.pending.has(h.account.id), true, "the adapter-owned unexpired challenge remains");
        assert.match(captured.payload.message, /verification rejected/);
        assert.match(captured.payload.message, /contact support/);
        if (failSave) {
          assert.equal(failure?.code, "STORE_WRITE_FAILED");
          assert.equal(outcome, undefined);
          assert.equal(rejectedRename, true);
          assert.equal(order.includes("enqueue"), false);
          assert.deepEqual(h.notifications.state.daily, {});
          assert.deepEqual(h.notifications.state.dedup, {});
          assert.equal(fs.readFileSync(h.store.file, "utf8"), before);
          await h.store.save();
          const persisted = JSON.parse(fs.readFileSync(h.store.file, "utf8"));
          assert.deepEqual(persisted.notifications.daily, {});
          assert.deepEqual(persisted.notifications.dedup, {});
          if (operation === "schedule") assert.equal(h.account.lastRun.result, "attention", "do not roll back executed live account results");
        } else {
          if (operation === "verify") assert.equal(outcome.ok, false);
          else if (operation === "schedule") assert.equal(outcome.lastRun.result, "attention");
          else assert.equal(failure?.kind, "attention", "the original gateway exception still reaches the caller");
          assert.equal(order.filter((item) => item === "enqueue").length, 1);
          assert.ok(order.indexOf("capture") < order.indexOf("save"));
          if (operation !== "schedule") {
            assert.ok(order.indexOf("capture") < order.indexOf("finish"));
            assert.ok(order.indexOf("clear") < order.indexOf("finished"));
            assert.ok(order.indexOf("finished") < order.indexOf("enqueue"));
          }
          if (operation === "schedule") {
            const persisted = JSON.parse(fs.readFileSync(h.store.file, "utf8"));
            assert.deepEqual(persisted.notifications.daily[DATE][h.account.id], captured.daily.record);
          }
          h.account.attention = "later unrelated attention";
          h.account.label = "later account label";
          h.site.name = "later site label";
        }
        assert.equal(h.deliveries.length, 0, "a blocked notification queue stays outside account completion");
        deliveryGate.resolve();
        await h.notifications.flush();
        assert.equal(h.deliveries.length, failSave ? 0 : 1);
        if (!failSave) {
          assert.deepEqual(h.deliveries[0].body, captured.payload);
          assert.equal(h.deliveries[0].body.account.label, "scope account", "queued delivery uses captured metadata");
          assert.equal(h.deliveries[0].body.account.siteName, "scope fixture");
        }
        assert.equal(postClearReads, 0, "enqueue and transport never read the expired operation context");
        assert.equal(h.notifications.state, notificationState);
        assert.equal(h.store.state.notifications, notificationState);
        assertProtected(h.deliveries, h.secretValues());
        assertProtected(h.engine.view(h.account), h.secretValues());
        assertProtected(fs.readFileSync(h.store.file, "utf8"), h.secretValues());
        assertProtected(h.logs, h.secretValues());
      } finally {
        saveGate.resolve();
        deliveryGate.resolve();
        await running;
        await h.notifications.flush();
      }
    });
  }
}
