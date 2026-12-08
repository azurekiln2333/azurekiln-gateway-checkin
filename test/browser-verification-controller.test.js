import { test } from "node:test";
import assert from "node:assert/strict";
import { createVerificationController } from "../web/src/verification.js";

function fixture() {
  let time = 1000;
  let seq = 0;
  const handlers = new Map();
  const timers = new Map();
  const nodes = new Map();
  const sent = [];
  const win = {
    location: { origin: "http://127.0.0.1:8876", href: "http://127.0.0.1:8876/" },
    addEventListener(type, handler) { if (!handlers.has(type)) handlers.set(type, new Set()); handlers.get(type).add(handler); },
    removeEventListener(type, handler) { handlers.get(type)?.delete(handler); },
    postMessage(data, targetOrigin) { sent.push({ data, targetOrigin }); },
  };
  const doc = {
    getElementById: (id) => nodes.get(id) || null,
    createElement: () => ({ isConnected: false, remove() { nodes.delete(this.id); this.isConnected = false; } }),
    body: { appendChild(node) { nodes.set(node.id, node); node.isConnected = true; } },
  };
  const controller = createVerificationController({ window: win, document: doc, now: () => time,
    nonce: () => `nonce_${String(++seq).padStart(32, "0")}`, setTimer: (fn) => { const id = ++seq; timers.set(id, fn); return id; },
    clearTimer: (id) => timers.delete(id) });
  const options = { site: { baseUrl: "https://runanytime.hxi.me", info: { turnstileSiteKey: "public-key" } },
    accountId: "saved-account", action: "checkin", kind: "login" };
  const emit = (type, event) => { for (const handler of [...(handlers.get(type) || [])]) handler(event); };
  const request = () => JSON.parse(doc.getElementById("gc-verification-request").textContent);
  const deliver = (data, patch = {}) => emit("message", { source: win, origin: win.location.origin, data, ...patch });
  const complete = (patch = {}, event = {}) => deliver({ channel: "gc-verification-result", request: { ...request(), ...patch }, token: "fresh-answer" }, event);
  return { controller, options, win, doc, sent, timers, emit, request, deliver, complete, advance: (ms) => { time += ms; } };
}

test("controller publishes only the exact bounded request and consumes before resuming", async () => {
  const f = fixture();
  const states = [];
  f.controller.subscribeVerification((state) => states.push(state));
  const pending = f.controller.requestVerification(f.options);
  const request = f.request();
  assert.deepEqual(Object.keys(request).sort(), ["version", "panelOrigin", "pageNonce", "requestNonce", "accountId", "action", "kind", "siteOrigin", "siteKey"].sort());
  assert.equal(f.doc.getElementById("gc-verification-request").type, "application/json");
  assert.equal(request.action, "checkin", "original operation is separate from the current login challenge");
  assert.equal(request.kind, "login");
  assert.equal(states.at(-1).expiresAt, 121000);
  let resumed = 0;
  const result = pending.then((token) => {
    resumed += 1;
    assert.equal(f.doc.getElementById("gc-verification-request"), null);
    assert.equal(f.controller.snapshot(), null);
    return token;
  });
  f.complete();
  f.deliver({ channel: "gc-verification-result", request, token: "replayed-answer" });
  assert.equal(await result, "fresh-answer");
  assert.equal(resumed, 1);
  assert.equal(JSON.stringify(states).includes("fresh-answer"), false, "observable state never contains a result token");
  assert.equal(f.timers.size, 0);
});

for (const [name, patch, event] of [
  ["origin", {}, { origin: "https://attacker.invalid" }], ["source", {}, { source: {} }],
  ["page nonce", { pageNonce: "other-page-nonce" }], ["request nonce", { requestNonce: "other-request-nonce" }],
  ["account", { accountId: "another-account" }], ["action", { action: "login" }], ["kind", { kind: "checkin" }],
  ["site origin", { siteOrigin: "https://xingchiapi.com" }], ["sitekey", { siteKey: "another-key" }],
  ["extra field", { token: "must-not-be-in-request" }],
]) {
  test(`controller ignores a forged ${name} without resuming the pending operation`, async () => {
    const f = fixture();
    let resolved = false;
    const pending = f.controller.requestVerification(f.options).then((token) => { resolved = true; return token; });
    f.complete(patch, event);
    await Promise.resolve();
    assert.equal(resolved, false);
    assert.ok(f.doc.getElementById("gc-verification-request"));
    f.complete();
    assert.equal(await pending, "fresh-answer");
  });
}

test("controller expiry rejects a late result even before its timer callback", async () => {
  const f = fixture();
  const pending = f.controller.requestVerification(f.options);
  const rejected = assert.rejects(pending, { code: "EXPIRED" });
  f.advance(120000);
  f.complete();
  await rejected;
  assert.equal(f.controller.snapshot(), null);
  assert.equal(f.sent.at(-1).data.channel, "gc-verification-cancel");
  assert.equal(f.sent.at(-1).targetOrigin, f.win.location.origin);
});

