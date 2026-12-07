/**
 * Bounded upstream HTTP client on Node's built-in fetch. TLS verification stays
 * on, redirects are refused (they could forward credentials to another origin),
 * bodies are size-limited and nothing is retried here.
 */

const MAX_RESPONSE_BYTES = 1024 * 1024;
const BROWSER_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:161.0) Gecko/20100101 Firefox/161.0";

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
