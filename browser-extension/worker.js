import { VerificationBroker, UPSTREAMS, normalizeRequest } from "./protocol.js";
import { readPanelRequest, readDocument, connectPanel, cancelOwnedWidget } from "./bridges.js";
import { runOwnedWidget } from "./widget.js";

const fixedError = (code) => Object.assign(new Error(code), { code });
const diagnostic = (stage) => console.error(`[gc-verification-stage] ${stage}`);

/** Browser-supplied InjectionResult/MessageSender own every document identity. */
export class ExtensionController {
  constructor(api, { now = Date.now, nonce = () => crypto.randomUUID(),
    setTimer = (...args) => globalThis.setTimeout(...args), clearTimer = (...args) => globalThis.clearTimeout(...args) } = {}) {
    this.api = api;
    this.now = now;
    this.nonce = nonce;
    this.setTimer = setTimer;
    this.clearTimer = clearTimer;
    this.broker = new VerificationBroker({ now });
    this.review = null;
    this.operation = null;
  }

  get panelPort() { return this.operation?.port || null; }

  current(operation) {
    const entry = this.broker.snapshot();
    return Boolean(operation && this.operation === operation && !operation.closed && entry
      && entry.request.requestNonce === operation.entry.request.requestNonce);
  }

  async activeTab() {
    const [tab] = await this.api.tabs.query({ active: true, currentWindow: true });
    if (!Number.isInteger(tab?.id)) throw fixedError("WRONG_PAGE");
    return tab.id;
  }

  /** Firefox MV3 results/ports carry no documentId: bind a per-document injected ID instead. */
  async inject(tabId, func, { documentId, args = [], world = "ISOLATED", frameTarget = false, verifyIdentity = true } = {}) {
    const native = Boolean(documentId && !documentId.startsWith("ff:"));
    const results = await this.api.scripting.executeScript({
      target: native ? { tabId, documentIds: [documentId] } : { tabId, frameIds: [0] }, world, func, args,
    });
    if (results.length !== 1 || results[0].frameId !== 0 || !results[0].result) throw fixedError("PAGE_CHANGED");
    const item = results[0];
    if (documentId && item.documentId && item.documentId !== documentId) throw fixedError("PAGE_CHANGED");
    if (item.documentId) {
      return { value: item.result, identity: { tabId, frameId: 0, documentId: item.documentId, url: item.result.url } };
    }
    // Firefox: no native documentIds. frameTarget pins injections to frame 0 of
    // the approved tab; a missing/blank injected identity is never accepted.
    if (!frameTarget) throw fixedError("PAGE_CHANGED");
    if (verifyIdentity) {
      if (typeof item.result.docId !== "string" || !item.result.docId) throw fixedError("PAGE_CHANGED");
      const observed = `ff:${item.result.docId}`;
      if (documentId && documentId !== observed) throw fixedError("PAGE_CHANGED");
      return { value: item.result, identity: { tabId, frameId: 0, documentId: observed, url: item.result.url } };
    }
    // The MAIN-world widget reports neither url nor identity: approve("upstream")
    // and run() verify the exact injected document immediately before it.
    if (!documentId) throw fixedError("PAGE_CHANGED");
    return { value: item.result, identity: { tabId, frameId: 0, documentId, url: "" } };
  }

  async inspect() {
    this.review = null;
    if (this.operation && !this.current(this.operation)) await this.cancel("EXPIRED", this.operation);
    const tabId = await this.activeTab();
    const operation = this.operation;
    const entry = this.broker.snapshot();
    if (entry?.popupTabId === tabId) {
      const { identity } = await this.inject(tabId, readDocument, { frameTarget: true });
      if (!this.current(operation)) throw fixedError("SESSION_LOST");
      const url = new URL(identity.url);
      if (url.origin !== entry.request.siteOrigin || url.pathname !== UPSTREAMS[url.origin]?.loginPath) throw fixedError("WRONG_PAGE");
      if (entry.upstream) return { type: "running", request: entry.request, expiresAt: entry.expiresAt };
      this.review = { id: this.nonce(), type: "upstream", identity, request: entry.request, operation };
    } else {
      if (entry) return { type: "busy", request: entry.request, expiresAt: entry.expiresAt };
      const { value, identity } = await this.inject(tabId, readPanelRequest, { frameTarget: true });
      if (this.operation) throw fixedError("SESSION_LOST");
      if (!value || typeof value !== "object") throw fixedError("PAGE_CHANGED");
      const request = normalizeRequest(value.request);
      if (new URL(identity.url).origin !== request.panelOrigin) throw fixedError("WRONG_PAGE");
      this.review = { id: this.nonce(), type: "panel", identity, request };
    }
    return { type: this.review.type, reviewId: this.review.id, request: this.review.request };
  }

