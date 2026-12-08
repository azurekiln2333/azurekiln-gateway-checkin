/**
 * Bounded upstream HTTP client on Node's built-in fetch. TLS verification stays
 * on, redirects are refused (they could forward credentials to another origin),
 * bodies are size-limited and nothing is retried here.
 */

const MAX_RESPONSE_BYTES = 1024 * 1024;
const BROWSER_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:161.0) Gecko/20100101 Firefox/161.0";
const SECRET_SCOPE = Symbol("upstream secret scope");
const HIDDEN = "[已隐藏]";
const MAX_SECRET_CHARS = MAX_RESPONSE_BYTES;
const MAX_DIAGNOSTIC_PAIRS = 2048;
const DIAGNOSTIC_KEYS = /^(?:message|error|errors|detail|details|reason|raw)$/i;
const SECRET_KEYS = /^(?:password|passwordencrypted|totp|totpcode|totpsecret|access(?:token)?|refreshtoken|token|temptoken|flowtoken|apikey|secret|sessionid|sid|cookies?|turnstile|captcha)$/i;
const singleLine = (value) => value.replace(/[\u0000-\u001f\u007f]+/g, " ");

/** Known values live for one operation, including values replaced by rotation. */
export class SecretScope {
  #values = new Set();
  #diagnostics = new Set();
  #chars = 0;
  #diagnosticChars = 0;
  #overflow = false;

