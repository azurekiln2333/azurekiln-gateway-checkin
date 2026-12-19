/** All injected functions are self-contained; Chrome/Firefox serialize only func. */
export function readPanelRequest() {
  if (window.top !== window) return null;
  const node = document.getElementById("gc-verification-request");
  if (!node || node.tagName !== "SCRIPT" || node.type !== "application/json") return null;
  try {
    // Firefox has no native documentIds; a per-isolated-world pagescript
    // global gives this top-level document a reload-resetting identity.
    const docId = globalThis.__gcDocId || (globalThis.__gcDocId = crypto.randomUUID());
    return { url: location.href, request: JSON.parse(node.textContent), docId };
  } catch { return null; }
}

export function readDocument() {
  if (window.top !== window) return null;
  const docId = globalThis.__gcDocId || (globalThis.__gcDocId = crypto.randomUUID());
  return { url: location.href, docId };
}

export async function connectPanel({ request, expiresAt, expectedDocId }) {
  const node = document.getElementById("gc-verification-request");
  // Chrome serializes injected args through dictionaries whose key order can
  // differ from the page's JSON. Bind exact fields/values, not serialization.
  const fields = ["version", "panelOrigin", "pageNonce", "requestNonce", "accountId", "action", "kind", "siteOrigin", "siteKey"];
  const sameRequest = (value) => request && typeof request === "object" && !Array.isArray(request)
    && value && typeof value === "object" && !Array.isArray(value)
    && Object.keys(request).length === fields.length && Object.keys(value).length === fields.length
    && fields.every((key) => Object.hasOwn(request, key) && Object.hasOwn(value, key)
      && (typeof request[key] === "string" || typeof request[key] === "number") && value[key] === request[key]);
  const href = location.href;
  // Firefox fallback: the worker-supplied page identity must still be the one
  // this isolated world generated; otherwise the document was replaced.
  const identityBound = !expectedDocId || globalThis.__gcDocId === expectedDocId;
  const matches = () => {
    try {
      return window.top === window && location.href === href && node?.isConnected
        && sameRequest(JSON.parse(node.textContent))
        && (!expectedDocId || globalThis.__gcDocId === expectedDocId);
    } catch { return false; }
  };
  if (!identityBound || !matches() || Date.now() >= expiresAt) return null;
  return new Promise((resolve) => {
    const portName = expectedDocId
      ? `gc-verification-panel:${request.requestNonce}:${expectedDocId}`
      : `gc-verification-panel:${request.requestNonce}`;
    const runtime = typeof browser !== "undefined" ? browser : chrome;
    const port = runtime.runtime.connect({ name: portName });
    let finished = false;
    let connected = false;
    let expiry;
    let heartbeat;
    const observer = new MutationObserver(() => { if (!matches()) cancel(); });
    const cleanup = () => {
      clearTimeout(expiry);
      clearInterval(heartbeat);
      observer.disconnect();
      window.removeEventListener("message", onCancel);
      window.removeEventListener("pagehide", cancel);
      window.removeEventListener("hashchange", onNavigation);
      window.removeEventListener("popstate", onNavigation);
      port.onMessage.removeListener(onMessage);
      port.onDisconnect.removeListener(onDisconnect);
    };
    const finish = (result) => {
      if (finished) return;
      finished = true;
      cleanup();
      if (matches()) window.postMessage({ channel: "gc-verification-result", request, ...result }, location.origin);
      if (!connected) resolve(null);
      try { port.disconnect(); } catch { /* The worker may already have exited. */ }
    };
    const cancel = () => {
      if (finished) return;
      try { port.postMessage({ type: "cancel", pageNonce: request.pageNonce, requestNonce: request.requestNonce }); } catch { /* Lost worker. */ }
      finish({ error: "CANCELLED" });
    };
    const onNavigation = () => { if (!matches()) cancel(); };
    const onCancel = (event) => {
      if (event.source === window && event.origin === location.origin && event.data?.channel === "gc-verification-cancel"
          && event.data.pageNonce === request.pageNonce && event.data.requestNonce === request.requestNonce) cancel();
    };
    const onDisconnect = () => finish({ error: "SESSION_LOST" });
    const onMessage = (message) => {
      if (!matches()) { cancel(); return; }
      if (message?.pageNonce !== request.pageNonce || message.requestNonce !== request.requestNonce) return;
      if (message.type === "connected" && !connected) {
        connected = true;
        resolve(expectedDocId ? { url: href, docId: expectedDocId } : { url: href });
      } else if (message.type === "result" && connected) {
        if (Date.now() >= expiresAt) { finish({ error: "EXPIRED" }); return; }
        if (message.accountId !== request.accountId || message.action !== request.action || message.kind !== request.kind) return;
        if (typeof message.token === "string" && message.token && message.token.length <= 4096
            && !/\s|[\u0000-\u001f\u007f]/.test(message.token)) finish({ token: message.token });
        else finish({ error: "INVALID_RESULT" });
      } else if (message.type === "error") {
        // Only fixed worker codes cross back into the page.
        const allowed = ["CANCELLED", "EXPIRED", "SESSION_LOST", "PAGE_CHANGED", "API_UNAVAILABLE", "DOM_UNAVAILABLE",
          "CSP_BLOCKED", "RENDER_FAILED", "WIDGET_ERROR", "WIDGET_EXPIRED", "INVALID_RESULT", "WRONG_PAGE"];
        finish({ error: allowed.includes(message.error) ? message.error : "SESSION_LOST" });
      }
    };
    port.onMessage.addListener(onMessage);
    port.onDisconnect.addListener(onDisconnect);
    window.addEventListener("message", onCancel);
    window.addEventListener("pagehide", cancel);
    window.addEventListener("hashchange", onNavigation);
    window.addEventListener("popstate", onNavigation);
    observer.observe(document.documentElement, { subtree: true, childList: true, characterData: true });
    expiry = setTimeout(() => finish({ error: "EXPIRED" }), Math.max(0, expiresAt - Date.now()));
    // Port traffic keeps the MV3 worker awake only for this bounded operation.
    heartbeat = setInterval(() => {
      if (!matches()) { cancel(); return; }
      try { port.postMessage({ type: "ping", pageNonce: request.pageNonce, requestNonce: request.requestNonce }); }
      catch { onDisconnect(); }
    }, 15000);
  });
}

export function cancelOwnedWidget(requestNonce) {
  window.postMessage({ channel: "gc-owned-widget-cancel", requestNonce }, location.origin);
}
