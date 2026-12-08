import { normalizeRequest, PROTOCOL_VERSION, REQUEST_TTL_MS } from "../../browser-extension/protocol.js";

const REQUEST_FIELDS = ["version", "panelOrigin", "pageNonce", "requestNonce", "accountId", "action", "kind", "siteOrigin", "siteKey"];
const ERROR_TEXT = {
  CANCELLED: "已取消人机验证，表单和待处理操作已保留",
  EXPIRED: "人机验证已过期，请重新发起验证",
  SESSION_LOST: "验证扩展连接已断开，请重新点击操作并批准扩展",
  PAGE_CHANGED: "验证页面或账号已改变，请重新发起验证",
  CHECKIN_FAIL_CLOSED: "此签到验证尚未启用独占验证窗口，请在原站手动处理后刷新状态",
  UNSUPPORTED_SITE: "此站点尚未接入验证扩展，请在原站处理后刷新状态",
  SITEKEY_MISSING: "站点未提供验证公钥，请重新检测站点后重试",
  BUSY: "另一个人机验证正在进行，请先完成或取消它",
  API_UNAVAILABLE: "原站验证组件未就绪，请重新发起验证",
  DOM_UNAVAILABLE: "原站验证窗口未就绪，请重新发起验证",
  CSP_BLOCKED: "原站阻止了验证组件，请在原站处理后刷新状态",
  RENDER_FAILED: "原站验证组件启动失败，请重新发起验证",
  WIDGET_ERROR: "原站人机验证失败，请重新发起验证",
  WIDGET_EXPIRED: "原站人机验证已过期，请重新发起验证",
  INVALID_RESULT: "验证扩展返回了无效结果，请重新发起验证",
  WRONG_PAGE: "验证扩展未连接到指定页面，请重新批准正确页面",
};

export class VerificationError extends Error {
  constructor(code) {
    super(ERROR_TEXT[code] || ERROR_TEXT.SESSION_LOST);
    this.code = Object.hasOwn(ERROR_TEXT, code) ? code : "SESSION_LOST";
  }
}

/** No token enters the observable state, DOM, storage or navigation. */
export function createVerificationController({ window: win, document: doc, now = Date.now,
  setTimer = setTimeout, clearTimer = clearTimeout, nonce } = {}) {
  const randomNonce = nonce || (() => [...win.crypto.getRandomValues(new Uint8Array(24))]
    .map((value) => value.toString(16).padStart(2, "0")).join(""));
  const pageNonce = randomNonce();
  const listeners = new Set();
  let pending = null;
  const snapshot = () => pending ? { request: { ...pending.request }, expiresAt: pending.expiresAt } : null;
  const publish = () => { for (const listener of listeners) listener(snapshot()); };
  const sameRequest = (actual, expected) => actual && typeof actual === "object" && !Array.isArray(actual)
    && Object.keys(actual).length === REQUEST_FIELDS.length
    && REQUEST_FIELDS.every((key) => Object.hasOwn(actual, key) && actual[key] === expected[key]);

  function requestVerification({ site, accountId, action, kind = "login", signal } = {}) {
    if (signal?.aborted) return Promise.reject(new VerificationError("CANCELLED"));
    if (pending) return Promise.reject(new VerificationError("BUSY"));
    if (kind !== "login") return Promise.reject(new VerificationError("CHECKIN_FAIL_CLOSED"));
    if (!site?.info?.turnstileSiteKey) return Promise.reject(new VerificationError("SITEKEY_MISSING"));
    let request;
    try {
      request = normalizeRequest({
        version: PROTOCOL_VERSION, panelOrigin: win.location.origin, pageNonce, requestNonce: randomNonce(),
        accountId, action, kind, siteOrigin: new URL(site.baseUrl).origin, siteKey: site.info.turnstileSiteKey,
      });
    } catch {
      return Promise.reject(new VerificationError("UNSUPPORTED_SITE"));
    }
    if (doc.getElementById("gc-verification-request")) return Promise.reject(new VerificationError("BUSY"));
    return new Promise((resolve, reject) => {
      const node = doc.createElement("script");
      node.id = "gc-verification-request";
      node.type = "application/json";
      node.textContent = JSON.stringify(request);
      const href = win.location.href;
      const expiresAt = now() + REQUEST_TTL_MS;
      let timer;
      let observer;
      const matches = () => node.isConnected && win.location.href === href
        && node.textContent === JSON.stringify(request);
      const finish = (error, token) => {
        if (pending?.node !== node) return;
        pending = null; // Consume before DOM cleanup, messages or any caller continuation.
        clearTimer(timer);
        observer?.disconnect();
        signal?.removeEventListener("abort", cancel);
        win.removeEventListener("message", onMessage);
        win.removeEventListener("pagehide", cancel);
        win.removeEventListener("hashchange", onNavigation);
        win.removeEventListener("popstate", onNavigation);
        node.remove();
        if (error) win.postMessage({ channel: "gc-verification-cancel", pageNonce, requestNonce: request.requestNonce }, request.panelOrigin);
        publish();
        if (error) reject(new VerificationError(error));
        else resolve(token);
      };
      const cancel = () => finish("CANCELLED");
      const onNavigation = () => { if (!matches()) finish("PAGE_CHANGED"); };
      const onMessage = (event) => {
        if (event.source !== win || event.origin !== request.panelOrigin || event.data?.channel !== "gc-verification-result"
          || !sameRequest(event.data.request, request)) return;
        if (now() >= expiresAt) { finish("EXPIRED"); return; }
        if (!matches()) { finish("PAGE_CHANGED"); return; }
        if (event.data.error !== undefined) {
          finish(Object.hasOwn(ERROR_TEXT, event.data.error) ? event.data.error : "SESSION_LOST");
          return;
        }
        const token = event.data.token;
        if (typeof token !== "string" || !token || token.length > 4096 || /\s|[\u0000-\u001f\u007f]/.test(token)) {
          finish("INVALID_RESULT");
          return;
        }
        finish(null, token);
      };
      pending = { node, request, expiresAt, cancel };
      win.addEventListener("message", onMessage);
      win.addEventListener("pagehide", cancel);
      win.addEventListener("hashchange", onNavigation);
      win.addEventListener("popstate", onNavigation);
      signal?.addEventListener("abort", cancel, { once: true });
      doc.body.appendChild(node);
      if (win.MutationObserver) {
        observer = new win.MutationObserver(onNavigation);
        observer.observe(doc.documentElement, { subtree: true, childList: true, characterData: true });
      }
      timer = setTimer(() => finish("EXPIRED"), REQUEST_TTL_MS);
      publish();
    });
  }
  return {
    requestVerification,
    cancelVerification: () => pending?.cancel(),
    subscribeVerification(listener) { listeners.add(listener); listener(snapshot()); return () => listeners.delete(listener); },
    snapshot,
  };
}

let controller;
const current = () => controller ||= createVerificationController({ window, document });
export const requestVerification = (options) => current().requestVerification(options);
export const cancelVerification = () => controller?.cancelVerification();
export const subscribeVerification = (listener) => current().subscribeVerification(listener);
