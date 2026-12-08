import crypto from "node:crypto";

const MAX_JSON_BYTES = 1024 * 1024;
const MAX_TOKEN_CHARS = 64 * 1024;
const REQUEST_TIMEOUT_MS = 5000;
const CACHE_TTL_MS = 5 * 60 * 1000;
const discoveryCache = new Map();
const jwksCache = new Map();
const decodeJson = (value) => JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
const secureEqual = (left, right) => {
  if (typeof left !== "string" || typeof right !== "string") return false;
  const a = crypto.createHash("sha256").update(left).digest();
  const b = crypto.createHash("sha256").update(right).digest();
  return crypto.timingSafeEqual(a, b) && left.length === right.length;
};
const safe = (condition, reason) => {
  if (!condition) throw new OidcError(reason);
};

export class OidcError extends Error {
  constructor(reason) {
    super(reason);
    this.name = "OidcError";
    this.reason = reason;
  }
}

export function normalizeIssuer(value) {
  if (typeof value !== "string" || !value.trim() || value.length > 2048) throw new OidcError("issuer_invalid");
  let url;
  try { url = new URL(value.trim()); } catch { throw new OidcError("issuer_invalid"); }
  safe(["https:", "http:"].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash,
    "issuer_invalid");
  safe(!/[\u0000-\u0020\u007f]/.test(value), "issuer_invalid");
  const normalized = `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
  return normalized;
}

function isLoopback(hostname) {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  return host === "localhost" || host === "::1" || host === "127.0.0.1" || /^127(?:\.\d{1,3}){3}$/.test(host);
}

export function validateEndpoint(value, { allowLocal = false } = {}) {
  if (typeof value !== "string" || !value || value.length > 2048 || /[\u0000-\u0020\u007f]/.test(value)) {
    throw new OidcError("endpoint_invalid");
  }
  let url;
  try { url = new URL(value); } catch { throw new OidcError("endpoint_invalid"); }
  safe(!url.username && !url.password && !url.hash, "endpoint_invalid");
  safe(url.protocol === "https:" || (allowLocal && url.protocol === "http:" && isLoopback(url.hostname)),
    "endpoint_insecure");
  return url;
}

export function resetOidcCaches() {
  discoveryCache.clear();
  jwksCache.clear();
}

async function responseJson(response, reason) {
  safe(response && response.status >= 200 && response.status < 300, reason);
  let text;
  if (response.body?.getReader) {
    const reader = response.body.getReader();
    const chunks = [];
    let size = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > MAX_JSON_BYTES) {
          await reader.cancel();
          throw new OidcError(reason);
        }
        chunks.push(Buffer.from(value));
      }
    } finally {
      reader.releaseLock?.();
    }
    text = Buffer.concat(chunks).toString("utf8");
  } else {
    text = await response.text();
    safe(Buffer.byteLength(text, "utf8") <= MAX_JSON_BYTES, reason);
  }
  try {
    const value = JSON.parse(text);
    safe(value && typeof value === "object" && !Array.isArray(value), reason);
    return value;
  } catch {
    throw new OidcError(reason);
  }
}

async function requestJson(url, { fetchImpl = globalThis.fetch, method = "GET", headers, body, reason, allowLocal = false } = {}) {
  validateEndpoint(url, { allowLocal });
  safe(typeof fetchImpl === "function", reason);
  let response;
  try {
    response = await fetchImpl(url, {
      method,
      headers,
      body,
      redirect: "error",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    throw new OidcError(reason);
  }
  return responseJson(response, reason);
}

function localAllowed(config, options = {}) {
  return options.allowLocal === true && config.allowInsecureLocalTest === true;
}

export async function discoverProvider(config, options = {}) {
  const issuer = normalizeIssuer(config.issuer);
  const allowLocal = localAllowed(config, options);
  validateEndpoint(issuer, { allowLocal });
  const now = typeof options.now === "function" ? options.now() : Date.now();
  const cached = discoveryCache.get(issuer);
  if (!options.forceRefresh && cached && cached.expiresAt > now) return cached.value;
  const url = `${issuer}/.well-known/openid-configuration`;
  const raw = await requestJson(url, {
    fetchImpl: options.fetchImpl,
    reason: "discovery_failed",
    allowLocal,
  });
  safe(typeof raw.issuer === "string" && raw.issuer === issuer, "discovery_failed");
  for (const field of ["authorization_endpoint", "token_endpoint", "jwks_uri"]) {
    safe(typeof raw[field] === "string", "discovery_failed");
    validateEndpoint(raw[field], { allowLocal });
  }
  if (raw.userinfo_endpoint !== undefined && raw.userinfo_endpoint !== null) {
    validateEndpoint(raw.userinfo_endpoint, { allowLocal });
  }
  safe(Array.isArray(raw.id_token_signing_alg_values_supported)
    && raw.id_token_signing_alg_values_supported.includes("RS256"), "discovery_failed");
  const value = Object.freeze({
    issuer,
    authorizationEndpoint: raw.authorization_endpoint,
    tokenEndpoint: raw.token_endpoint,
    jwksUri: raw.jwks_uri,
    userinfoEndpoint: raw.userinfo_endpoint || "",
  });
  discoveryCache.set(issuer, { value, expiresAt: now + CACHE_TTL_MS });
  return value;
}

export async function loadJwks(jwksUri, options = {}) {
  const allowLocal = options.allowLocal === true;
  const endpoint = validateEndpoint(jwksUri, { allowLocal }).href;
  const now = typeof options.now === "function" ? options.now() : Date.now();
  const cached = jwksCache.get(endpoint);
  if (!options.forceRefresh && cached && cached.expiresAt > now) return cached.value;
  const raw = await requestJson(endpoint, {
    fetchImpl: options.fetchImpl,
    reason: "jwks_failed",
    allowLocal,
  });
  safe(Array.isArray(raw.keys) && raw.keys.length > 0 && raw.keys.length <= 128, "jwks_failed");
  const keys = raw.keys.filter((key) => key && key.kty === "RSA" && typeof key.kid === "string"
    && key.kid.length > 0 && (!key.use || key.use === "sig") && (!key.alg || key.alg === "RS256")
    && typeof key.n === "string" && typeof key.e === "string");
  safe(keys.length > 0, "jwks_failed");
  const value = Object.freeze(keys.map((key) => Object.freeze({ ...key })));
  jwksCache.set(endpoint, { value, expiresAt: now + CACHE_TTL_MS });
  return value;
}

export function createPkce() {
  const verifier = crypto.randomBytes(32).toString("base64url");
  return Object.freeze({ verifier, challenge: crypto.createHash("sha256").update(verifier).digest("base64url") });
}

export function createTransaction() {
  return Object.freeze({
    id: crypto.randomBytes(32).toString("base64url"),
    state: crypto.randomBytes(32).toString("base64url"),
    nonce: crypto.randomBytes(32).toString("base64url"),
    ...createPkce(),
  });
}

export function buildAuthorizationUrl(config, args) {
  const discovery = args.discovery;
  const endpoint = validateEndpoint(discovery.authorizationEndpoint, {
    allowLocal: localAllowed(config, args),
  });
  endpoint.search = "";
  const scope = typeof config.scope === "string" ? config.scope : "openid profile email roles";
  const query = {
    response_type: "code",
    response_mode: "query",
    client_id: config.clientId,
    redirect_uri: args.redirectUri,
    scope,
    state: args.state,
    nonce: args.nonce,
    code_challenge: args.codeChallenge,
    code_challenge_method: "S256",
  };
  for (const [key, value] of Object.entries(query)) {
    safe(typeof value === "string" && value.length > 0 && value.length <= 4096
      && !/[\u0000-\u001f\u007f]/.test(value), "authorization_invalid");
    endpoint.searchParams.set(key, value);
  }
  return endpoint.href;
}

export async function exchangeAuthorizationCode(config, args, options = {}) {
  const allowLocal = localAllowed(config, options);
  const tokenEndpoint = validateEndpoint(args.discovery.tokenEndpoint, { allowLocal });
  safe(args && typeof args.code === "string" && args.code.length > 0 && args.code.length <= 4096
    && typeof args.codeVerifier === "string" && args.codeVerifier.length >= 43 && args.codeVerifier.length <= 128
    && typeof args.redirectUri === "string" && args.redirectUri.length <= 4096, "token_exchange_failed");
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    code: args.code,
    redirect_uri: args.redirectUri,
    code_verifier: args.codeVerifier,
  });
  safe(args.code.length <= 4096, "token_exchange_failed");
  safe(typeof config.clientId === "string" && config.clientId.length > 0 && config.clientId.length <= 1024
    && typeof config.clientSecret === "string" && config.clientSecret.length > 0 && config.clientSecret.length <= 4096,
  "token_exchange_failed");
  const encodedClient = new URLSearchParams({ client_id: config.clientId }).toString().slice("client_id=".length);
  const encodedSecret = new URLSearchParams({ client_secret: config.clientSecret }).toString().slice("client_secret=".length);
  const basic = Buffer.from(`${encodedClient}:${encodedSecret}`, "utf8").toString("base64");
  const result = await requestJson(tokenEndpoint.href, {
    fetchImpl: options.fetchImpl,
    method: "POST",
    headers: {
      Authorization: `Basic ${basic}`,
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
    },
    body: body.toString(),
    reason: "token_exchange_failed",
    allowLocal,
  });
  safe(typeof result.id_token === "string" && result.id_token.length <= MAX_TOKEN_CHARS, "token_exchange_failed");
  if (result.access_token !== undefined) safe(typeof result.access_token === "string" && result.access_token.length <= MAX_TOKEN_CHARS,
    "token_exchange_failed");
  return Object.freeze({ idToken: result.id_token, accessToken: result.access_token || "" });
}

export async function fetchUserInfo(discovery, accessToken, options = {}) {
  if (!discovery.userinfoEndpoint) return null;
  if (typeof accessToken !== "string" || !accessToken || accessToken.length > MAX_TOKEN_CHARS
    || /[\u0000-\u0020\u007f]/.test(accessToken)) throw new OidcError("userinfo_failed");
  return requestJson(discovery.userinfoEndpoint, {
    fetchImpl: options.fetchImpl,
    headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" },
    reason: "userinfo_failed",
    allowLocal: options.allowLocal === true,
  });
}

function decodeJwt(idToken) {
  if (typeof idToken !== "string" || idToken.length > MAX_TOKEN_CHARS) throw new OidcError("token_invalid");
  const parts = idToken.split(".");
  safe(parts.length === 3 && parts.every(Boolean), "token_invalid");
  let header;
  let claims;
  try {
    header = decodeJson(parts[0]);
    claims = decodeJson(parts[1]);
  } catch {
    throw new OidcError("token_invalid");
  }
  safe(header && typeof header === "object" && !Array.isArray(header)
    && claims && typeof claims === "object" && !Array.isArray(claims), "token_invalid");
  return { parts, header, claims };
}

function signingKey(jwks, kid) {
  const matches = jwks.filter((key) => key.kid === kid && key.kty === "RSA"
    && (!key.use || key.use === "sig") && (!key.alg || key.alg === "RS256"));
  safe(matches.length === 1, "unknown_key");
  let key;
  try { key = crypto.createPublicKey({ key: matches[0], format: "jwk" }); } catch { throw new OidcError("signature_invalid"); }
  safe(key.asymmetricKeyType === "rsa" && (key.asymmetricKeyDetails?.modulusLength || 0) >= 2048, "signature_invalid");
  return key;
}

export function verifyIdToken(idToken, args = {}) {
  const { parts, header, claims } = decodeJwt(idToken);
  safe(header.alg === "RS256" && typeof header.kid === "string" && header.kid.length <= 256
    && !header.crit && !header.jku && !header.x5u, "signature_invalid");
  safe(Array.isArray(args.jwks), "unknown_key");
  const key = signingKey(args.jwks, header.kid);
  let valid = false;
  try {
    valid = crypto.verify("RSA-SHA256", Buffer.from(`${parts[0]}.${parts[1]}`), key, Buffer.from(parts[2], "base64url"));
  } catch { valid = false; }
  safe(valid, "signature_invalid");

  const config = args.config || {};
  const issuer = normalizeIssuer(args.issuer || config.issuer || "");
  safe(claims.iss === issuer, "issuer_mismatch");
  const audience = typeof claims.aud === "string" ? [claims.aud] : claims.aud;
  safe(Array.isArray(audience) && audience.length > 0 && audience.every((value) => typeof value === "string")
    && audience.includes(config.clientId), "audience_mismatch");
  if (audience.length > 1 || claims.azp !== undefined) safe(claims.azp === config.clientId, "audience_mismatch");
  const nowSeconds = Math.floor((typeof args.now === "function" ? args.now() : Date.now()) / 1000);
  const skew = args.clockSkewSeconds ?? 60;
  safe(Number.isInteger(skew) && skew >= 0 && skew <= 120, "token_invalid");
  safe(Number.isInteger(claims.exp) && claims.exp > nowSeconds - skew, "token_expired");
  safe(Number.isInteger(claims.iat) && claims.iat <= nowSeconds + skew, "token_invalid");
  if (claims.nbf !== undefined) safe(Number.isInteger(claims.nbf) && claims.nbf <= nowSeconds + skew, "token_invalid");
  safe(typeof claims.nonce === "string" && secureEqual(claims.nonce, args.nonce), "nonce_mismatch");
  safe(typeof claims.sub === "string" && claims.sub.length > 0 && claims.sub.length <= 512
    && !/[\u0000-\u001f\u007f]/.test(claims.sub), "token_invalid");
  return Object.freeze({ ...claims });
}

export async function verifyIdTokenForConfig(config, idToken, args = {}) {
  const discovery = args.discovery || await discoverProvider(config, args);
  const allowLocal = localAllowed(config, args);
  let jwks = args.jwks || await loadJwks(discovery.jwksUri, {
    fetchImpl: args.fetchImpl,
    now: args.now,
    allowLocal,
  });
  const verifyArgs = { ...args, config, issuer: discovery.issuer, jwks };
  try {
    return verifyIdToken(idToken, verifyArgs);
  } catch (error) {
    if (!(error instanceof OidcError) || error.reason !== "unknown_key" || args.jwks) throw error;
  }
  jwks = await loadJwks(discovery.jwksUri, {
    fetchImpl: args.fetchImpl,
    now: args.now,
    allowLocal,
    forceRefresh: true,
  });
  return verifyIdToken(idToken, { ...verifyArgs, jwks });
}

function display(value, max) {
  return typeof value === "string" && value.length <= max && !/[\u0000-\u001f\u007f]/.test(value) ? value : "";
}

export function identityFromClaims(idClaims, userInfo, { issuer } = {}) {
  if (!idClaims || typeof idClaims.sub !== "string" || !idClaims.sub || idClaims.sub.length > 512
    || /[\u0000-\u001f\u007f]/.test(idClaims.sub)) throw new OidcError("token_invalid");
  if (userInfo !== null && userInfo !== undefined) {
    if (!userInfo || typeof userInfo !== "object" || userInfo.sub !== idClaims.sub) throw new OidcError("userinfo_mismatch");
  }
  const source = userInfo || idClaims;
  return Object.freeze({
    issuer: normalizeIssuer(issuer || idClaims.iss),
    sub: idClaims.sub,
    name: display(source.name, 256) || display(source.preferred_username, 256),
    email: display(source.email, 320),
    picture: display(source.picture, 2048),
  });
}
