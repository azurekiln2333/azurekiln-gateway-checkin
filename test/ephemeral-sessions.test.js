import { test } from "node:test";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { EphemeralSessions } from "../server/ephemeral-sessions.js";

const binding = (caller = "operator-a", site = "test-site-a", credential = "test-password-a") => (
  JSON.stringify([caller, site, credential])
);
const empty = () => ({ ctx: {} });
const read = ({ ctx }) => ctx.session;

test("unsaved session progress is available only to the same caller, site and credentials", async (t) => {
  const sessions = new EphemeralSessions();
  t.after(() => sessions.close());

  await sessions.run(binding(), empty, ({ ctx }) => {
    ctx.session = "synthetic-rotated-session";
  });
  assert.equal(await sessions.run(binding(), empty, read), "synthetic-rotated-session");
  for (const other of [binding("operator-b"), binding(undefined, "test-site-b"), binding(undefined, undefined, "test-password-b")]) {
    assert.equal(await sessions.run(other, empty, read), undefined);
  }
});

test("reads do not extend the lifetime of an unsaved session", async (t) => {
  let now = 0;
  const sessions = new EphemeralSessions({ now: () => now });
  t.after(() => sessions.close());

  await sessions.run(binding(), empty, ({ ctx }) => { ctx.session = "verified"; });
  now = 299999;
  assert.equal(await sessions.run(binding(), empty, read), "verified");
  now = 300000;
  assert.equal(await sessions.run(binding(), empty, read), undefined);
});

test("same binding waits for active work and sees its new session", async (t) => {
  const sessions = new EphemeralSessions();
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  t.after(() => {
    release.resolve();
    sessions.close();
  });

  const login = sessions.run(binding(), empty, async ({ ctx }) => {
    entered.resolve();
    await release.promise;
    ctx.session = "rotated";
  });
  await entered.promise;

  const continued = sessions.run(binding(), empty, read);
  release.resolve();
  await login;
  assert.equal(await continued, "rotated");
});

test("queued work cannot reuse a context discarded by the preceding request", async (t) => {
  const sessions = new EphemeralSessions();
  const release = Promise.withResolvers();
  t.after(() => {
    release.resolve();
    sessions.close();
  });

  const done = sessions.run(binding(), empty, async ({ ctx }, { discard }) => {
    ctx.session = "completed";
    await release.promise;
    discard();
  });
  const next = sessions.run(binding(), empty, read);
  release.resolve();
  await done;
  assert.equal(await next, undefined);
});

test("capacity preserves an active session through expiry and releases it afterward", async (t) => {
  let now = 0;
  const sessions = new EphemeralSessions({ maxEntries: 1, now: () => now });
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  t.after(() => {
    release.resolve();
    sessions.close();
  });

  const login = sessions.run(binding(), empty, async ({ ctx }) => {
    ctx.session = "expires-while-active";
    entered.resolve();
    await release.promise;
  });
  await entered.promise;
  const next = sessions.run(binding(), empty, read);
  await assert.rejects(sessions.run(binding("operator-b"), empty, read), { code: "EPHEMERAL_CAPACITY" });
  now = 300000;
  await assert.rejects(sessions.run(binding("operator-b"), empty, read), { code: "EPHEMERAL_CAPACITY" });

  release.resolve();
  await login;
  assert.equal(await next, undefined);
  now += 300000;
  assert.equal(await sessions.run(binding("operator-b"), empty, read), undefined);
});

test("idle sessions expire without another request for the original binding", async (t) => {
  // A fixed clock prevents new admissions from sweeping the value themselves.
  const sessions = new EphemeralSessions({ ttlMs: 20, maxEntries: 1, now: () => 0 });
  t.after(() => sessions.close());

  await sessions.run(binding(), empty, read);
  await assert.rejects(sessions.run(binding("operator-b"), empty, read), { code: "EPHEMERAL_CAPACITY" });
  await delay(30);
  assert.equal(await sessions.run(binding("operator-b"), empty, read), undefined);
});

