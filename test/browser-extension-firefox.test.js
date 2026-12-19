import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { ExtensionController, installWorker } from "../browser-extension/worker.js";
import { connectPanel, readPanelRequest, readDocument } from "../browser-extension/bridges.js";
import { buildFirefoxExtension } from "../scripts/build-firefox-extension.mjs";

const request = { version: 1, panelOrigin: "http://127.0.0.1:8799", siteOrigin: "https://xingchiapi.com", siteKey: "public-key",
  accountId: "account-7", action: "login", kind: "login", pageNonce: "abcdefghijklmnopqrstuvwx", requestNonce: "zyxwvutsrqponmlkjihgfedc" };
const sourceUrl = new URL("../browser-extension/", import.meta.url);
const event = () => { const listeners = new Set(); return { addListener: (fn) => listeners.add(fn), removeListener: (fn) => listeners.delete(fn),
  fire: (...args) => { for (const fn of [...listeners]) fn(...args); }, listeners }; };
const deferred = () => { let resolve; const promise = new Promise((done) => { resolve = done; }); return { promise, resolve }; };
const settle = async () => { for (let i = 0; i < 10; i++) await new Promise((resolve) => setImmediate(resolve)); };
const plain = (value) => JSON.parse(JSON.stringify(value));

/**
 * Firefox 128+ MV3 emulation. `executeScript` rejects `documentIds` targets,
 * injection results and `port.sender` never expose a native `documentId`, and
 * each document owns one persistent ISOLATED world (`__gcDocId`) that is
 * dropped on reload/navigation. `executeScript` resolves asynchronously.
 */
