import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { runOwnedWidget } from "../browser-extension/widget.js";

const NONCE = "synthetic_request_nonce_123456789";
const TOKEN = "synthetic_widget_answer_once";
const SITE_KEY = "synthetic_public_sitekey";

class Target {
  listeners = new Map();
  addEventListener(type, callback) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type).add(callback);
  }
  removeEventListener(type, callback) { this.listeners.get(type)?.delete(callback); }
  dispatch(type, extra = {}) {
    const event = { type, defaultPrevented: false, propagationStopped: false,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() { this.propagationStopped = true; }, ...extra };
    for (const callback of [...(this.listeners.get(type) || [])]) callback(event);
    return event;
  }
  countListeners() { return [...this.listeners.values()].reduce((sum, listeners) => sum + listeners.size, 0); }
}

/** Small semantic DOM: append/remove, connectedness and event listeners, no browser dependencies. */
class Element extends Target {
  constructor(tag, connected = false) {
    super();
    this.tagName = tag.toUpperCase();
    this.style = {};
    this.attributes = {};
    this.children = [];
    this.parentNode = null;
    this.textContent = "";
    this.connectedRoot = connected;
  }
  get isConnected() { return this.connectedRoot || Boolean(this.parentNode?.isConnected); }
  setAttribute(name, value) { this.attributes[name] = value; }
  append(...nodes) {
    for (const node of nodes) {
      node.remove();
      this.children.push(node);
      node.parentNode = this;
    }
  }
  remove() {
    if (!this.parentNode) return;
    const parent = this.parentNode;
    parent.children.splice(parent.children.indexOf(this), 1);
    this.parentNode = null;
  }
}

function fixture({ origin = "https://xingchiapi.com", path = "/login", available = true, render, remove, framed = false } = {}) {
  let now = 1000000;
  let nextTimer = 0;
  const timers = new Map();
  const created = [];
  const calls = [];
  const removed = [];
  const prohibited = [];
  const body = new Element("body", true);
  const originalForm = new Element("form");
  const originalHidden = new Element("input");
  originalHidden.type = "hidden";
  originalForm.append(originalHidden);
  body.append(originalForm);
  const originalCallback = () => { prohibited.push("original callback"); throw new Error("original callback must not run"); };
  const deny = (name) => () => { prohibited.push(name); throw new Error(`forbidden ${name}`); };
  Object.defineProperty(originalHidden, "value", { get: deny("original hidden input") });
  originalForm.submit = deny("upstream submit");
  originalForm.requestSubmit = deny("upstream requestSubmit");
  const doc = new Target();
  doc.body = body;
  doc.createElement = (tag) => { const node = new Element(tag); created.push(node); return node; };
  doc.querySelector = deny("original selector");
  doc.querySelectorAll = deny("original selector all");
  Object.defineProperty(doc, "cookie", { get: deny("cookie") });
  const page = new Target();
  page.location = { href: origin + path };
  page.top = framed ? {} : page;
  page.postMessage = deny("window message");
  page.fetch = deny("upstream network/PoW");
  page.originalCallback = originalCallback;
  Object.defineProperty(page, "localStorage", { get: deny("localStorage") });
  Object.defineProperty(page, "sessionStorage", { get: deny("sessionStorage") });
  const api = {
    render(slot, options) {
      calls.push({ slot, options });
      // The original API's own render is used, not replaced/intercepted.
      const iframe = new Element("iframe");
      slot.append(iframe);
      if (render) return render(slot, options, calls.length);
      return "owned-widget-1";
    },
    remove(id) { removed.push(id); if (remove) remove(id); },
  };
  if (available) page.turnstile = api;
  const schedule = (fn, delay, repeat = false) => {
    const id = ++nextTimer;
    timers.set(id, { fn, delay, repeat, due: now + delay });
    return id;
  };
  class Clock extends Date { static now() { return now; } }
  const sandbox = {
    window: page, document: doc, URL, Date: Clock,
    setTimeout: (fn, delay) => schedule(fn, delay), clearTimeout: (id) => timers.delete(id),
    setInterval: (fn, delay) => schedule(fn, delay, true), clearInterval: (id) => timers.delete(id),
    fetch: deny("global network/PoW"),
  };
  // executeScript serializes only func, not the module's lexical environment.
  // This VM invocation would fail if widget.js used an imported/outer helper.
  const injected = vm.runInNewContext(`(${runOwnedWidget.toString()})`, sandbox);
  const start = (config = {}) => injected({ siteKey: SITE_KEY, requestNonce: NONCE, expiresAt: now + 120000, ...config });
  const advance = (delta) => {
    const end = now + delta;
    for (;;) {
      const ready = [...timers].filter(([, value]) => value.due <= end)
        .sort((left, right) => left[1].due - right[1].due || left[0] - right[0])[0];
      if (!ready) break;
      const [id, timer] = ready;
      now = timer.due;
      if (timer.repeat) timer.due += timer.delay;
      else timers.delete(id);
      timer.fn();
    }
    now = end;
  };
  const ownedRoot = () => body.children.find((node) => node !== originalForm);
  const clean = () => {
    assert.deepEqual(body.children, [originalForm], "retain the original upstream form/DOM");
    assert.deepEqual(originalForm.children, [originalHidden]);
    assert.equal(originalForm.isConnected, true);
    assert.equal(timers.size, 0, "release all owned timers");
    assert.equal(doc.countListeners(), 0);
    assert.equal(page.countListeners(), 0);
    for (const node of created) assert.equal(node.countListeners(), 0, "release owned DOM listeners");
    assert.deepEqual(prohibited, [], "no hidden/cookie/storage/message/original-submit access");
    assert.equal(page.originalCallback, originalCallback);
  };
  return { page, doc, body, api, calls, removed, timers, created, originalForm, originalHidden,
    start, advance, ownedRoot, clean, now: () => now, sandbox };
}

