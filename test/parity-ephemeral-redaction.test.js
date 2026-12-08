import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createApp } from "../server/index.js";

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