function firefoxFixture() {
  let active = 4;
  let now = 1000;
  let controller;
  const calls = [];
  const sent = [];
  const removed = [];
  const timers = new Map();
  const widget = deferred();
  const tabs = new Map([[4, request.panelOrigin + "/"], [9, request.siteOrigin + "/login"]]);
  const worlds = new Map();
  // Injected functions compare their own clock to the worker's expiresAt.
  class Clock extends Date { static now() { return 1000; } }
  const openWorld = (tabId) => {
    const url = tabs.get(tabId);
    const listeners = new Map();
    const windowListeners = (type, fn) => {
      if (!listeners.has(type)) listeners.set(type, new Set());
      return listeners.get(type).add(fn);
    };
    const page = { location: { href: url, origin: new URL(url).origin }, postMessage() {},
      addEventListener: windowListeners, removeEventListener: (type, fn) => listeners.get(type)?.delete(fn) };
    page.top = page;
    const world = vm.createContext({
      window: page, location: page.location, crypto: globalThis.crypto, Date: Clock,
      document: { documentElement: {}, getElementById: () => ({ tagName: "SCRIPT", type: "application/json",
        isConnected: true, textContent: JSON.stringify(request) }) },
      MutationObserver: class { observe() {} disconnect() {} },
      setTimeout: () => 1, clearTimeout: () => {}, setInterval: () => 2, clearInterval: () => {},
      browser: { runtime: { connect: ({ name }) => {
        // Two real endpoints: the page-side port returned to the injected script
        // and the worker-side MessageSender port. Delivery is asynchronous, as
        // in Firefox, so connectPanel's listener exists before "connected".
        const pagePort = { name, onMessage: event(), onDisconnect: event(), postMessage() {},
          disconnect() { workerPort.onDisconnect.fire(); } };
        const workerPort = { name, sender: { tab: { id: tabId }, frameId: 0, url },
          onMessage: event(), onDisconnect: event(),
          postMessage: (value) => { sent.push(value); setImmediate(() => pagePort.onMessage.fire(value)); },
          disconnect() { setImmediate(() => pagePort.onDisconnect.fire()); } };
        pagePort.postMessage = (value) => setImmediate(() => workerPort.onMessage.fire(value));
        world.__pagePort = pagePort;
        controller.connect(workerPort);
        return pagePort;
      } } },
    });
    worlds.set(tabId, world);
    return world;
  };
  for (const tabId of tabs.keys()) openWorld(tabId);
  // A reload/navigation destroys the isolated world and its generated identity,
  // and closes any port opened by that document.
  const reload = (tabId, url) => {
    if (url) tabs.set(tabId, url);
    worlds.get(tabId)?.__pagePort?.disconnect();
    openWorld(tabId);
  };
  const docId = (tabId) => worlds.get(tabId).__gcDocId;
  const api = {
    runtime: { id: "test-extension", getURL: (file) => `moz-extension://test-extension/${file}`, onConnect: event(), onMessage: event() },
    tabs: { query: async () => [{ id: active }], remove: async (tabId) => { removed.push(tabId); }, onRemoved: event(), onUpdated: event() },
    windows: { create: async (options) => { calls.push({ popup: options }); return { tabs: [{ id: 9, status: "complete" }] }; } },
    scripting: { executeScript: async (options) => {
      calls.push(options);
      const target = options.target;
      if ("documentIds" in target) throw new TypeError("Firefox executeScript does not accept documentIds");
      if (!Number.isInteger(target.tabId) || !Array.isArray(target.frameIds) || target.frameIds.join() !== "0") {
        throw new TypeError("Firefox executeScript requires a tabId/frameIds target");
      }
      if (!tabs.has(target.tabId)) throw new Error("document gone");
      if (options.func.name === "runOwnedWidget") return [{ frameId: 0, result: await widget.promise }];
      if (options.func.name === "cancelOwnedWidget") return [{ frameId: 0, result: true }];
      const injected = vm.runInContext(`(${options.func.toString()})`, worlds.get(target.tabId));
      // connectPanel resolves through the port lifecycle; everything else is sync.
      return [{ frameId: 0, result: await injected(...options.args) }];
    } },
  };
  controller = new ExtensionController(api, { now: () => now, nonce: () => "review-id",
    setTimer: (fn) => { timers.set(1, fn); return 1; }, clearTimer: (id) => timers.delete(id) });
  const open = async () => { const review = await controller.inspect(); await controller.approve(review.reviewId, "panel"); return review; };
  const arm = async () => { const panel = await open(); active = 9; const review = await controller.inspect(); await controller.approve(review.reviewId, "upstream");
    await settle(); return { panel, upstream: review }; };
  return { api, controller, calls, sent, removed, timers, tabs, widget, reload, open, arm, docId,
    active: (id) => { active = id; }, now: (value) => { now = value; } };
}

test("Firefox manifest is MV3 with an event-page background and no host permissions", () => {
  const manifest = JSON.parse(readFileSync(new URL("manifest.firefox.json", sourceUrl), "utf8"));
  assert.equal(manifest.manifest_version, 3);
  assert.deepEqual(manifest.permissions, ["activeTab", "scripting"]);
  assert.equal("host_permissions" in manifest, false);
  assert.deepEqual(manifest.background, { scripts: ["background.js"], type: "module" });
  assert.equal("service_worker" in manifest.background, false);
  assert.equal("minimum_chrome_version" in manifest, false);
  assert.deepEqual(manifest.browser_specific_settings.gecko, {
    id: "gateway-checkin-verification@azurekiln.local", strict_min_version: "128.0" });
  assert.deepEqual(manifest.action, { default_title: "Gateway Check-in verification", default_popup: "popup.html" });
  // Chrome stays byte-identical for every shared manifest field.
  const chromeManifest = JSON.parse(readFileSync(new URL("manifest.json", sourceUrl), "utf8"));
  for (const key of ["manifest_version", "name", "version", "description", "permissions", "action"]) {
    assert.deepEqual(manifest[key], chromeManifest[key], `${key} matches the Chrome manifest`);
  }
  assert.deepEqual(chromeManifest.background, { service_worker: "background.js", type: "module" });
});