const resultOf = async (promise) => JSON.parse(JSON.stringify(await promise));

for (const origin of ["https://xingchiapi.com", "https://runanytime.hxi.me"]) {
  test(`owned widget returns once through serialized IPC on ${origin}`, async () => {
    const env = fixture({ origin });
    const renderFunction = env.api.render;
    const pending = env.start();
    assert.equal(env.calls.length, 1);
    const { slot, options } = env.calls[0];
    const root = env.ownedRoot();
    assert.ok(root.isConnected);
    assert.equal(root.tagName, "ASIDE");
    assert.equal(root.attributes.role, "region");
    assert.equal(slot.parentNode, root, "render into the extension-owned container only");
    assert.notEqual(slot, env.originalForm);
    assert.equal(options.sitekey, SITE_KEY);
    assert.equal(options["response-field"], false);
    for (const key of ["action", "cData", "callbackName", "response-field-name"]) assert.equal(Object.hasOwn(options, key), false);
    if (origin.includes("xingchi")) {
      assert.equal(options.theme, "auto");
      assert.equal(options.size, "flexible");
    } else {
      assert.equal(Object.hasOwn(options, "theme"), false);
      assert.equal(Object.hasOwn(options, "size"), false);
    }
    assert.equal(env.page.turnstile.render, renderFunction, "never intercept/replace upstream render");
    options.callback(TOKEN);
    options.callback("synthetic-duplicate");
    options["error-callback"]("must not overwrite the first result");
    assert.deepEqual(await resultOf(pending), { requestNonce: NONCE, token: TOKEN });
    assert.deepEqual(env.removed, ["owned-widget-1"], "remove only this render's ID, once");
    env.clean();
  });
}

test("synchronous success during render waits for its ID before one-shot cleanup", async () => {
  const env = fixture({ render: (slot, options) => { options.callback(TOKEN); options.callback("duplicate"); return "sync-owned-id"; } });
  assert.deepEqual(await resultOf(env.start()), { requestNonce: NONCE, token: TOKEN });
  assert.deepEqual(env.removed, ["sync-owned-id"]);
  env.clean();
});

test("waits boundedly for the original official API without a competing script or global onload", async () => {
  const env = fixture({ available: false });
  const pending = env.start();
  env.advance(9800);
  assert.equal(env.calls.length, 0);
  env.page.turnstile = env.api;
  env.advance(100);
  assert.equal(env.calls.length, 1);
  env.calls[0].options.callback(TOKEN);
  assert.deepEqual(await resultOf(pending), { requestNonce: NONCE, token: TOKEN });
  assert.ok(env.created.every((node) => node.tagName !== "SCRIPT" && node.tagName !== "INPUT"));
  env.clean();
});

test("missing official API fails at ten seconds and releases the owned panel", async () => {
  const env = fixture({ available: false });
  const pending = env.start();
  env.advance(10000);
  assert.deepEqual(await resultOf(pending), { requestNonce: NONCE, error: "API_UNAVAILABLE" });
  env.page.turnstile = env.api;
  env.advance(120000);
  assert.equal(env.calls.length, 0, "expiry must not leave a delayed render behind");
  env.clean();
});

