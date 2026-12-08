import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createApp } from "../server/index.js";

test("a bounded two-request continuation redacts first-request codes, answers and issued grants until discard", async (t) => {
  const firstSecrets = ["ABCD-EF12", "旧验证", "old-grant"];
  const allSecrets = [...firstSecrets, "NEXT-CODE", "fresh-factor-answer"];
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "gc-parity-continuation-secrets-"));
  const logs = [];
  let factors = 0;
  let logins = 0;
  let ctx;
  let clears = 0;
  const app = createApp({
    config: { dataDir, webDir: path.join(dataDir, "web"), adminPassword: "", secretKey: "", timezone: "UTC", renewAheadMinutes: 30, requestTimeoutMs: 1000 },
    log: { log: (...args) => logs.push(args), warn: (...args) => logs.push(args), error: (...args) => logs.push(args) },
    fetchImpl: async (input, init = {}) => {
      const route = `${init.method || "GET"} ${new URL(input).pathname}`;
      let data;
      if (route === "GET /api/user/login/encryption-key") return new Response("not found", { status: 404 });
      if (route === "POST /api/user/login") {
        logins++;
        data = { success: true, data: { require_verification: true, flow_token: "same-flow", access_token: firstSecrets[2], methods: [{ method: "2fa", available: true }] } };
      } else if (route === "POST /api/user/login/verify") {
        factors++;
        data = factors === 1 ? { success: false, message: "Turnstile verification required" }
          : factors === 2 ? { success: false, message: `verification rejected: ${allSecrets.join(" | ")}` }
            : { success: true, data: { access_token: "final-access", user: { id: 7, username: "operator" } } };
      } else if (route === "GET /api/user/checkin") data = { success: true, data: { enabled: true, stats: { checked_in_today: false, records: [] } } };
      else if (route === "GET /api/user/self") data = { success: true, data: { id: 7, username: "operator", quota: 0 } };
      else if (route === "POST /api/user/checkin") data = { success: true, data: { quota_awarded: 0 } };
      else throw new Error("unexpected upstream route");
      return new Response(JSON.stringify(data), { headers: { "Content-Type": "application/json" } });
    },
  });
  app.store.sites.push({ id: "resume-redaction-site", gateway: "newapi", baseUrl: "https://continuation.example.invalid", info: {} });
  await app.store.save();
  const disk = fs.readFileSync(app.store.file, "utf8");
  const context = app.engine.context.bind(app.engine);
  t.mock.method(app.engine, "context", (...args) => {
    ctx = context(...args);
    const clear = ctx.clearSecrets;
    ctx.clearSecrets = () => { clears++; clear(); };
    return ctx;
  });
  await new Promise((resolve) => app.server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => app.server.close(resolve)));
  let cookie = "";
  const body = { siteId: "resume-redaction-site", authMode: "password", username: "operator", password: "synthetic-password" };
  const call = async (endpoint, input) => {
    const response = await fetch(`http://127.0.0.1:${app.server.address().port}/api/accounts/${endpoint}`, {
      method: "POST", headers: { "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}) }, body: JSON.stringify({ ...body, ...input }),
    });
    cookie = response.headers.getSetCookie()[0]?.split(";")[0] || cookie;
    assert.equal(response.status, 200);
    return response.json();
  };
  const first = await call("preview", { code: firstSecrets[0], turnstile: firstSecrets[1] });
  assert.equal(first.needTurnstile, true);
  assert.equal(clears, 0, "a retained continuation must keep its first-request accumulator");
  const retained = ctx;
  const second = await call("preview", { code: "NEXT-CODE", turnstile: "fresh-factor-answer" });
  assert.equal(ctx, retained);
  assert.equal(second.ok, false);
  assert.equal(second.needCode, true);
  assert.equal(logins, 1, "resume retains the original pending authentication");
  assert.equal(clears, 0);
  for (const value of allSecrets) assert.equal(JSON.stringify({ first, second, logs }).includes(value), false, value);
  assert.match(second.message, /verification rejected/);
  const done = await call("checkin-once", { code: "LAST-CODE" });
  assert.equal(done.ok, true, done.message);
  assert.equal(clears, 1, "successful one-off discard releases the full accumulated scope");
  assert.equal(ctx.creds.turnstile, "");
  assert.equal(ctx.safeMessage(firstSecrets[1]), firstSecrets[1], "the disposed scope no longer retains prior one-time input");
  assert.equal(app.store.accounts.length, 0);
  assert.equal(app.engine.pending.size, 0);
  assert.equal(fs.readFileSync(app.store.file, "utf8"), disk);
});

for (const failed of [false, true]) {
  test(`unsaved ${failed ? "errors" : "status fields"} redact transient credentials without saving`, async (t) => {
    const values = ["短密码 空格", "abc", "xyz", "JBSWY3DPEHPK3PXP", "human-answer", "ABCD-EF12"];
    const message = `upstream diagnostic ${values.join(" | ")}`;
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "gc-parity-redaction-"));
    const logs = [];
    const app = createApp({
      config: { dataDir, webDir: path.join(dataDir, "web"), adminPassword: "", secretKey: "", timezone: "Asia/Shanghai", renewAheadMinutes: 30, requestTimeoutMs: 5000 },
      log: { log: (...args) => logs.push(args), warn: (...args) => logs.push(args), error: (...args) => logs.push(args) },
      fetchImpl: async () => new Response(JSON.stringify(failed
        ? { code: 400, message }
        : { code: 0, data: { can_checkin: true, checked_in: false, balance: 12.5, message } }), {
        status: failed ? 400 : 200, headers: { "Content-Type": "application/json" },
      }),
    });
    app.store.sites.push({ id: "ephemeral-site", gateway: "sub2api", baseUrl: "https://ephemeral.example.invalid" });
    await app.store.save();
    const before = fs.readFileSync(app.store.file, "utf8");
    let writes = 0;
    const original = app.store.save.bind(app.store);
    app.store.save = (...args) => { writes += 1; return original(...args); };
    await new Promise((resolve) => app.server.listen(0, "127.0.0.1", resolve));
    t.after(() => new Promise((resolve) => app.server.close(resolve)));
    const response = await fetch(`http://127.0.0.1:${app.server.address().port}/api/accounts/preview`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        siteId: "ephemeral-site", authMode: "token", password: values[0], accessToken: values[1],
        refreshToken: values[2], totp: values[3], turnstile: values[4], code: values[5],
      }),
    });
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.ok, !failed);
    const output = JSON.stringify({ result, logs, activity: app.store.state.activity });
    for (const secret of values) assert.equal(output.includes(secret), false, `secret must not escape: ${secret}`);
    assert.match(failed ? result.message : result.status.message, /upstream diagnostic/);
    assert.equal(writes, 0);
    assert.equal(app.store.accounts.length, 0);
    assert.equal(app.engine.pending.size, 0);
    assert.equal(fs.readFileSync(app.store.file, "utf8"), before);
  });
}
