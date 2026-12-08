import { test } from "node:test";
import assert from "node:assert/strict";
import { REQUEST_TTL_MS, VerificationBroker, normalizeRequest, pageIdentity } from "../browser-extension/protocol.js";

const panel = { tabId: 4, documentId: "panel-document-a", frameId: 0, url: "http://127.0.0.1:8799/" };
const upstream = { tabId: 9, documentId: "upstream-document-a", frameId: 0, url: "https://xingchiapi.com/login" };
const request = (patch = {}) => ({
  version: 1, panelOrigin: "http://127.0.0.1:8799", siteOrigin: "https://xingchiapi.com", siteKey: "public-site-key",
  accountId: "account-7", action: "login", kind: "login", pageNonce: "abcdefghijklmnopqrstuvwx",
  requestNonce: "zyxwvutsrqponmlkjihgfedc", ...patch,
});
const response = (patch = {}) => ({
  upstream, requestNonce: request().requestNonce, accountId: "account-7", action: "login", kind: "login",
  token: "synthetic-single-use-response", ...patch,
});
function begin(now = Date.now) {
  const broker = new VerificationBroker({ now });
  broker.begin({ panel, request: request(), userGesture: true });
  return broker;
}
function arm(now = Date.now) {
  const broker = begin(now);
  broker.bindPopup(upstream.tabId);
  broker.arm({ upstream, userGesture: true });
  return broker;
}

test("bridge preserves only the exact schema and never invents Cloudflare action/cData", () => {
  assert.deepEqual(normalizeRequest(request()), request());
  for (const patch of [{ action: "capture" }, { cData: "nonce" }, { password: "forbidden" }, { token: "forbidden" }]) {
    assert.throws(() => normalizeRequest(request(patch)), /Unexpected bridge request field|Invalid operation binding/);
  }
  const withoutAction = request(); delete withoutAction.action;
  assert.throws(() => normalizeRequest(withoutAction), /Unexpected bridge request field/);
  assert.throws(() => normalizeRequest(request({ kind: "checkin" })), { code: "CHECKIN_FAIL_CLOSED" });
});

test("only proven HTTPS upstreams and secure or loopback panel origins are accepted", () => {
  assert.deepEqual(pageIdentity("https://panel.example/path"), { origin: "https://panel.example", path: "/path" });
  for (const panelOrigin of ["http://remote.example", "https://user:pass@panel.example", "https://panel.example/path", "https://panel.example#fragment"]) {
    assert.throws(() => normalizeRequest(request({ panelOrigin })));
  }
  for (const siteOrigin of ["https://evil.example", "https://xingchiapi.com/path", "http://xingchiapi.com"]) {
    assert.throws(() => normalizeRequest(request({ siteOrigin })));
  }
});

test("malformed account, nonce and public-key bindings are rejected", () => {
  for (const patch of [{ accountId: "" }, { accountId: "a/b" }, { requestNonce: "short" }, { pageNonce: 42 },
    { siteKey: " key " }, { siteKey: "x".repeat(257) }, { siteKey: {} }, { kind: "unknown" }]) {
    assert.throws(() => normalizeRequest(request(patch)));
  }
});

test("begin requires explicit approval and a top-level panel document ID", () => {
  const broker = new VerificationBroker();
  assert.throws(() => broker.begin({ panel, request: request(), userGesture: false }), /toolbar approval/);
  for (const patch of [{ frameId: 1 }, { documentId: "" }, { tabId: -1 }, { url: "https://wrong.example/" }]) {
    assert.throws(() => broker.begin({ panel: { ...panel, ...patch }, request: request(), userGesture: true }));
  }
  broker.begin({ panel, request: request(), userGesture: true });
  assert.throws(() => broker.begin({ panel, request: request({ accountId: "other" }), userGesture: true }), /current verification/);
});

test("same-origin panel reload, other tab, frame or nonce invalidates delivery", () => {
  const broker = begin();
  assert.equal(broker.assertPanel(panel, request().pageNonce, request().requestNonce).panel.documentId, panel.documentId);
  for (const patch of [{ documentId: "reloaded-same-origin" }, { tabId: 5 }, { frameId: 1 }, { url: "http://127.0.0.1:8799/other" }]) {
    assert.throws(() => broker.assertPanel({ ...panel, ...patch }, request().pageNonce, request().requestNonce));
  }
  assert.throws(() => broker.assertPanel(panel, "otherpageabcdefghijklmnop", request().requestNonce));
  assert.throws(() => broker.assertPanel(panel, request().pageNonce, "otherrequestabcdefghijkl"));
});

test("widget can arm only once in the exact popup after a second user gesture", () => {
  const broker = begin();
  assert.throws(() => broker.arm({ upstream, userGesture: true }), /Unbound upstream/);
  broker.bindPopup(upstream.tabId);
  assert.throws(() => broker.bindPopup(99), /Invalid popup binding/);
  assert.throws(() => broker.arm({ upstream, userGesture: false }), /upstream toolbar approval/);
  for (const patch of [{ tabId: 99 }, { documentId: "" }, { frameId: 1 }, { url: "https://xingchiapi.com/console/personal" }, { url: "https://evil.example/login" }]) {
    assert.throws(() => broker.arm({ upstream: { ...upstream, ...patch }, userGesture: true }));
  }
  broker.arm({ upstream, userGesture: true });
  assert.throws(() => broker.arm({ upstream, userGesture: true }), /fresh upstream toolbar approval/);
});