for (const expiresIn of [2000, 120000, 600000]) {
  test(`absolute widget expiry is no later than the supplied deadline or 120 seconds (${expiresIn})`, async () => {
    const env = fixture();
    const pending = env.start({ expiresAt: env.now() + expiresIn });
    const limit = Math.min(expiresIn, 120000);
    env.advance(limit - 1);
    assert.equal(env.removed.length, 0);
    env.advance(1);
    env.calls[0].options.callback(TOKEN);
    assert.deepEqual(await resultOf(pending), { requestNonce: NONCE, error: "EXPIRED" });
    assert.deepEqual(env.removed, ["owned-widget-1"]);
    env.clean();
  });
}

for (const method of ["button", "escape"]) {
  test(`explicit cancellation by ${method} cannot later return a widget answer`, async () => {
    const env = fixture();
    const pending = env.start();
    const root = env.ownedRoot();
    const button = root.children.find((node) => node.tagName === "BUTTON");
    assert.equal(button.type, "button", "never submit the surrounding original page");
    const event = method === "button" ? button.dispatch("click") : root.dispatch("keydown", { key: "Escape" });
    assert.equal(event.defaultPrevented, true);
    assert.equal(event.propagationStopped, true);
    env.calls[0].options.callback(TOKEN);
    assert.deepEqual(await resultOf(pending), { requestNonce: NONCE, error: "CANCELLED" });
    env.clean();
  });
}

test("bound cancel IPC cleans the owned widget but unrelated page messages have no effect", async () => {
  const env = fixture();
  const pending = env.start();
  const data = { channel: "gc-owned-widget-cancel", requestNonce: NONCE };
  for (const message of [
    { source: {}, origin: "https://xingchiapi.com", data },
    { source: env.page, origin: "https://evil.example", data },
    { source: env.page, origin: "https://xingchiapi.com", data: { ...data, requestNonce: "other-request" } },
    { source: env.page, origin: "https://xingchiapi.com", data: { ...data, channel: "other-channel" } },
    { source: env.page, origin: "https://xingchiapi.com", data: null },
  ]) {
    env.page.dispatch("message", message);
    assert.ok(env.ownedRoot().isConnected);
    assert.equal(env.removed.length, 0);
  }
  env.page.dispatch("message", { source: env.page, origin: "https://xingchiapi.com", data });
  env.calls[0].options.callback(TOKEN);
  assert.deepEqual(await resultOf(pending), { requestNonce: NONCE, error: "CANCELLED" });
  assert.deepEqual(env.removed, ["owned-widget-1"]);
  env.clean();
});

for (const [callback, code] of [["error-callback", "WIDGET_ERROR"], ["expired-callback", "WIDGET_EXPIRED"], ["timeout-callback", "WIDGET_EXPIRED"]]) {
  test(`${callback} returns only a fixed error and cleans once`, async () => {
    const env = fixture();
    const pending = env.start();
    const options = env.calls[0].options;
    options[callback](`sensitive raw upstream diagnostic ${TOKEN}`);
    options.callback(TOKEN);
    assert.deepEqual(await resultOf(pending), { requestNonce: NONCE, error: code });
    assert.deepEqual(env.removed, ["owned-widget-1"]);
    env.clean();
  });
}

for (const token of ["", 42, "has spaces", "line\nbreak", "control\u0000value", "x".repeat(4097)]) {
  test(`invalid callback result is rejected without echo (${typeof token}/${String(token).length})`, async () => {
    const env = fixture();
    const pending = env.start();
    env.calls[0].options.callback(token);
    assert.deepEqual(await resultOf(pending), { requestNonce: NONCE, error: "INVALID_RESULT" });
    env.clean();
  });
}

test("an inaccessible original-page API fails with a fixed code without leaking its exception", async () => {
  const env = fixture({ available: false });
  const pending = env.start();
  Object.defineProperty(env.page, "turnstile", { get() { throw new Error(TOKEN); } });
  env.advance(100);
  assert.deepEqual(await resultOf(pending), { requestNonce: NONCE, error: "RENDER_FAILED" });
  env.clean();
});

test("render throws a raw secret-bearing error without exporting it", async () => {
  const env = fixture({ render: () => { throw new Error(`render failed ${TOKEN}`); } });
  assert.deepEqual(await resultOf(env.start()), { requestNonce: NONCE, error: "RENDER_FAILED" });
  env.clean();
});