test("background and popup prefer browser but keep the chrome alias", () => {
  const background = readFileSync(new URL("background.js", sourceUrl), "utf8");
  const popup = readFileSync(new URL("popup.js", sourceUrl), "utf8");
  assert.match(background, /installWorker\(globalThis\.browser \|\| globalThis\.chrome\)/);
  assert.match(popup, /globalThis\.browser \|\| globalThis\.chrome/);
  assert.doesNotMatch(popup, /\bchrome\.runtime\b/);
});

test("injected read functions generate one stable docId per document world", () => {
  const make = (url) => {
    const page = { top: null, location: { href: url } };
    page.top = page;
    return vm.runInNewContext(`({ readPanelRequest: ${readPanelRequest.toString()}, readDocument: ${readDocument.toString()} })`, {
      window: page, location: page.location, crypto: globalThis.crypto,
      document: { getElementById: () => ({ tagName: "SCRIPT", type: "application/json", textContent: JSON.stringify(request) }) },
    });
  };
  const first = make(request.panelOrigin + "/");
  const a = first.readPanelRequest();
  const b = first.readDocument();
  assert.deepEqual({ url: a.url, request: plain(a.request) }, { url: request.panelOrigin + "/", request });
  assert.equal(typeof a.docId, "string");
  assert.ok(a.docId.length >= 22);
  assert.deepEqual({ url: b.url, docId: b.docId }, { url: request.panelOrigin + "/", docId: a.docId });
  // Subframes never receive an identity.
  const framed = vm.runInNewContext(`({ readPanelRequest: ${readPanelRequest.toString()}, readDocument: ${readDocument.toString()} })`, {
    window: { top: {} }, location: { href: request.panelOrigin + "/" }, crypto: globalThis.crypto, document: { getElementById: () => null } });
  assert.equal(framed.readPanelRequest(), null);
  assert.equal(framed.readDocument(), null);
  // A reloaded isolated world starts without the previous global.
  assert.notEqual(make(request.panelOrigin + "/").readDocument().docId, a.docId);
});

test("serialized connectPanel keeps the Chrome contract when expectedDocId is omitted", async () => {
  const emitted = [];
  const port = { onMessage: event(), onDisconnect: event(), postMessage() {}, disconnect: () => port.onDisconnect.fire() };
  const page = { location: { href: request.panelOrigin + "/", origin: request.panelOrigin },
    addEventListener() {}, removeEventListener() {}, postMessage: () => {} };
  page.top = page;
  class Clock extends Date { static now() { return 1000; } }
  const injected = vm.runInNewContext(`(${connectPanel.toString()})`, {
    window: page, location: page.location,
    document: { getElementById: () => ({ isConnected: true, textContent: JSON.stringify(request) }), documentElement: {} },
    MutationObserver: class { observe() {} disconnect() {} }, Date: Clock,
    chrome: { runtime: { connect: (options) => { emitted.push(options.name); return port; } } },
    setTimeout: () => 1, clearTimeout: () => {}, setInterval: () => 1, clearInterval: () => {},
  });
  const pending = injected({ request, expiresAt: 121000 });
  port.onMessage.fire({ type: "connected", pageNonce: request.pageNonce, requestNonce: request.requestNonce });
  assert.deepEqual(plain(await pending), { url: request.panelOrigin + "/" });
  assert.deepEqual(emitted, [`gc-verification-panel:${request.requestNonce}`]);
});

