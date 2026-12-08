import { test } from "node:test";
import assert from "node:assert/strict";
import { ExtensionController, installWorker } from "../browser-extension/worker.js";

const request = { version: 1, panelOrigin: "http://127.0.0.1:8799", siteOrigin: "https://xingchiapi.com", siteKey: "public-key",
  accountId: "account-7", action: "login", kind: "login", pageNonce: "abcdefghijklmnopqrstuvwx", requestNonce: "zyxwvutsrqponmlkjihgfedc" };
const event = () => { const listeners = new Set(); return { addListener: (fn) => listeners.add(fn), removeListener: (fn) => listeners.delete(fn),
  fire: (...args) => { for (const fn of [...listeners]) fn(...args); }, listeners }; };
const deferred = () => { let resolve; const promise = new Promise((done) => { resolve = done; }); return { promise, resolve }; };
const settle = () => new Promise((resolve) => setImmediate(resolve));

function fixture({ nativeTimers = false } = {}) {
  let active = 4;
  let now = 1000;
  const calls = [];
  const sent = [];
  const removed = [];
  const timers = new Map();
  const widget = deferred();
  const documents = new Map([[4, { documentId: "panel-doc", url: request.panelOrigin + "/" }], [9, { documentId: "upstream-doc", url: request.siteOrigin + "/login" }]]);
  const port = { name: `gc-verification-panel:${request.requestNonce}`,
    sender: { tab: { id: 4 }, documentId: "panel-doc", frameId: 0, url: request.panelOrigin + "/" },
    onMessage: event(), onDisconnect: event(), postMessage: (value) => sent.push(value), disconnect() { this.onDisconnect.fire(); } };
  let controller;
  const api = {
    runtime: { id: "test-extension", getURL: (file) => `chrome-extension://test-extension/${file}`, onConnect: event(), onMessage: event() },
    tabs: { query: async () => [{ id: active }], remove: async (tabId) => { removed.push(tabId); }, onRemoved: event(), onUpdated: event() },
    windows: { create: async (options) => { calls.push({ popup: options }); return { tabs: [{ id: 9, status: "complete" }] }; } },
    scripting: { executeScript: async (options) => {
      calls.push(options);
      const { tabId } = options.target;
      const doc = documents.get(tabId);
      if (!doc || (options.target.documentIds && options.target.documentIds[0] !== doc.documentId)) throw new Error("document gone");
      let result;
      switch (options.func.name) {
        case "readPanelRequest": result = { url: doc.url, request: structuredClone(request) }; break;
        case "readDocument": result = { url: doc.url }; break;
        case "connectPanel": controller.connect(port); result = { url: doc.url }; break;
        case "runOwnedWidget": result = await widget.promise; break;
        case "cancelOwnedWidget": result = true; break;
        default: throw new Error("unexpected injection");
      }
      return [{ frameId: 0, documentId: doc.documentId, result }];
    } },
  };
  controller = new ExtensionController(api, { now: () => now, nonce: () => "review-id",
    ...(nativeTimers ? {} : { setTimer: (fn) => { timers.set(1, fn); return 1; }, clearTimer: (id) => timers.delete(id) }) });
  const open = async () => { const review = await controller.inspect(); await controller.approve(review.reviewId, "panel"); };
  const arm = async () => { await open(); active = 9; const review = await controller.inspect(); await controller.approve(review.reviewId, "upstream"); };
  return { api, controller, calls, sent, removed, timers, port, widget, documents, open, arm,
    active: (id) => { active = id; }, now: (value) => { now = value; } };
}