  async approve(reviewId, type) {
    const review = this.review;
    this.review = null; // Approval messages cannot replay after any await.
    if (!review || review.id !== reviewId || review.type !== type || await this.activeTab() !== review.identity.tabId) throw fixedError("PAGE_CHANGED");
    if (type === "panel") {
      const { value, identity } = await this.inject(review.identity.tabId, readPanelRequest, { documentId: review.identity.documentId, frameTarget: true });
      if (this.operation || !value || identity.url !== review.identity.url
          || JSON.stringify(normalizeRequest(value.request)) !== JSON.stringify(review.request)) throw fixedError("PAGE_CHANGED");
      const operation = { entry: this.broker.begin({ panel: identity, request: review.request, userGesture: true }), port: null, timer: null, closed: false };
      this.operation = operation;
      const { entry } = operation;
      let stage = "panel-connect-injection";
      try {
        operation.timer = this.setTimer(() => { void this.cancel("EXPIRED", operation); }, Math.max(0, entry.expiresAt - this.now()));
        // Chrome binds the native documentId; Firefox additionally checks the
        // per-document injected ID it observes this isolated world generated.
        const fallbackDocId = identity.documentId.startsWith("ff:") ? identity.documentId.slice(3) : undefined;
        const panelArgs = fallbackDocId
          ? { request: entry.request, expiresAt: entry.expiresAt, expectedDocId: fallbackDocId }
          : { request: entry.request, expiresAt: entry.expiresAt };
        const connected = await this.inject(identity.tabId, connectPanel, { documentId: identity.documentId,
          frameTarget: true, args: [panelArgs] });
        stage = "panel-current-operation";
        if (!this.current(operation)) throw fixedError("SESSION_LOST");
        stage = "panel-injected-identity";
        this.broker.assertPanel(connected.identity, entry.request.pageNonce, entry.request.requestNonce);
        stage = "panel-port-present";
        if (!operation.port) throw fixedError("SESSION_LOST");
        stage = "upstream-window-create";
        const popup = await this.api.windows.create({ url: entry.request.siteOrigin + UPSTREAMS[entry.request.siteOrigin].loginPath,
          type: "normal", width: 520, height: 760 });
        const tabId = popup?.tabs?.[0]?.id;
        stage = "upstream-current-operation";
        if (!this.current(operation)) {
          if (Number.isInteger(tabId)) await this.api.tabs.remove(tabId).catch(() => {});
          throw fixedError("SESSION_LOST");
        }
        stage = "upstream-popup-binding";
        this.broker.bindPopup(tabId);
        operation.entry = this.broker.snapshot(); // Retain cleanup identity past expiry.
        return { type: "opened", expiresAt: entry.expiresAt };
      } catch (error) {
        diagnostic(stage);
        await this.cancel("SESSION_LOST", operation);
        throw error;
      }
    }
    const operation = review.operation;
    if (!this.current(operation)) throw fixedError("SESSION_LOST");
    const { identity } = await this.inject(review.identity.tabId, readDocument, { documentId: review.identity.documentId, frameTarget: true });
    if (!this.current(operation) || identity.url !== review.identity.url) throw fixedError("PAGE_CHANGED");
    operation.entry = this.broker.arm({ upstream: identity, userGesture: true });
    // Only this operation receives the MAIN result; popup UI never sees tokens.
    void this.run(operation);
    return { type: "running", expiresAt: operation.entry.expiresAt };
  }

