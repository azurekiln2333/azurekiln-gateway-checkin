import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createApp } from "../server/index.js";
import { Store } from "../server/store.js";

for (const operation of ["preview", "checkin-once", "saved status"]) {
  test(`real Sub2API fallback discovery isolates ${operation} site metadata correctly`, async (t) => {
    const calls = [];
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "gc-ephemeral-site-"));
    const app = createApp({
      config: { dataDir: root, webDir: path.join(root, "web"), secretKey: "", adminPassword: "", timezone: "UTC", renewAheadMinutes: 30, requestTimeoutMs: 1000 },
      log: { log() {}, warn() {}, error() {} },
      fetchImpl: async (input, init = {}) => {
        const url = new URL(input);
        calls.push(`${init.method || "GET"} ${url.pathname}`);
        if (url.pathname === "/api/checkin/status") return new Response("not found", { status: 404, headers: { "Content-Type": "text/plain" } });
        if (url.pathname === "/api/v1/check-in/status") return new Response(JSON.stringify({ code: 0,
          data: { enabled: true, checked_in_today: true, today_reward: 2, balance: 5 } }), { headers: { "Content-Type": "application/json" } });
        throw new Error("no login, refresh or check-in POST belongs to discovery");
      },
    });
    const site = { id: "fallback-site", gateway: "sub2api", baseUrl: "https://fallback.example.invalid", info: { checkin: { variant: "legacy" }, preserved: { nested: true } } };
    app.store.sites.push(site);
    if (operation === "saved status") {
      const account = { id: "saved-fallback", siteId: site.id, authMode: "token", secrets: {}, history: [], enabled: true };
      app.store.setSecrets(account, { accessToken: "synthetic-fallback-access" });
      app.store.accounts.push(account);
    }
    await app.store.save();
    const before = structuredClone(app.store.state);
    const disk = fs.readFileSync(app.store.file, "utf8");
    let saves = 0;
    const save = app.store.save.bind(app.store);
    app.store.save = (...args) => { saves++; return save(...args); };
    await new Promise((resolve) => app.server.listen(0, "127.0.0.1", resolve));
    t.after(() => new Promise((resolve) => app.server.close(resolve)));
    const response = await fetch(`http://127.0.0.1:${app.server.address().port}/api/accounts/${operation === "saved status" ? "saved-fallback/status" : operation}`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ siteId: site.id, authMode: "token", accessToken: "synthetic-fallback-access" }),
    });
    const result = await response.json();
    assert.equal(response.status, 200, JSON.stringify(result));
    assert.equal(result.ok, true, result.message);
    assert.ok(calls.includes("GET /api/checkin/status"));
    assert.ok(calls.includes("GET /api/v1/check-in/status"));
    assert.equal(app.store.site(site.id), site);
    if (operation === "saved status") {
      assert.equal(site.info.checkin.variant, "v1", "saved context still learns on the actual live descriptor");
      assert.ok(saves > 0);
      assert.equal(new Store(root, app.store.box).site(site.id).info.checkin.variant, "v1");
    } else {
      assert.equal(result.status.checkedIn, true);
      assert.deepEqual(app.store.state, before, "full live state including nested site info is unchanged");
      assert.equal(saves, 0);
      assert.equal(fs.readFileSync(app.store.file, "utf8"), disk);
      assert.equal(app.engine.pending.size, 0);
    }
  });
}