test("default expiry timers preserve the browser global receiver during approval and cleanup", async () => {
  const originalSet = globalThis.setTimeout;
  const originalClear = globalThis.clearTimeout;
  const timers = new Map();
  let nextTimer = 0;
  const receivers = [];
  const environments = [];
  globalThis.setTimeout = function (callback, timeout) {
    assert.equal(this, globalThis, "native browser setTimeout rejects a controller receiver");
    receivers.push("set");
    assert.equal(timeout, 120000);
    const id = ++nextTimer;
    timers.set(id, callback);
    return id;
  };
  globalThis.clearTimeout = function (id) {
    assert.equal(this, globalThis, "native browser clearTimeout rejects a controller receiver");
    receivers.push("clear");
    timers.delete(id);
  };
  try {
    const completed = fixture({ nativeTimers: true });
    environments.push(completed);
    await completed.arm();
    completed.widget.resolve({ requestNonce: request.requestNonce, token: "synthetic-default-timer-answer" });
    await settle();
    assert.equal(completed.sent.filter((item) => item.type === "result").length, 1);
    assert.equal(completed.controller.operation, null);
    assert.deepEqual(completed.removed, [9]);
    assert.equal(timers.size, 0);

    const cancelled = fixture({ nativeTimers: true });
    environments.push(cancelled);
    await cancelled.open();
    await cancelled.controller.cancel();
    assert.equal(cancelled.sent.at(-1).error, "CANCELLED");
    assert.equal(cancelled.controller.operation, null);
    assert.deepEqual(cancelled.removed, [9]);
    assert.equal(timers.size, 0);
    assert.deepEqual(receivers, ["set", "clear", "set", "clear"]);
  } finally {
    try {
      for (const env of environments) await env.controller.cancel();
    } finally {
      globalThis.setTimeout = originalSet;
      globalThis.clearTimeout = originalClear;
    }
  }
});

test("worker opens only the exact approved upstream and uses browser document IDs for two approvals", async () => {
  const env = fixture();
  const review = await env.controller.inspect();
  assert.equal(review.type, "panel");
  await env.controller.approve(review.reviewId, "panel");
  assert.deepEqual(env.calls.find((call) => call.popup).popup, { url: "https://xingchiapi.com/login", type: "normal", width: 520, height: 760 });
  assert.deepEqual(env.calls.find((call) => call.func?.name === "connectPanel").target, { tabId: 4, documentIds: ["panel-doc"] });
  assert.equal(env.controller.broker.snapshot().upstream, null, "opening a popup never injects a widget");
  await env.controller.cancel();
});

test("changed active tab, same-origin reload and replay cannot approve the reviewed panel", async () => {
  for (const mutation of ["tab", "reload", "replay"]) {
    const env = fixture();
    const review = await env.controller.inspect();
    if (mutation === "tab") env.active(7);
    if (mutation === "reload") env.documents.get(4).documentId = "reloaded";
    if (mutation === "replay") { await env.controller.approve(review.reviewId, "panel"); await env.controller.cancel(); }
    await assert.rejects(env.controller.approve(review.reviewId, "panel"));
    assert.equal(env.controller.broker.snapshot(), null);
  }
});

test("only the exact browser-supplied panel sender can connect its isolated bridge", async () => {
  for (const patch of [{ documentId: "other" }, { frameId: 1 }, { tab: { id: 5 } }, { url: "https://evil.example/" }]) {
    const env = fixture();
    env.controller.broker.begin({ panel: { tabId: 4, documentId: "panel-doc", frameId: 0, url: request.panelOrigin + "/" }, request, userGesture: true });
    let disconnected = false;
    env.controller.connect({ ...env.port, sender: { ...env.port.sender, ...patch }, disconnect: () => { disconnected = true; } });
    assert.equal(disconnected, true);
    assert.equal(env.controller.panelPort, null);
    await env.controller.cancel();
  }
});

test("MAIN callback IPC returns a single bound answer only to the original panel port", async () => {
  const env = fixture();
  await env.arm();
  const injection = env.calls.find((call) => call.func?.name === "runOwnedWidget");
  assert.equal(injection.world, "MAIN");
  assert.deepEqual(injection.target, { tabId: 9, documentIds: ["upstream-doc"] });
  assert.deepEqual(injection.args[0], { siteKey: request.siteKey, requestNonce: request.requestNonce, expiresAt: 121000 });
  env.widget.resolve({ requestNonce: request.requestNonce, token: "synthetic-single-use-answer" });
  await settle();
  assert.equal(env.controller.broker.snapshot(), null, "delete before panel delivery");
  assert.equal(env.sent.filter((item) => item.type === "result").length, 1);
  assert.deepEqual(env.sent.at(-1), { type: "result", pageNonce: request.pageNonce, requestNonce: request.requestNonce,
    accountId: request.accountId, action: request.action, kind: request.kind, token: "synthetic-single-use-answer" });
  assert.deepEqual(env.removed, [9]);
  assert.equal(env.timers.size, 0);
});