test("serialized connectPanel with expectedDocId binds the Firefox port name and identity", async () => {
  const expectedDocId = "ffffffff-0000-4000-8000-000000000001";
  const run = async (worldDocId) => {
    const emitted = [];
    const port = { onMessage: event(), onDisconnect: event(), postMessage() {}, disconnect: () => port.onDisconnect.fire() };
    const page = { location: { href: request.panelOrigin + "/", origin: request.panelOrigin },
      addEventListener() {}, removeEventListener() {}, postMessage() {} };
    page.top = page;
    class Clock extends Date { static now() { return 1000; } }
    const context = {
      window: page, location: page.location,
      document: { getElementById: () => ({ isConnected: true, textContent: JSON.stringify(request) }), documentElement: {} },
      MutationObserver: class { observe() {} disconnect() {} }, Date: Clock,
      browser: { runtime: { connect: (options) => { emitted.push(options.name); return port; } } },
      setTimeout: () => 1, clearTimeout: () => {}, setInterval: () => 1, clearInterval: () => {},
    };
    if (worldDocId !== undefined) context.__gcDocId = worldDocId;
    const injected = vm.runInNewContext(`(${connectPanel.toString()})`, context);
    const pending = injected({ request, expiresAt: 121000, expectedDocId });
    if (emitted.length) {
      port.onMessage.fire({ type: "connected", pageNonce: request.pageNonce, requestNonce: request.requestNonce });
      port.onMessage.fire({ type: "result", pageNonce: request.pageNonce, requestNonce: request.requestNonce,
        accountId: request.accountId, action: request.action, kind: request.kind, token: "synthetic" });
    }
    return { value: await pending, emitted };
  };
  const ok = await run(expectedDocId);
  assert.deepEqual(ok.emitted, [`gc-verification-panel:${request.requestNonce}:${expectedDocId}`]);
  assert.deepEqual(plain(ok.value), { url: request.panelOrigin + "/", docId: expectedDocId });
  for (const worldDocId of [undefined, "", "ffffffff-0000-4000-8000-000000000002"]) {
    const rejected = await run(worldDocId);
    assert.deepEqual(rejected.emitted, [], `no connection for ${String(worldDocId)}`);
    assert.equal(rejected.value, null);
  }
});

test("Firefox: two approvals complete with frame-targeted injections and per-request ports", async () => {
  const env = firefoxFixture();
  const { panel, upstream } = await env.arm();
  assert.equal(panel.type, "panel");
  assert.equal(upstream.type, "upstream");
  assert.equal(env.calls.filter((call) => call.target).every((call) => !("documentIds" in call.target)), true);
  const connect = env.calls.find((call) => call.func?.name === "connectPanel");
  assert.deepEqual(connect.target, { tabId: 4, frameIds: [0] });
  const panelDocId = env.docId(4);
  assert.match(panelDocId, /^[0-9a-f-]{36}$/);
  assert.equal(connect.args[0].expectedDocId, panelDocId);
  assert.equal(env.controller.broker.snapshot().panel.documentId, `ff:${panelDocId}`);
  assert.equal(env.controller.panelPort.name, `gc-verification-panel:${request.requestNonce}:${panelDocId}`);
  const widget = env.calls.find((call) => call.func?.name === "runOwnedWidget");
  assert.equal(widget.world, "MAIN");
  assert.deepEqual(widget.target, { tabId: 9, frameIds: [0] });
  assert.deepEqual(widget.args[0], { siteKey: request.siteKey, requestNonce: request.requestNonce, expiresAt: 121000 });
  assert.ok(widget);
  assert.equal(env.controller.broker.snapshot().upstream.documentId, `ff:${env.docId(9)}`);
  env.widget.resolve({ requestNonce: request.requestNonce, token: "synthetic-firefox-answer" });
  await settle();
  assert.equal(env.sent.filter((item) => item.type === "result").length, 1);
  assert.deepEqual(plain(env.sent.at(-1)), { type: "result", pageNonce: request.pageNonce, requestNonce: request.requestNonce,
    accountId: request.accountId, action: request.action, kind: request.kind, token: "synthetic-firefox-answer" });
  assert.equal(env.controller.broker.snapshot(), null);
  assert.deepEqual(env.removed, [9]);
  assert.equal(env.timers.size, 0);
});

test("Firefox: cancellation targets frame 0 instead of documentIds", async () => {
  const env = firefoxFixture();
  await env.arm();
  await env.controller.cancel();
  const cancel = env.calls.filter((call) => call.func?.name === "cancelOwnedWidget");
  assert.equal(cancel.length, 1);
  assert.deepEqual(cancel[0].target, { tabId: 9, frameIds: [0] });
  assert.equal(env.controller.operation, null);
});