  connect(port) {
    const operation = this.operation;
    const entry = this.broker.snapshot();
    const sender = port.sender;
    const identity = { tabId: sender?.tab?.id, documentId: sender?.documentId, frameId: sender?.frameId, url: sender?.url };
    let stage = "panel-port-current-operation";
    try {
      if (!this.current(operation) || operation.port) throw fixedError("SESSION_LOST");
      const expectedPortName = `gc-verification-panel:${entry.request.requestNonce}`;
      if (entry.panel.documentId.startsWith("ff:")) {
        // Firefox ports carry no documentId: the exact port name proves the
        // connected isolated world is the approved panel document instance.
        const rawDocId = entry.panel.documentId.slice(3);
        if (port.name !== `${expectedPortName}:${rawDocId}`) throw fixedError("SESSION_LOST");
        if (!identity.documentId) identity.documentId = entry.panel.documentId;
      } else if (port.name !== expectedPortName) throw fixedError("SESSION_LOST");
      stage = "panel-port-sender-identity";
      this.broker.assertPanel(identity, entry.request.pageNonce, entry.request.requestNonce);
    } catch { diagnostic(stage); port.disconnect(); return; }
    operation.port = port;
    const onMessage = (message) => {
      if (!this.current(operation)) { void this.cancel("SESSION_LOST", operation); return; }
      try {
        this.broker.assertPanel(identity, message?.pageNonce, message?.requestNonce);
        if (message.type === "cancel") void this.cancel("CANCELLED", operation);
      } catch { void this.cancel("SESSION_LOST", operation); }
    };
    const onDisconnect = () => { diagnostic("panel-port-disconnected"); void this.cancel("PAGE_CHANGED", operation); };
    operation.detach = () => {
      port.onMessage.removeListener(onMessage);
      port.onDisconnect.removeListener(onDisconnect);
    };
    port.onMessage.addListener(onMessage);
    port.onDisconnect.addListener(onDisconnect);
    port.postMessage({ type: "connected", pageNonce: entry.request.pageNonce, requestNonce: entry.request.requestNonce });
  }

  async run(operation) {
    const { entry } = operation;
    let value;
    try {
      if (entry.upstream.documentId.startsWith("ff:")) {
        // Re-verify the injected per-document identity immediately before the
        // MAIN-world widget: a same-origin reload must not render into it.
        const fresh = await this.inject(entry.upstream.tabId, readDocument, { documentId: entry.upstream.documentId, frameTarget: true });
        if (fresh.identity.documentId !== entry.upstream.documentId || fresh.identity.url !== entry.upstream.origin + entry.upstream.path) throw fixedError("PAGE_CHANGED");
      }
      const injected = await this.inject(entry.upstream.tabId, runOwnedWidget, { world: "MAIN", documentId: entry.upstream.documentId,
        frameTarget: true, verifyIdentity: false,
        args: [{ siteKey: entry.request.siteKey, requestNonce: entry.request.requestNonce, expiresAt: entry.expiresAt }] });
      value = injected.value;
      if (!this.current(operation)) {
        if (this.operation === operation) await this.cancel("EXPIRED", operation);
        return; // Old A completion cannot alter B.
      }
      if (value.requestNonce !== entry.request.requestNonce) throw fixedError("INVALID_RESULT");
      if (value.error) { await this.cancel(value.error, operation); return; }
      const identity = { ...injected.identity, url: entry.upstream.origin + entry.upstream.path };
      this.broker.assertPanel({ ...entry.panel, url: entry.panel.origin + entry.panel.path }, entry.request.pageNonce, entry.request.requestNonce);
      if (!operation.port) throw fixedError("SESSION_LOST");
      const result = this.broker.consume({ upstream: identity, ...entry.request, token: value.token });
      // Consume/delete before asynchronous delivery, disconnect, or tab cleanup.
      operation.closed = true;
      this.operation = null;
      this.clearTimer(operation.timer);
      operation.detach?.();
      try {
        operation.port.postMessage({ type: "result", pageNonce: result.request.pageNonce, requestNonce: result.request.requestNonce,
          accountId: result.request.accountId, action: result.request.action, kind: result.request.kind, token: result.token });
      } finally {
        result.token = "";
        try { operation.port.disconnect(); } catch { /* Already disconnected. */ }
        await this.api.tabs.remove(result.popupTabId).catch(() => {});
      }
    } catch { await this.cancel("SESSION_LOST", operation); }
    finally { if (value) value.token = ""; }
  }

