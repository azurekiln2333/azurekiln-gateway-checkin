export const PROTOCOL_VERSION = 1;
export const REQUEST_TTL_MS = 120000;
export const UPSTREAMS = Object.freeze({
  "https://xingchiapi.com": Object.freeze({ loginPath: "/login" }),
  "https://runanytime.hxi.me": Object.freeze({ loginPath: "/login" }),
});
const NONCE = /^[A-Za-z0-9_-]{22,64}$/;
const ACTIONS = new Set(["login", "refresh", "status", "checkin", "save", "preview", "checkin-once"]);
const REQUEST_FIELDS = ["version", "panelOrigin", "pageNonce", "requestNonce", "accountId", "action", "kind", "siteOrigin", "siteKey"].sort();

export function pageIdentity(value) {
  const url = new URL(value);
  const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  if ((url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) || url.username || url.password) {
    throw new TypeError("Only HTTPS or a loopback panel is allowed");
  }
  return { origin: url.origin, path: url.pathname };
}

export function normalizeRequest(value) {
  if (!value || typeof value !== "object" || Array.isArray(value) || value.version !== PROTOCOL_VERSION) throw new TypeError("Unsupported bridge request");
  const keys = Object.keys(value).sort();
  if (keys.length !== REQUEST_FIELDS.length || keys.some((key, index) => key !== REQUEST_FIELDS[index])) throw new TypeError("Unexpected bridge request field");
  const panel = pageIdentity(value.panelOrigin);
  const site = pageIdentity(value.siteOrigin);
  if (value.panelOrigin !== panel.origin || value.siteOrigin !== site.origin || !Object.hasOwn(UPSTREAMS, site.origin)) throw new TypeError("Unsupported origin");
  for (const key of ["pageNonce", "requestNonce"]) if (typeof value[key] !== "string" || !NONCE.test(value[key])) throw new TypeError("Invalid nonce");
  if (typeof value.accountId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(value.accountId)) throw new TypeError("Invalid account binding");
  if (!ACTIONS.has(value.action)) throw new TypeError("Invalid operation binding");
  // Only Runanytime has evidence for an independent /login widget using the
  // check-in key without action/cData; never activate its original callback.
  if (value.kind === "checkin" && (site.origin !== "https://runanytime.hxi.me"
      || !["checkin", "checkin-once"].includes(value.action))) {
    throw Object.assign(new Error("Check-in popup is not enabled: its independent side-effect-free path is not verified"), { code: "CHECKIN_FAIL_CLOSED" });
  }
  if (value.kind !== "login" && value.kind !== "checkin") throw new TypeError("Unsupported challenge kind");
  if (typeof value.siteKey !== "string" || !value.siteKey || value.siteKey.length > 256 || /\s|[\u0000-\u001f\u007f]/.test(value.siteKey)) throw new TypeError("Invalid public sitekey");
  return Object.freeze({ ...value });
}

function documentIdentity(value) {
  if (!value || !Number.isInteger(value.tabId) || value.tabId < 0 || typeof value.documentId !== "string" || !value.documentId
      || value.frameId !== 0) throw new TypeError("Exact top-level document identity is required");
  return Object.freeze({ tabId: value.tabId, documentId: value.documentId, frameId: 0, ...pageIdentity(value.url) });
}
function sameDocument(expected, actual) {
  const identity = documentIdentity(actual);
  return expected.tabId === identity.tabId && expected.documentId === identity.documentId && expected.origin === identity.origin && expected.path === identity.path;
}

/** One volatile operation. Worker restart loses it: no grants/tokens in storage. */
export class VerificationBroker {
  #entry = null;
  #now;
  constructor({ now = Date.now } = {}) { this.#now = now; }

  begin({ panel, request, userGesture }) {
    if (userGesture !== true) throw new TypeError("Explicit toolbar approval is required");
    this.snapshot(); // A stale slot must not block the next explicit approval.
    if (this.#entry) throw new Error("Cancel the current verification before starting another");
    const normalized = normalizeRequest(request);
    const identity = documentIdentity(panel);
    if (identity.origin !== normalized.panelOrigin) throw new TypeError("Panel origin mismatch");
    this.#entry = { request: normalized, panel: identity, expiresAt: this.#now() + REQUEST_TTL_MS, popupTabId: null, upstream: null };
    return this.snapshot();
  }

  bindPopup(tabId) {
    const entry = this.#live();
    if (!Number.isInteger(tabId) || tabId < 0 || entry.popupTabId !== null) throw new TypeError("Invalid popup binding");
    entry.popupTabId = tabId;
  }

  arm({ upstream, userGesture }) {
    const entry = this.#live();
    if (userGesture !== true || entry.upstream) throw new TypeError("A fresh upstream toolbar approval is required");
    const identity = documentIdentity(upstream);
    if (identity.tabId !== entry.popupTabId || identity.origin !== entry.request.siteOrigin
        || identity.path !== UPSTREAMS[entry.request.siteOrigin].loginPath) throw new TypeError("Unbound upstream document");
    entry.upstream = identity;
    return this.snapshot();
  }

  consume({ upstream, requestNonce, accountId, action, kind, token }) {
    const entry = this.#live();
    if (!entry.upstream || !sameDocument(entry.upstream, upstream)) throw new TypeError("Upstream document changed");
    for (const [key, value] of Object.entries({ requestNonce, accountId, action, kind })) {
      if (value !== entry.request[key]) throw new TypeError("Operation binding mismatch");
    }
    if (typeof token !== "string" || !token || token.length > 4096 || /\s|[\u0000-\u001f\u007f]/.test(token)) throw new TypeError("Invalid one-time response");
    const result = { ...this.snapshot(), token };
    this.#entry = null; // Delete before asynchronous delivery: replay has no slot.
    return result;
  }

  assertPanel(panel, pageNonce, requestNonce) {
    const entry = this.#live();
    if (!sameDocument(entry.panel, panel) || pageNonce !== entry.request.pageNonce || requestNonce !== entry.request.requestNonce) throw new TypeError("Panel document changed");
    return this.snapshot();
  }

  cancel() { const previous = this.snapshot(); this.#entry = null; return previous; }
  restart() { this.#entry = null; }
  snapshot() {
    if (this.#entry && this.#entry.expiresAt <= this.#now()) this.#entry = null;
    if (!this.#entry) return null;
    return structuredClone(this.#entry);
  }
  #live() {
    if (!this.snapshot()) throw Object.assign(new Error("Verification session lost or expired; authorize again"), { code: "SESSION_LOST" });
    return this.#entry;
  }
}