for (const failure of ["cancel", "reload-panel", "reload-popup", "close-popup", "port-lost", "restart", "expire", "wrong-nonce", "invalid-token"]) {
  test(`worker fails closed without releasing a token after ${failure}`, async () => {
    const env = fixture();
    await env.arm();
    if (failure === "cancel") await env.controller.cancel();
    if (failure === "reload-panel") env.controller.onTabUpdated(4, { status: "loading" });
    if (failure === "reload-popup") env.controller.onTabUpdated(9, { status: "loading" });
    if (failure === "close-popup") env.controller.onTabRemoved(9);
    if (failure === "port-lost") env.port.onDisconnect.fire();
    if (failure === "restart") env.controller.broker.restart();
    if (failure === "expire") env.now(121001);
    env.widget.resolve({ requestNonce: failure === "wrong-nonce" ? "wrong" : request.requestNonce,
      token: failure === "invalid-token" ? "invalid with spaces" : "must-not-be-delivered" });
    await settle();
    assert.equal(env.sent.filter((item) => item.type === "result").length, 0);
    assert.equal(env.controller.broker.snapshot(), null);
  });
}

test("an old cancelled widget result or rejection cannot cancel a newer operation", async () => {
  for (const result of [{ requestNonce: request.requestNonce, error: "WIDGET_ERROR" },
    { requestNonce: "stale-request", token: "stale-answer" }]) {
    const env = fixture();
    await env.arm();
    await env.controller.cancel();
    env.active(4);
    await env.open();
    const operationB = env.controller.operation;
    const messagesBefore = env.sent.length;
    env.widget.resolve(result);
    await settle();
    assert.equal(env.controller.operation, operationB);
    assert.equal(env.controller.broker.snapshot().request.accountId, request.accountId);
    assert.equal(env.sent.length, messagesBefore, "A cannot send errors to B's port");
    assert.deepEqual(env.removed, [9], "A cannot close B's popup");
    await env.controller.cancel();
  }
});

test("the absolute expiry timer cleans the exact port, widget and popup after broker eviction", async () => {
  const env = fixture();
  await env.arm();
  env.now(121000);
  [...env.timers.values()][0]();
  await settle();
  assert.equal(env.controller.broker.snapshot(), null);
  assert.equal(env.controller.operation, null);
  assert.equal(env.port.onMessage.listeners.size, 0);
  assert.equal(env.port.onDisconnect.listeners.size, 0);
  assert.equal(env.sent.at(-1).error, "EXPIRED");
  assert.equal(env.calls.filter((call) => call.func?.name === "cancelOwnedWidget").length, 1);
  assert.deepEqual(env.removed, [9]);
  env.widget.resolve({ requestNonce: request.requestNonce, token: "expired-answer" });
  await settle();
  assert.equal(env.sent.filter((item) => item.type === "result").length, 0);
});

test("content scripts, another extension document and forged sender identity cannot issue toolbar commands", async () => {
  const env = fixture();
  installWorker(env.api);
  const callback = [...env.api.runtime.onMessage.listeners][0];
  for (const sender of [{ id: "evil", url: "chrome-extension://test-extension/popup.html" },
    { id: "test-extension", url: request.panelOrigin + "/", tab: { id: 4 } },
    { id: "test-extension", url: "chrome-extension://test-extension/other.html" },
    { id: "test-extension", url: "chrome-extension://test-extension/popup.html", tab: { id: 4 } }]) {
    let replied = false;
    assert.equal(callback({ type: "approve-panel", reviewId: "fake" }, sender, () => { replied = true; }), false);
    assert.equal(replied, false);
  }
});
