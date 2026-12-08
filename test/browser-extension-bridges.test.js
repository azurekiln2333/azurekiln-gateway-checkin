import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { connectPanel } from "../browser-extension/bridges.js";

const request = Object.freeze({
  version: 1, panelOrigin: "http://127.0.0.1:8799", pageNonce: "synthetic_page_nonce_123456",
  requestNonce: "synthetic_request_nonce_123456", accountId: "account-7", action: "login", kind: "login",
  siteOrigin: "https://xingchiapi.com", siteKey: "synthetic-public-sitekey",
});
const reordered = (value) => Object.fromEntries(Object.entries(value).sort(([left], [right]) => left.localeCompare(right)));
const plain = (value) => JSON.parse(JSON.stringify(value));

function event() {
  const listeners = new Set();
  return { addListener: (listener) => listeners.add(listener), removeListener: (listener) => listeners.delete(listener),
    fire: (value) => { for (const listener of [...listeners]) listener(value); }, listeners };
}

// Invoke only the serialized injected function, with Chrome-style reordered
// argument fields and the panel's original JSON insertion order. Hosted CI only.
function fixture(domRequest = request) {
  const sent = [];
  const posted = [];
  const timers = new Map();
  const listeners = new Map();
  let nextTimer = 0;
  let connections = 0;
  let disconnects = 0;
  let observer;
  const location = { href: request.panelOrigin + "/", origin: request.panelOrigin };
  const node = { isConnected: true, textContent: JSON.stringify(domRequest) };
  const port = { onMessage: event(), onDisconnect: event(), postMessage: (value) => sent.push(plain(value)),
    disconnect: () => { disconnects++; port.onDisconnect.fire(); } };
  const page = { location,
    addEventListener(type, listener) { if (!listeners.has(type)) listeners.set(type, new Set()); listeners.get(type).add(listener); },
    removeEventListener(type, listener) { listeners.get(type)?.delete(listener); },
    postMessage: (value, targetOrigin) => posted.push({ value: plain(value), targetOrigin }),
  };
  page.top = page;
  class Observer {
    constructor(callback) { this.callback = callback; observer = this; }
    observe() { this.observing = true; }
    disconnect() { this.observing = false; }
  }
  class Clock extends Date { static now() { return 1000; } }
  const schedule = (callback) => { const id = ++nextTimer; timers.set(id, callback); return id; };
  const injected = vm.runInNewContext(`(${connectPanel.toString()})`, {
    window: page, location, document: { getElementById: () => node, documentElement: {} }, MutationObserver: Observer, Date: Clock,
    chrome: { runtime: { connect: ({ name }) => { connections++; assert.equal(name, `gc-verification-panel:${request.requestNonce}`); return port; } } },
    setTimeout: schedule, clearTimeout: (id) => timers.delete(id), setInterval: schedule, clearInterval: (id) => timers.delete(id),
  });
  const start = (input = reordered(request)) => injected({ request: input, expiresAt: 121000 });
  const receive = (type, patch = {}) => port.onMessage.fire({ type, pageNonce: request.pageNonce, requestNonce: request.requestNonce, ...patch });
  const connected = async (input) => { const pending = start(input); receive("connected"); return pending; };
  const result = () => receive("result", { accountId: request.accountId, action: request.action, kind: request.kind, token: "synthetic-one-use-result" });
  const clean = () => {
    assert.equal(timers.size, 0);
    assert.equal(port.onMessage.listeners.size, 0);
    assert.equal(port.onDisconnect.listeners.size, 0);
    for (const entries of listeners.values()) assert.equal(entries.size, 0);
    assert.equal(observer?.observing ?? false, false);
  };
  return { start, connected, receive, result, sent, posted, node, page, location, clean,
    connections: () => connections, disconnects: () => disconnects,
    mutate: () => observer.callback(),
    message: (data, origin = location.origin, source = page) => { for (const listener of [...(listeners.get("message") || [])]) listener({ data, origin, source }); },
  };
}

test("serialized panel bridge accepts identical fields reordered by Chrome and returns once", async () => {
  const env = fixture();
  assert.notDeepEqual(Object.keys(reordered(request)), Object.keys(request));
  assert.deepEqual(plain(await env.connected()), { url: request.panelOrigin + "/" });
  assert.equal(env.connections(), 1);
  env.result();
  env.result();
  assert.equal(env.posted.length, 1);
  assert.equal(env.posted[0].targetOrigin, request.panelOrigin);
  assert.deepEqual(env.posted[0].value, { channel: "gc-verification-result", request, token: "synthetic-one-use-result" });
  assert.equal(env.disconnects(), 1);
  env.clean();
});

for (const field of Object.keys(request)) {
  test(`serialized panel bridge rejects a changed ${field} before connecting`, async () => {
    const changed = { ...request, [field]: typeof request[field] === "number" ? 2 : request[field] + "-changed" };
    const env = fixture(changed);
    assert.equal(await env.start(), null);
    assert.equal(env.connections(), 0);
    assert.deepEqual(env.posted, []);
    env.clean();
  });
  test(`serialized panel bridge rejects missing ${field} before connecting`, async () => {
    const missing = { ...request }; delete missing[field];
    const env = fixture(missing);
    assert.equal(await env.start(), null);
    assert.equal(env.connections(), 0);
    env.clean();
  });
}

for (const actual of [{ ...request, extra: "unapproved" }, { ...request, version: "1" }, null, [], { ...request, accountId: { value: request.accountId } }]) {
  test(`serialized panel bridge rejects extra, non-primitive or malformed fields (${JSON.stringify(actual)})`, async () => {
    const env = fixture(actual);
    assert.equal(await env.start(), null);
    assert.equal(env.connections(), 0);
    env.clean();
  });
}

test("serialized panel bridge requires an exact injected schema too", async () => {
  for (const input of [{ ...request, extra: "unapproved" }, Object.fromEntries(Object.entries(request).filter(([key]) => key !== "siteKey"))]) {
    const env = fixture(input);
    assert.equal(await env.start(input), null);
    assert.equal(env.connections(), 0);
    env.clean();
  }
});

test("an invented replacement key cannot satisfy the exact field count", async () => {
  const { siteKey, ...otherFields } = request;
  const env = fixture({ ...otherFields, inventedSiteKey: siteKey });
  assert.equal(await env.start(), null);
  assert.equal(env.connections(), 0);
  env.clean();
});

test("reordered live JSON retains the connection but a changed field cancels and cleans it", async () => {
  const env = fixture();
  await env.connected();
  env.node.textContent = JSON.stringify(reordered(request));
  env.mutate();
  assert.equal(env.disconnects(), 0);
  env.node.textContent = JSON.stringify({ ...request, accountId: "another-account" });
  env.mutate();
  assert.deepEqual(env.sent, [{ type: "cancel", pageNonce: request.pageNonce, requestNonce: request.requestNonce }]);
  assert.equal(env.disconnects(), 1);
  env.result();
  assert.deepEqual(env.posted, [], "a changed document request cannot receive the old answer");
  env.clean();
});

test("serialized bridge preserves source, origin and nonce binding for cancellation", async () => {
  const env = fixture();
  await env.connected();
  const cancel = { channel: "gc-verification-cancel", pageNonce: request.pageNonce, requestNonce: request.requestNonce };
  env.message(cancel, "https://evil.example");
  env.message(cancel, request.panelOrigin, {});
  env.message({ ...cancel, requestNonce: "other-request" });
  assert.equal(env.disconnects(), 0);
  env.message(cancel);
  assert.equal(env.posted[0].value.error, "CANCELLED");
  assert.equal(env.disconnects(), 1);
  env.clean();
});