test("a failed verification can retry in the same context", async (t) => {
  const sessions = new EphemeralSessions();
  t.after(() => sessions.close());

  await assert.rejects(sessions.run(binding(), empty, ({ ctx }) => {
    ctx.pending = "synthetic-flow";
    throw new Error("invalid code");
  }), /invalid code/);
  const pending = await sessions.run(binding(), empty, ({ ctx }) => ctx.pending);
  assert.equal(pending, "synthetic-flow");
});

test("discarding a failed operation frees the bounded slot", async (t) => {
  const sessions = new EphemeralSessions({ maxEntries: 1 });
  t.after(() => sessions.close());

  await assert.rejects(sessions.run(binding(), empty, ({ ctx }, { discard }) => {
    ctx.session = "unusable";
    discard();
    throw new Error("session invalid");
  }), /session invalid/);
  assert.equal(await sessions.run(binding("operator-b"), empty, read), undefined);
});

test("failed context creation leaves room for a later request", async (t) => {
  const sessions = new EphemeralSessions({ maxEntries: 1 });
  t.after(() => sessions.close());

  await assert.rejects(sessions.run(binding(), () => {
    throw new Error("cannot create context");
  }, read), /cannot create context/);
  assert.equal(await sessions.run(binding("operator-b"), empty, read), undefined);
});

test("disposal retains the same accumulator across retries and clears it once on each terminal path", async (t) => {
  for (const terminal of ["discard", "expiry", "close"]) {
    let now = 0;
    const disposed = [];
    const sessions = new EphemeralSessions({ now: () => now, dispose: (value) => disposed.push(value) });
    t.after(() => sessions.close());
    const value = { ctx: { accumulator: new Set(["first-secret"]) } };
    await sessions.run(binding(), () => value, () => {});
    await sessions.run(binding(), empty, (retained) => {
      assert.equal(retained, value);
      assert.deepEqual([...retained.ctx.accumulator], ["first-secret"]);
    });
    assert.equal(disposed.length, 0, "ordinary request completion cannot dispose continuation secrets");
    if (terminal === "discard") await sessions.run(binding(), empty, (_, { discard }) => discard());
    else if (terminal === "close") sessions.close();
    else { now = 300000; await sessions.run(binding(), empty, () => {}); }
    assert.equal(disposed.filter((item) => item === value).length, 1);
    sessions.close();
    assert.equal(disposed.filter((item) => item === value).length, 1, "one owner is disposed once");
  }
});

test("expiry or shutdown cannot clear a secret accumulator while its request is active", async () => {
  for (const terminal of ["expiry", "close"]) {
    let now = 0;
    let disposals = 0;
    const sessions = new EphemeralSessions({ now: () => now, dispose: () => { disposals++; } });
    const entered = Promise.withResolvers();
    const release = Promise.withResolvers();
    const active = sessions.run(binding(), empty, async () => { entered.resolve(); await release.promise; assert.equal(disposals, 0); });
    await entered.promise;
    if (terminal === "expiry") now = 300000;
    else sessions.close();
    assert.equal(disposals, 0);
    release.resolve();
    await active;
    assert.equal(disposals, 1);
    sessions.close();
  }
});

test("closing rejects queued and new work", async (t) => {
  const sessions = new EphemeralSessions();
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  t.after(() => {
    release.resolve();
    sessions.close();
  });

  const active = sessions.run(binding(), empty, async () => {
    entered.resolve();
    await release.promise;
  });
  await entered.promise;
  const queued = sessions.run(binding(), empty, () => assert.fail("queued work ran after close"));
  sessions.close();
  await assert.rejects(sessions.run(binding(), empty, read), { code: "EPHEMERAL_CLOSED" });
  release.resolve();
  await active;
  await assert.rejects(queued, { code: "EPHEMERAL_CLOSED" });
});