test("Firefox: same-origin reloads change docId and fail closed", async () => {
  // Panel reloaded between inspect and approve.
  {
    const env = firefoxFixture();
    const review = await env.controller.inspect();
    const before = env.docId(4);
    env.reload(4);
    assert.notEqual(env.docId(4), before);
    await assert.rejects(env.controller.approve(review.reviewId, "panel"), { code: "PAGE_CHANGED" });
    assert.equal(env.controller.broker.snapshot(), null);
    assert.equal(env.calls.filter((call) => call.func?.name === "connectPanel").length, 0);
  }
  // Upstream reloaded between inspect and approve.
  {
    const env = firefoxFixture();
    await env.open();
    env.active(9);
    const review = await env.controller.inspect();
    env.reload(9);
    await assert.rejects(env.controller.approve(review.reviewId, "upstream"), { code: "PAGE_CHANGED" });
    assert.equal(env.controller.broker.snapshot().upstream, null);
    assert.equal(env.calls.filter((call) => call.func?.name === "runOwnedWidget").length, 0);
  }
  // Panel reloaded after arming: the unload closes the panel port, so the
  // operation is cancelled and the old document receives no result.
  {
    const env = firefoxFixture();
    await env.arm();
    env.reload(4);
    await settle();
    env.widget.resolve({ requestNonce: request.requestNonce, token: "must-not-be-delivered" });
    await settle();
    assert.equal(env.sent.filter((item) => item.type === "result").length, 0);
    assert.equal(env.sent.at(-1).type, "error");
    assert.equal(env.controller.broker.snapshot(), null);
  }
  // Upstream reloaded after arming: run() re-reads the document immediately
  // before the MAIN-world widget and rejects the replacement document.
  {
    const env = firefoxFixture();
    await env.arm();
    const operation = env.controller.operation;
    const before = env.calls.filter((call) => call.func?.name === "runOwnedWidget").length;
    env.reload(9);
    await env.controller.run(operation);
    await settle();
    assert.equal(env.calls.filter((call) => call.func?.name === "runOwnedWidget").length, before,
      "a replacement upstream document never receives the widget");
    assert.equal(env.sent.at(-1).error, "SESSION_LOST");
    assert.equal(env.controller.broker.snapshot(), null);
  }
});

test("Firefox: forged port names, docIds and cross-tab senders are rejected", async () => {
  const env = firefoxFixture();
  const review = await env.controller.inspect();
  env.controller.review = review;
  const panelDocId = env.docId(4);
  assert.match(panelDocId, /^[0-9a-f-]{36}$/);
  // Build the operation without the connectPanel port so connect() is tested.
  const entry = env.controller.broker.begin({ panel: { tabId: 4, documentId: `ff:${panelDocId}`, frameId: 0, url: request.panelOrigin + "/" },
    request, userGesture: true });
  env.controller.operation = { entry, port: null, timer: null, closed: false };
  const sender = { tab: { id: 4 }, frameId: 0, url: request.panelOrigin + "/" };
  const prefix = `gc-verification-panel:${request.requestNonce}`;
  const forged = [
    { name: prefix, sender },
    { name: `${prefix}:other-doc`, sender },
    { name: `${prefix}:${panelDocId}:extra`, sender },
    { name: `${prefix}:${panelDocId}`, sender: { ...sender, documentId: "native-panel-doc" } },
    { name: `${prefix}:${panelDocId}`, sender: { ...sender, tab: { id: 5 } } },
    { name: `${prefix}:${panelDocId}`, sender: { ...sender, frameId: 1 } },
    { name: `${prefix}:${panelDocId}`, sender: { ...sender, url: "https://evil.example/" } },
  ];
  for (const patch of forged) {
    let disconnected = false;
    env.controller.connect({ name: patch.name, sender: patch.sender,
      onMessage: event(), onDisconnect: event(), postMessage() {}, disconnect: () => { disconnected = true; } });
    assert.equal(disconnected, true, `rejected ${patch.name} ${JSON.stringify(patch.sender)}`);
    assert.equal(env.controller.panelPort, null);
  }
  // The exact Firefox name and sender are still accepted.
  const accepted = { name: `${prefix}:${panelDocId}`, sender, onMessage: event(), onDisconnect: event(), postMessage() {}, disconnect() {} };
  env.controller.connect(accepted);
  assert.equal(env.controller.panelPort, accepted);
  await env.controller.cancel();
});

