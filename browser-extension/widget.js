/**
 * Serialized into the approved upstream's MAIN world by chrome.scripting.
 * Keep every dependency inside this function: the result returns only through
 * executeScript IPC, never a page message, hidden input, cookie or storage.
 */
export async function runOwnedWidget({ siteKey, requestNonce, expiresAt } = {}) {
  const nonce = typeof requestNonce === "string" && requestNonce.length <= 64 ? requestNonce : "";
  const errorResult = (error) => ({ requestNonce: nonce, error });
  if (typeof siteKey !== "string" || !siteKey || siteKey.length > 256 || /\s|[\u0000-\u001f\u007f]/.test(siteKey)
      || !/^[A-Za-z0-9_-]{22,64}$/.test(nonce) || !Number.isFinite(expiresAt)) {
    return errorResult("INVALID_REQUEST");
  }
  const startedAt = Date.now();
  const deadline = Math.min(expiresAt, startedAt + 120000);
  if (deadline <= startedAt) return errorResult("EXPIRED");

  const page = globalThis.window;
  const doc = globalThis.document;
  let href;
  let origin;
  try {
    const url = new URL(page.location.href);
    if (page.top !== page || url.protocol !== "https:" || url.username || url.password || url.pathname !== "/login"
        || !["https://xingchiapi.com", "https://runanytime.hxi.me"].includes(url.origin)) {
      return errorResult("WRONG_PAGE");
    }
    href = url.href;
    origin = url.origin;
  } catch {
    return errorResult("WRONG_PAGE");
  }
  if (!doc?.body) return errorResult("DOM_UNAVAILABLE");

  return new Promise((resolve) => {
    let root;
    let slot;
    let close;
    let api;
    let widgetId;
    let removed = false;
    let done = false;
    let rendering = false;
    let queued = null;
    let rendered = false;
    let lifetimeTimer;
    let apiTimer;
    let pollTimer;

    const cleanup = () => {
      clearTimeout(lifetimeTimer);
      clearTimeout(apiTimer);
      clearInterval(pollTimer);
      doc.removeEventListener("securitypolicyviolation", onCsp);
      page.removeEventListener("pagehide", onPageHide);
      page.removeEventListener("hashchange", onNavigation);
      page.removeEventListener("popstate", onNavigation);
      page.removeEventListener("message", onCancelMessage);
      close?.removeEventListener("click", onCancel);
      root?.removeEventListener("keydown", onKey);
      // Never remove a widget discovered elsewhere in the original document.
      if (!removed && widgetId !== undefined && widgetId !== null) {
        removed = true;
        try { api.remove(widgetId); } catch { /* Own DOM/timers must still be released. */ }
      }
      try { root?.remove(); } catch { /* No upstream DOM is touched as a fallback. */ }
    };
    const finish = (result) => {
      if (done || queued) return;
      if (rendering) {
        queued = result;
        return;
      }
      done = true;
      cleanup();
      resolve({ requestNonce: nonce, ...result });
    };
    const fail = (code) => finish({ error: code });
    const guard = () => {
      if (Date.now() >= deadline) { fail("EXPIRED"); return false; }
      if (page.location.href !== href || page.top !== page || globalThis.document !== doc) {
        fail("PAGE_CHANGED"); return false;
      }
      if (root && !root.isConnected) { fail("DOM_UNAVAILABLE"); return false; }
      return !done && !queued;
    };
    const onCancel = (event) => {
      event.preventDefault();
      event.stopPropagation();
      fail("CANCELLED");
    };
    const onKey = (event) => { if (event.key === "Escape") onCancel(event); };
    const onCancelMessage = (event) => {
      if (event.source === page && event.origin === origin && event.data?.channel === "gc-owned-widget-cancel"
          && event.data.requestNonce === nonce) fail("CANCELLED");
    };
    const onPageHide = () => fail("PAGE_CHANGED");
    const onNavigation = () => { guard(); };
    const onCsp = (event) => {
      // Unrelated original-page CSP reports are not evidence about this widget.
      let blockedOrigin = "";
      try { blockedOrigin = new URL(event.blockedURI).origin; } catch { /* Not a remote script/frame. */ }
      if (blockedOrigin === "https://challenges.cloudflare.com") fail("CSP_BLOCKED");
    };

    const inspect = () => {
      if (done || !guard() || rendered) return;
      let candidate;
      try { candidate = page.turnstile; } catch { fail("RENDER_FAILED"); return; }
      if (!candidate || typeof candidate.render !== "function" || typeof candidate.remove !== "function") return;
      api = candidate;
      rendered = true;
      clearTimeout(apiTimer);
      const options = {
        sitekey: siteKey,
        "response-field": false,
        callback: (token) => {
          if (!guard()) return;
          if (typeof token !== "string" || !token || token.length > 4096 || /\s|[\u0000-\u001f\u007f]/.test(token)) {
            fail("INVALID_RESULT");
            return;
          }
          finish({ token });
        },
        "expired-callback": () => fail("WIDGET_EXPIRED"),
        "error-callback": () => fail("WIDGET_ERROR"),
        "timeout-callback": () => fail("WIDGET_EXPIRED"),
      };
      // Match the inspected Xingchi caller; Runanytime uses the API defaults.
      if (origin === "https://xingchiapi.com") Object.assign(options, { theme: "auto", size: "flexible" });
      rendering = true;
      try {
        const id = api.render(slot, options);
        if ((typeof id === "string" && id) || (typeof id === "number" && Number.isFinite(id))) widgetId = id;
        else queued = { error: "RENDER_FAILED" };
      } catch {
        // Do not echo raw exceptions, which may contain a sitekey or response.
        queued = { error: "RENDER_FAILED" };
      } finally {
        rendering = false;
      }
      // A synchronous mock/API callback cannot resolve before render returns its
      // owned ID, otherwise cleanup would leave that widget behind.
      if (queued) {
        const result = queued;
        queued = null;
        finish(result);
      }
    };

    try {
      root = doc.createElement("aside");
      root.setAttribute("role", "region");
      root.setAttribute("aria-label", "网关签到人机验证");
      Object.assign(root.style, {
        position: "fixed", right: "16px", bottom: "16px", zIndex: "2147483647",
        maxWidth: "calc(100vw - 32px)", padding: "16px", background: "#fff", color: "#111",
        border: "1px solid #888", borderRadius: "8px", boxShadow: "0 2px 16px #0003",
      });
      const heading = doc.createElement("strong");
      heading.textContent = "网关签到 · 请完成验证";
      const hint = doc.createElement("p");
      hint.textContent = "结果仅用于刚才批准的操作，不会提交此站点的登录表单。";
      slot = doc.createElement("div");
      close = doc.createElement("button");
      close.type = "button";
      close.textContent = "取消并关闭验证";
      close.addEventListener("click", onCancel);
      root.addEventListener("keydown", onKey);
      root.append(heading, hint, slot, close);
      doc.addEventListener("securitypolicyviolation", onCsp);
      page.addEventListener("pagehide", onPageHide);
      page.addEventListener("hashchange", onNavigation);
      page.addEventListener("popstate", onNavigation);
      page.addEventListener("message", onCancelMessage);
      doc.body.append(root);
      lifetimeTimer = setTimeout(() => fail("EXPIRED"), deadline - startedAt);
      // Reuse the original page's official API. Never hook its render/callback,
      // inject a global onload, or load a competing script with guessed options.
      apiTimer = setTimeout(() => fail(Date.now() >= deadline ? "EXPIRED" : "API_UNAVAILABLE"), Math.min(10000, deadline - startedAt));
      pollTimer = setInterval(inspect, 100);
      inspect();
    } catch {
      fail("DOM_UNAVAILABLE");
    }
  });
}
