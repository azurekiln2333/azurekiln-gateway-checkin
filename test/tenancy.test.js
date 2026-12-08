import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SecretBox } from "../server/crypto.js";
import { WorkspaceSupervisor } from "../server/tenancy.js";

const principal = { issuer: "https://identity.example.invalid", sub: "../private-subject", name: "First user" };
function fixture(t, config = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "gc-tenancy-"));
  const box = SecretBox.load(dataDir);
  const apps = [];
  const appFactory = (options) => {
    const events = [];
    const app = {
      options, events, engine: { locks: new Map(), batch: { running: false } },
      handle: async () => {},
      scheduler: { start: () => events.push("start"), stop: () => events.push("stop"), tick: async () => {
        await app.tickGate?.promise;
        app.engine.batch.running = false;
        events.push("tick-finished");
      } },
      notifications: { flush: async () => events.push("flush") },
      store: { writing: Promise.resolve(), save: async () => events.push("save") },
      close: () => events.push("close"),
    };
    apps.push(app);
    return app;
  };
  const options = { config: { dataDir, ...config }, box, appFactory };
  const supervisor = new WorkspaceSupervisor(options);
  t.after(() => supervisor.close().catch(() => {}));
  return { dataDir, box, apps, supervisor, options };
}

test("workspace registry serializes first login, encrypts identity and restores every opaque mapping", async (t) => {
  const h = fixture(t);
  await h.supervisor.init();
  const [first, same] = await Promise.all([h.supervisor.ensure(principal), h.supervisor.ensure(principal)]);
  assert.equal(first.id, same.id);
  assert.match(first.id, /^ws_[a-f0-9]{24}$/);
  const otherIssuer = await h.supervisor.ensure({ ...principal, issuer: "https://other.example.invalid" });
  assert.notEqual(otherIssuer.id, first.id);
  assert.equal(h.apps[0].options.config.dataDir, h.dataDir, "legacy stays in the original data directory");
  assert.equal(h.apps[1].options.workspaceRegistry, h.supervisor);
  const raw = fs.readFileSync(h.supervisor.registryFile, "utf8");
  assert.equal(raw.includes(principal.sub), false);
  assert.equal(raw.includes(principal.issuer), false);
  assert.deepEqual(Object.keys(h.supervisor.list()[1]).sort(), ["displayName", "id", "kind"]);
  await h.supervisor.close();
  const restored = new WorkspaceSupervisor(h.options);
  t.after(() => restored.close());
  await restored.start();
  assert.equal((await restored.ensure(principal)).id, first.id);
  assert.equal(restored.graphs.size, 3);
  for (const { app } of restored.graphs.values()) assert.ok(app.events.includes("start"), "restored workspaces schedule without a browser login");
});

test("failed registry publication stops and disposes its graph without publishing an identity", async (t) => {
  const h = fixture(t);
  await h.supervisor.start();
  const rename = fs.renameSync;
  const failure = Object.assign(new Error("synthetic registry failure"), { code: "EACCES" });
  const spy = t.mock.method(fs, "renameSync", (...args) => {
    if (args[1] === h.supervisor.registryFile) throw failure;
    return rename(...args);
  });
  await assert.rejects(h.supervisor.ensure(principal), (error) => error === failure);
  assert.deepEqual(h.apps[1].events, ["start", "stop", "close"]);
  assert.equal(h.supervisor.graphs.size, 1);
  assert.equal(h.supervisor.list().length, 1);
  spy.mock.restore();
  const retried = await h.supervisor.ensure(principal);
  assert.equal(h.supervisor.get(retried.id).kind, "user");
});

test("shutdown waits for an in-flight tick and queued account write before flush and disposal", async (t) => {
  const h = fixture(t);
  await h.supervisor.init();
  const graph = h.supervisor.graph("legacy");
  const gate = Promise.withResolvers();
  const lock = gate.promise.then(() => { graph.events.push("operation-finished"); graph.engine.locks.clear(); });
  graph.engine.locks.set("account", lock);
  graph.engine.batch.running = true;
  graph.tickGate = gate;
  const tick = graph.scheduler.tick();
  let closed = false;
  const closing = h.supervisor.close().then(() => { closed = true; });
  await new Promise(setImmediate);
  assert.equal(closed, false);
  assert.deepEqual(graph.events, ["stop"]);
  gate.resolve();
  await tick;
  await closing;
  assert.deepEqual(graph.events, ["stop", "operation-finished", "tick-finished", "flush", "save", "close"]);
});

test("shutdown disposes every graph even when a notification flush fails", async (t) => {
  const h = fixture(t);
  await h.supervisor.init();
  await h.supervisor.ensure(principal);
  h.apps[0].notifications.flush = async () => { throw new Error("synthetic flush failure"); };
  await assert.rejects(h.supervisor.close(), AggregateError);
  for (const app of h.apps) {
    assert.ok(app.events.includes("close"));
    assert.ok(app.events.includes("save"), "a notification error does not prevent the final account save");
  }
});

test("corrupt registry fails closed instead of recreating tenant mappings", async (t) => {
  const h = fixture(t);
  fs.mkdirSync(path.dirname(h.supervisor.registryFile), { recursive: true });
  fs.writeFileSync(h.supervisor.registryFile, "{broken");
  await assert.rejects(h.supervisor.init(), /registry is unreadable/);
  assert.equal(h.apps.length, 0);
});