test("controller timeout, cancel and abort remove the request and permit a fresh retry", async () => {
  for (const exit of ["timer", "cancel", "abort", "pagehide", "navigation"]) {
    const f = fixture();
    const abort = new AbortController();
    const pending = f.controller.requestVerification({ ...f.options, signal: abort.signal });
    const rejected = assert.rejects(pending, { code: exit === "timer" ? "EXPIRED" : exit === "navigation" ? "PAGE_CHANGED" : "CANCELLED" });
    if (exit === "timer") [...f.timers.values()][0]();
    else if (exit === "abort") abort.abort();
    else if (exit === "pagehide") f.emit("pagehide", {});
    else if (exit === "navigation") { f.win.location.href += "#changed"; f.emit("hashchange", {}); }
    else f.controller.cancelVerification();
    await rejected;
    assert.equal(f.doc.getElementById("gc-verification-request"), null);
    assert.equal(f.timers.size, 0);
    const retried = f.controller.requestVerification(f.options);
    f.complete();
    assert.equal(await retried, "fresh-answer");
  }
});

test("controller rejects missing keys, unsupported/check-in gates and concurrent requests without publishing another intent", async () => {
  const f = fixture();
  await assert.rejects(f.controller.requestVerification({ ...f.options, kind: "checkin",
    site: { ...f.options.site, baseUrl: "https://xingchiapi.com" } }), { code: "CHECKIN_FAIL_CLOSED" });
  await assert.rejects(f.controller.requestVerification({ ...f.options, site: { baseUrl: f.options.site.baseUrl, info: {} } }), { code: "SITEKEY_MISSING" });
  await assert.rejects(f.controller.requestVerification({ ...f.options, site: { ...f.options.site, baseUrl: "https://attacker.invalid" } }), { code: "UNSUPPORTED_SITE" });
  assert.equal(f.controller.snapshot(), null);
  const pending = f.controller.requestVerification(f.options);
  const before = f.request();
  await assert.rejects(f.controller.requestVerification({ ...f.options, accountId: "another" }), { code: "BUSY" });
  assert.deepEqual(f.request(), before);
  f.complete();
  await pending;
});

for (const action of ["checkin", "checkin-once"]) {
  test(`Runanytime ${action} obtains fresh B for the original operation and rejects spent login A`, async () => {
    const f = fixture();
    const first = f.controller.requestVerification({ ...f.options, action, kind: "login" });
    const requestA = f.request();
    f.deliver({ channel: "gc-verification-result", request: requestA, token: "synthetic-login-answer-A" });
    assert.equal(await first, "synthetic-login-answer-A");
    const second = f.controller.requestVerification({ ...f.options, action, kind: "checkin" });
    const requestB = f.request();
    assert.equal(requestB.pageNonce, requestA.pageNonce);
    assert.notEqual(requestB.requestNonce, requestA.requestNonce);
    assert.equal(requestB.action, action);
    assert.equal(requestB.kind, "checkin");
    assert.equal(requestB.siteOrigin, "https://runanytime.hxi.me");
    assert.equal(f.doc.getElementById("gc-verification-request").textContent.includes("synthetic-login-answer-A"), false);
    let resumed = 0;
    const result = second.then((token) => { resumed += 1; return token; });
    f.deliver({ channel: "gc-verification-result", request: requestA, token: "synthetic-login-answer-A" });
    await Promise.resolve();
    assert.equal(resumed, 0);
    assert.deepEqual(f.controller.snapshot().request, requestB);
    f.deliver({ channel: "gc-verification-result", request: requestB, token: "synthetic-checkin-answer-B" });
    assert.equal(await result, "synthetic-checkin-answer-B");
    f.deliver({ channel: "gc-verification-result", request: requestB, token: "synthetic-checkin-answer-B" });
    assert.equal(resumed, 1);
    assert.equal(f.controller.snapshot(), null);
    assert.equal(f.doc.getElementById("gc-verification-request"), null);
  });
}

for (const action of ["login", "refresh", "status", "save", "preview"]) {
  test(`Runanytime check-in widget remains closed for unrelated ${action}`, async () => {
    const f = fixture();
    await assert.rejects(f.controller.requestVerification({ ...f.options, action, kind: "checkin" }), { code: "CHECKIN_FAIL_CLOSED" });
    assert.equal(f.controller.snapshot(), null);
    assert.equal(f.doc.getElementById("gc-verification-request"), null);
  });
}

for (const error of ["SESSION_LOST", "WIDGET_EXPIRED", "untrusted upstream detail"]) {
  test(`controller maps ${error === "SESSION_LOST" || error === "WIDGET_EXPIRED" ? error : "unknown failure"} to a fixed retryable error`, async () => {
    const f = fixture();
    const pending = f.controller.requestVerification(f.options);
    const rejected = assert.rejects(pending, { code: error === "WIDGET_EXPIRED" ? error : "SESSION_LOST" });
    f.deliver({ channel: "gc-verification-result", request: f.request(), error });
    await rejected;
    assert.equal(f.controller.snapshot(), null);
  });
}

for (const token of ["", "has whitespace", "invalid\u0000value", "t".repeat(4097)]) {
  test("controller rejects invalid answer bytes and never resumes", async () => {
    const f = fixture();
    const pending = f.controller.requestVerification(f.options);
    const rejected = assert.rejects(pending, { code: "INVALID_RESULT" });
    f.deliver({ channel: "gc-verification-result", request: f.request(), token });
    await rejected;
    assert.equal(f.controller.snapshot(), null);
  });
}