test("render failure cannot turn a synchronous callback into false success", async () => {
  const env = fixture({ render: (slot, options) => { options.callback(TOKEN); throw new Error(TOKEN); } });
  assert.deepEqual(await resultOf(env.start()), { requestNonce: NONCE, error: "RENDER_FAILED" });
  env.clean();
});

for (const id of [undefined, null, "", {}, Number.NaN]) {
  test(`missing/invalid owned render ID fails closed (${typeof id})`, async () => {
    const env = fixture({ render: () => id });
    assert.deepEqual(await resultOf(env.start()), { requestNonce: NONCE, error: "RENDER_FAILED" });
    assert.equal(env.removed.length, 0, "invalid IDs must not remove another page's widget");
    env.clean();
  });
}

test("cleanup survives an official remove exception", async () => {
  const env = fixture({ remove: () => { throw new Error(TOKEN); } });
  const pending = env.start();
  env.calls[0].options.callback(TOKEN);
  assert.deepEqual(await resultOf(pending), { requestNonce: NONCE, token: TOKEN });
  assert.deepEqual(env.removed, ["owned-widget-1"]);
  env.clean();
});

test("Cloudflare CSP failure is explicit but unrelated original-page CSP is not intercepted", async () => {
  const env = fixture({ available: false });
  const pending = env.start();
  env.doc.dispatch("securitypolicyviolation", { blockedURI: "https://unrelated.example/image" });
  assert.equal(env.ownedRoot().isConnected, true);
  env.doc.dispatch("securitypolicyviolation", { blockedURI: "https://challenges.cloudflare.com/turnstile/v0/api.js" });
  assert.deepEqual(await resultOf(pending), { requestNonce: NONCE, error: "CSP_BLOCKED" });
  env.clean();
});

for (const navigation of ["pagehide", "popstate", "hashchange", "polled pushState"]) {
  test(`upstream document/navigation change cancels the bound widget (${navigation})`, async () => {
    const env = fixture();
    const pending = env.start();
    if (navigation !== "pagehide") env.page.location.href = "https://xingchiapi.com/login#different-intent";
    if (navigation === "polled pushState") env.advance(100);
    else env.page.dispatch(navigation);
    env.calls[0].options.callback(TOKEN);
    assert.deepEqual(await resultOf(pending), { requestNonce: NONCE, error: "PAGE_CHANGED" });
    env.clean();
  });
}

test("removal of the owned DOM cancels and releases all remaining resources", async () => {
  const env = fixture();
  const pending = env.start();
  env.ownedRoot().remove();
  env.advance(100);
  assert.deepEqual(await resultOf(pending), { requestNonce: NONCE, error: "DOM_UNAVAILABLE" });
  env.clean();
});

for (const settings of [
  { origin: "https://evil.example" }, { origin: "http://xingchiapi.com" },
  { origin: "https://xingchiapi.com.evil.example" }, { path: "/console/personal" }, { framed: true },
]) {
  test(`unapproved page/frame does not create a widget (${JSON.stringify(settings)})`, async () => {
    const env = fixture(settings);
    assert.deepEqual(await resultOf(env.start()), { requestNonce: NONCE, error: "WRONG_PAGE" });
    assert.equal(env.calls.length, 0);
    assert.equal(env.created.length, 0);
    env.clean();
  });
}

for (const config of [
  { siteKey: "" }, { siteKey: " x " }, { siteKey: "x".repeat(257) }, { siteKey: {} },
  { requestNonce: "short" }, { expiresAt: Number.NaN }, { expiresAt: Number.POSITIVE_INFINITY },
]) {
  test(`invalid widget configuration produces only a fixed error (${Object.keys(config)[0]})`, async () => {
    const env = fixture();
    const result = await resultOf(env.start(config));
    assert.equal(result.error, "INVALID_REQUEST");
    assert.equal(Object.hasOwn(result, "token"), false);
    assert.equal(env.created.length, 0);
    env.clean();
  });
}

test("missing document body fails without requesting a widget", async () => {
  const env = fixture();
  env.doc.body = null;
  assert.deepEqual(await resultOf(env.start()), { requestNonce: NONCE, error: "DOM_UNAVAILABLE" });
  assert.equal(env.calls.length, 0);
  assert.equal(env.created.length, 0);
  env.clean();
});

test("an already-expired operation never touches original-page API/DOM", async () => {
  const env = fixture();
  assert.deepEqual(await resultOf(env.start({ expiresAt: env.now() })), { requestNonce: NONCE, error: "EXPIRED" });
  assert.equal(env.created.length, 0);
  env.clean();
});