  async cancel(error = "CANCELLED", operation = this.operation) {
    if (!operation || operation.closed) return;
    operation.closed = true;
    // Use the retained operation snapshot, not broker.snapshot(), which evicts
    // at the deadline and would lose the port/popup cleanup coordinates.
    const { entry, port } = operation;
    if (this.operation === operation) {
      this.broker.cancel();
      this.operation = null;
      this.review = null;
    }
    this.clearTimer(operation.timer);
    operation.detach?.();
    if (port) {
      try { port.postMessage({ type: "error", pageNonce: entry.request.pageNonce, requestNonce: entry.request.requestNonce, error }); }
      catch { /* Exact panel closed. */ }
      try { port.disconnect(); } catch { /* Already disconnected. */ }
    }
    if (entry.upstream) {
      const target = entry.upstream.documentId.startsWith("ff:")
        ? { tabId: entry.upstream.tabId, frameIds: [0] }
        : { tabId: entry.upstream.tabId, documentIds: [entry.upstream.documentId] };
      await this.api.scripting.executeScript({ target,
        world: "ISOLATED", func: cancelOwnedWidget, args: [entry.request.requestNonce] }).catch(() => {});
    }
    if (Number.isInteger(entry.popupTabId)) await this.api.tabs.remove(entry.popupTabId).catch(() => {});
  }

  onTabRemoved(tabId) {
    const operation = this.operation;
    const entry = operation?.entry;
    if (entry && (entry.panel.tabId === tabId || entry.popupTabId === tabId)) void this.cancel("PAGE_CHANGED", operation);
  }

  onTabUpdated(tabId, change) {
    const operation = this.operation;
    const entry = operation?.entry;
    if (!entry || (entry.panel.tabId !== tabId && entry.popupTabId !== tabId)) return;
    if (entry.popupTabId === tabId && !entry.upstream) {
      // Initial popup load may report after windows.create resolves.
      if (change.url) {
        try {
          const url = new URL(change.url);
          if (url.origin !== entry.request.siteOrigin || url.pathname !== UPSTREAMS[url.origin]?.loginPath) void this.cancel("PAGE_CHANGED", operation);
        } catch { void this.cancel("PAGE_CHANGED", operation); }
      }
      return;
    }
    if (change.status === "loading" || change.url) void this.cancel("PAGE_CHANGED", operation);
  }
}

export function installWorker(api) {
  const controller = new ExtensionController(api);
  api.runtime.onConnect.addListener((port) => controller.connect(port));
  api.tabs.onRemoved.addListener((tabId) => controller.onTabRemoved(tabId));
  api.tabs.onUpdated.addListener((tabId, change) => controller.onTabUpdated(tabId, change));
  api.runtime.onMessage.addListener((message, sender, respond) => {
    if (sender.id !== api.runtime.id || sender.url !== api.runtime.getURL("popup.html") || sender.tab) return false;
    const work = async () => {
      switch (message?.type) {
        case "inspect": return controller.inspect();
        case "approve-panel": return controller.approve(message.reviewId, "panel");
        case "approve-upstream": return controller.approve(message.reviewId, "upstream");
        case "cancel": await controller.cancel(); return { type: "cancelled" };
        default: throw fixedError("INVALID_REQUEST");
      }
    };
    void work().then((result) => respond({ ok: true, ...result }), (error) => respond({ ok: false,
      error: ["CHECKIN_FAIL_CLOSED", "PAGE_CHANGED", "WRONG_PAGE"].includes(error.code) ? error.code : "SESSION_LOST" }));
    return true;
  });
  return controller;
}