test("callback binds source document, account, kind, operation and nonce", () => {
  const broker = arm();
  for (const patch of [{ accountId: "account-8" }, { action: "checkin" }, { kind: "checkin" }, { requestNonce: "otherrequestabcdefghijkl" },
    { upstream: { ...upstream, documentId: "upstream-reload" } }, { upstream: { ...upstream, tabId: 10 } },
    { upstream: { ...upstream, url: "https://runanytime.hxi.me/login" } }]) {
    assert.throws(() => broker.consume(response(patch)));
  }
  assert.equal(broker.snapshot().request.accountId, "account-7");
});

test("response is consumed before delivery and cannot replay or cross accounts", () => {
  const broker = arm();
  const result = broker.consume(response());
  assert.equal(result.token, response().token);
  assert.equal(result.panel.documentId, panel.documentId);
  assert.equal(result.request.accountId, "account-7");
  assert.equal(broker.snapshot(), null);
  assert.throws(() => broker.consume(response()), { code: "SESSION_LOST" });
});

test("invalid result values never release a response", () => {
  const broker = arm();
  for (const token of ["", "answer with spaces", "x".repeat(4097), 42, "answer\u0000"]) {
    assert.throws(() => broker.consume(response({ token })), /Invalid one-time response/);
  }
  assert.equal(broker.snapshot().request.accountId, "account-7");
});

test("absolute 120-second expiry is not extended by reads or approval", () => {
  let now = 1000;
  const broker = begin(() => now);
  now += 110000;
  broker.bindPopup(upstream.tabId);
  broker.arm({ upstream, userGesture: true });
  assert.equal(broker.snapshot().expiresAt, 1000 + REQUEST_TTL_MS);
  now = 1000 + REQUEST_TTL_MS;
  assert.throws(() => broker.consume(response()), { code: "SESSION_LOST" });
  assert.equal(broker.snapshot(), null);
});

test("worker restart and closed-popup cancellation require fresh authorization", () => {
  const broker = arm();
  const cancelled = broker.cancel();
  assert.equal(cancelled.popupTabId, upstream.tabId);
  assert.equal(broker.snapshot(), null);
  assert.throws(() => broker.consume(response()), { code: "SESSION_LOST" });
  const restarted = arm(); restarted.restart();
  assert.equal(restarted.snapshot(), null);
  assert.throws(() => restarted.consume(response()), { code: "SESSION_LOST" });
  const freshWorker = new VerificationBroker();
  assert.throws(() => freshWorker.arm({ upstream, userGesture: true }), { code: "SESSION_LOST" });
});

test("expired slot permits a new explicit approval without requiring cancellation", () => {
  let now = 1000;
  const broker = begin(() => now);
  now += REQUEST_TTL_MS;
  const next = request({ requestNonce: "anotherrequestabcdefghij" });
  broker.begin({ panel, request: next, userGesture: true });
  assert.equal(broker.snapshot().request.requestNonce, next.requestNonce);
  assert.equal(broker.snapshot().expiresAt, now + REQUEST_TTL_MS);
});

test("only evidenced Runanytime check-in operations can arm and consume an owned login-page widget", () => {
  for (const action of ["checkin", "checkin-once"]) {
    const requestB = request({ siteOrigin: "https://runanytime.hxi.me", action, kind: "checkin" });
    assert.deepEqual(normalizeRequest(requestB), requestB);
    const documentB = { ...upstream, url: "https://runanytime.hxi.me/login" };
    const broker = new VerificationBroker();
    broker.begin({ panel, request: requestB, userGesture: true });
    broker.bindPopup(documentB.tabId);
    broker.arm({ upstream: documentB, userGesture: true });
    assert.throws(() => broker.consume({ ...response(), upstream: documentB, action, kind: "login" }), /Operation binding mismatch/);
    const delivered = broker.consume({ ...response(), upstream: documentB, action, kind: "checkin" });
    assert.equal(delivered.request.kind, "checkin");
    assert.equal(delivered.request.action, action);
    assert.equal(broker.snapshot(), null);
    assert.throws(() => broker.consume({ ...response(), upstream: documentB, action, kind: "checkin" }), { code: "SESSION_LOST" });
  }
  for (const action of ["login", "refresh", "status", "save", "preview"]) {
    assert.throws(() => normalizeRequest(request({ siteOrigin: "https://runanytime.hxi.me", action, kind: "checkin" })), { code: "CHECKIN_FAIL_CLOSED" });
  }
  for (const action of ["checkin", "checkin-once"]) {
    assert.throws(() => normalizeRequest(request({ action, kind: "checkin" })), { code: "CHECKIN_FAIL_CLOSED" });
  }
});

test("broker snapshots are copies, not authority that callers can mutate", () => {
  const broker = arm();
  const snapshot = broker.snapshot(); snapshot.request.accountId = "other"; snapshot.panel.documentId = "other";
  assert.equal(broker.snapshot().request.accountId, "account-7");
  assert.equal(broker.snapshot().panel.documentId, panel.documentId);
});