  remember(...values) {
    for (const value of values) {
      if (typeof value === "string" && value && !this.#values.has(value)) {
        if (this.#chars + value.length > MAX_SECRET_CHARS || this.#values.size >= 1024) this.#overflow = true;
        else {
          this.#values.add(value);
          this.#chars += value.length;
        }
      } else if (Array.isArray(value)) this.remember(...value);
      else if (value && typeof value === "object") this.remember(...Object.values(value));
    }
  }

  rememberFields(value, { request = false } = {}) {
    if (!value || typeof value !== "object") return;
    for (const [key, item] of Object.entries(value)) {
      const normalized = key.replace(/[-_]/g, "");
      if (SECRET_KEYS.test(normalized) || (request && /^(?:code|twofactorcode)$/i.test(normalized))) this.remember(item);
      if (DIAGNOSTIC_KEYS.test(key) && typeof item === "string" && !this.#diagnostics.has(item)) {
        if (this.#diagnosticChars + item.length > MAX_SECRET_CHARS || this.#diagnostics.size >= 256) this.#overflow = true;
        else {
          this.#diagnostics.add(item);
          this.#diagnosticChars += item.length;
        }
      }
      if (item && typeof item === "object") this.rememberFields(item, { request });
    }
  }

  rememberRequest(url, headers, body) {
    for (const [key, value] of new Headers(headers)) {
      if (/^(?:authorization|proxy-authorization|x-api-key|x-auth-session)$/i.test(key)) {
        this.remember(value, value.replace(/^(?:Bearer|Basic)\s+/i, ""));
      }
      if (key.toLowerCase() === "cookie") this.#rememberCookies(value.split(";"));
    }
    for (const [key, value] of new URL(url).searchParams) {
      if (SECRET_KEYS.test(key.replace(/[-_]/g, "")) || key === "code") this.remember(value);
    }
    this.rememberFields(body, { request: true });
  }

  rememberResponse(headers, data) {
    this.#rememberCookies(typeof headers.getSetCookie === "function" ? headers.getSetCookie() : []);
    for (const [key, value] of headers) {
      if (/^(?:authorization|proxy-authorization)$/i.test(key)) {
        this.remember(value, value.replace(/^(?:Bearer|Basic)\s+/i, ""));
      } else if (/^(?:x-auth-session|x-access-token|x-refresh-token)$/i.test(key)) {
        this.remember(value);
      }
    }
    this.rememberFields(data);
  }

  #rememberCookies(lines) {
    for (const line of lines) {
      const pair = line.split(";")[0];
      const index = pair.indexOf("=");
      if (index > 0) this.remember(pair.slice(index + 1).trim());
    }
  }

  #mask(value) {
    let result = value;
    const values = [...this.#values].sort((a, b) => b.length - a.length);
    for (const secret of values) {
      result = result.split(secret).join(HIDDEN);
      const normalized = singleLine(secret);
      if (normalized !== secret && normalized.trim()) result = result.split(normalized).join(HIDDEN);
    }
    return result;
  }

  safeMessage(value) {
    if (typeof value !== "string") return value;
    if (this.#overflow) return "站点返回了需要保护的诊断信息";
    if (this.#diagnostics.size * this.#values.size > MAX_DIAGNOSTIC_PAIRS) return "站点返回了需要保护的诊断信息";
    let result = value;
    // Keep protocol classification on the raw response. Redact before formatting
    // or truncation so a diagnostic cannot expose only the prefix of a secret.
    for (const raw of this.#diagnostics) {
      const safe = this.#mask(raw);
      const forms = [
        [cleanMessage(raw), cleanMessage(safe)],
        [singleLine(raw).slice(0, 200), singleLine(safe).slice(0, 200)],
        [cleanMessage(singleLine(raw).slice(0, 200)), cleanMessage(singleLine(safe).slice(0, 200))],
      ];
      for (const [unsafe, protectedText] of forms) {
        if (unsafe && unsafe !== protectedText) result = result.split(unsafe).join(protectedText);
      }
    }
    return this.#mask(result);
  }

  safeValue(value, seen = new WeakMap()) {
    if (typeof value === "string") return this.safeMessage(value);
    if (!value || typeof value !== "object") return value;
    if (seen.has(value)) return seen.get(value);
    const out = Array.isArray(value) ? [] : {};
    seen.set(value, out);
    for (const [key, item] of Object.entries(value)) out[key] = this.safeValue(item, seen);
    return out;
  }

  safeError(error) {
    if (!error || typeof error !== "object") return error;
    for (const key of ["message", "stack", "raw", "cause", "upstream"]) {
      if (error[key] instanceof Error) this.safeError(error[key]);
      else if (error[key] !== undefined) error[key] = this.safeValue(error[key]);
    }
    if (typeof error.stack === "string") error.stack = this.safeMessage(error.stack);
    return error;
  }

  clear() {
    this.#values.clear();
    this.#diagnostics.clear();
    this.#chars = 0;
    this.#diagnosticChars = 0;
    this.#overflow = false;
  }
}

/** Attach request-bound hooks without changing the adapter/fetch contract. */
export function protectFetch(fetchImpl, getScope) {
  const wrapped = (...args) => fetchImpl(...args);
  wrapped[SECRET_SCOPE] = getScope;
  return wrapped;
}

export class UpstreamError extends Error {
  constructor(code, message, { status = 0, upstream = null, transient = false } = {}) {
    super(message);
    this.code = code;
    this.status = status;
    this.upstream = upstream;
    this.transient = transient;
  }
}

/** A tiny per-account cookie jar: name -> value, scoped to one site. */
export class CookieJar {
  constructor(entries = {}) {
    this.cookies = new Map(Object.entries(entries || {}));
  }

  absorb(headers) {
    const list = typeof headers.getSetCookie === "function" ? headers.getSetCookie() : [];
    for (const line of list) {
      const [pair, ...attrs] = line.split(";");
      const index = pair.indexOf("=");
      if (index <= 0) continue;
      const name = pair.slice(0, index).trim();
      const value = pair.slice(index + 1).trim();
      const expired = attrs.some((attr) => {
        const [key, val = ""] = attr.split("=");
        const k = key.trim().toLowerCase();
        return (k === "max-age" && Number(val) <= 0)
          || (k === "expires" && Date.parse(val) < Date.now());
      });
      if (!value || expired) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
  }

  get(name) {
    return this.cookies.get(name) || "";
  }

  header() {
    return [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; ");
  }

  get size() {
    return this.cookies.size;
  }

  toJSON() {
    return Object.fromEntries(this.cookies);
  }
}

async function readBounded(response) {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > MAX_RESPONSE_BYTES) {
      await reader.cancel().catch(() => {});
      throw new UpstreamError("RESPONSE_TOO_LARGE", "上游响应超过 1 MiB 限制");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/**
 * Perform one JSON request. Returns { status, data, headers }. `data` is the
 * parsed JSON object, or null when the body is not JSON.
 */
export async function requestJson(url, {
  method = "GET", headers = {}, body, jar = null, timeoutMs = 20000, fetchImpl = globalThis.fetch,
} = {}) {
  const finalHeaders = {
    Accept: "application/json, text/plain, */*",
    "User-Agent": BROWSER_UA,
    ...headers,
  };
  if (body !== undefined) finalHeaders["Content-Type"] = "application/json";
  if (jar && jar.size) finalHeaders.Cookie = jar.header();
  const scope = fetchImpl[SECRET_SCOPE]?.();
  scope?.rememberRequest(url, finalHeaders, body);
  let response;
  try {
    response = await fetchImpl(url, {
      method,
      headers: finalHeaders,
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    if (error?.name === "TimeoutError" || error?.name === "AbortError") {
      throw new UpstreamError("TIMEOUT", "请求站点超时", { transient: true });
    }
    const cause = error?.cause?.code || "";
    if (/CERT|SSL|TLS/i.test(cause)) {
      throw new UpstreamError("TLS", `站点 HTTPS 证书校验失败（${cause}）`);
    }
    throw new UpstreamError("NETWORK", `无法连接站点${cause ? `（${cause}）` : ""}`, { transient: true });
  }
  scope?.rememberResponse(response.headers, null);
  if (jar) jar.absorb(response.headers);
  if (response.status >= 300 && response.status < 400) {
    throw new UpstreamError("REDIRECT", `站点返回重定向（HTTP ${response.status}），已拒绝跟随`, { status: response.status });
  }
  const text = await readBounded(response);
  let data = null;
  try {
    const parsed = JSON.parse(text);
    data = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    data = null;
  }
  scope?.rememberResponse(response.headers, data);
  return { status: response.status, data, headers: response.headers, text };
}

/** Normalize a site URL: scheme + host[:port] + optional path, no trailing slash or /api suffix. */
export function normalizeBaseUrl(input) {
  const raw = String(input ?? "").trim();
  if (!raw) throw new TypeError("请填写站点地址");
  let url;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    throw new TypeError("站点地址格式不正确");
  }
  if (url.username || url.password) throw new TypeError("站点地址不能包含账号密码");
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) {
    throw new TypeError("站点地址必须使用 HTTPS（本机调试地址可用 HTTP）");
  }
  let pathname = url.pathname.replace(/\/+$/, "");
  pathname = pathname.replace(/\/api(?:\/v1)?$/i, "");
  return `${url.protocol}//${url.host}${pathname}`;
}

export function originOf(baseUrl) {
  return new URL(baseUrl).origin;
}

/** Short, single-line upstream message with long token-like strings masked. */
export function cleanMessage(value, fallback = "") {
  if (typeof value !== "string") return fallback;
  const text = value.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/[A-Za-z0-9._~+/=-]{48,}/g, "[已隐藏]").trim();
  return text ? text.slice(0, 200) : fallback;
}