test("Firefox: a missing injected docId never becomes an identity", async () => {
  const env = firefoxFixture();
  const original = env.api.scripting.executeScript;
  env.api.scripting.executeScript = async (options) => {
    const [item] = await original(options);
    if (!item || options.func.name === "runOwnedWidget" || options.func.name === "cancelOwnedWidget") return [item];
    return [{ frameId: 0, result: item.result && { ...item.result, docId: "" } }];
  };
  await assert.rejects(env.controller.inspect(), { code: "PAGE_CHANGED" });
  assert.equal(env.controller.review, null);
  // Without a generated identity connectPanel also refuses to connect.
  const blank = firefoxFixture();
  blank.api.scripting.executeScript = (options) => (options.func.name === "connectPanel"
    ? Promise.resolve([{ frameId: 0, result: null }])
    : original(options));
  const review = await blank.controller.inspect();
  await assert.rejects(blank.controller.approve(review.reviewId, "panel"), { code: "PAGE_CHANGED" });
  assert.equal(blank.controller.broker.snapshot(), null);
  assert.equal(blank.controller.operation, null);
});

test("Firefox: installWorker routes popup messages with browser-style runtime identity", async () => {
  const env = firefoxFixture();
  const controller = installWorker(env.api);
  const callback = [...env.api.runtime.onMessage.listeners][0];
  let response;
  const replied = callback({ type: "inspect" }, { id: "test-extension", url: "moz-extension://test-extension/popup.html" }, (value) => { response = value; });
  assert.equal(replied, true);
  await settle();
  assert.equal(response.ok, true);
  assert.equal(response.type, "panel");
  assert.equal(controller.review.type, "panel");
  // Content-script and other-extension documents still cannot issue commands.
  let ignored = false;
  assert.equal(callback({ type: "inspect" }, { id: "test-extension", url: request.panelOrigin + "/", tab: { id: 4 } }, () => { ignored = true; }), false);
  assert.equal(callback({ type: "inspect" }, { id: "evil", url: "moz-extension://test-extension/popup.html" }, () => { ignored = true; }), false);
  assert.equal(ignored, false);
});

test("buildFirefoxExtension emits a loadable directory with the Firefox manifest only", () => {
  const scratch = mkdtempSync(join(tmpdir(), "gc-firefox-ext-"));
  try {
    const out = join(scratch, "dist");
    assert.equal(buildFirefoxExtension(out), out);
    const firefoxManifest = readFileSync(new URL("manifest.firefox.json", sourceUrl), "utf8");
    assert.equal(readFileSync(join(out, "manifest.json"), "utf8").trim(), firefoxManifest.trim());
    assert.equal(existsSync(join(out, "manifest.firefox.json")), false);
    for (const file of ["background.js", "worker.js", "bridges.js", "protocol.js", "widget.js", "popup.js", "popup.html", "popup.css"]) {
      assert.equal(readFileSync(join(out, file), "utf8"), readFileSync(new URL(file, sourceUrl), "utf8"), file);
    }
    // Rebuilding over an existing directory stays repeatable and clean.
    assert.equal(buildFirefoxExtension(out), out);
    assert.equal(existsSync(join(out, "manifest.firefox.json")), false);
    assert.throws(() => buildFirefoxExtension(fileURLToPath(sourceUrl)), /must differ/);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});
