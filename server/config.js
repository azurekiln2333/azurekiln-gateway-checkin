import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function intFrom(value, fallback, min, max) {
  const parsed = Number.parseInt(value ?? "", 10);
  return Number.isInteger(parsed) && parsed >= min && parsed <= max ? parsed : fallback;
}

function authBoolean(value, fallback, name) {
  if (value === undefined || value === null || value === "") return fallback;
  if (value === true || value === "true") return true;
  if (value === false || value === "false") return false;
  throw new Error(`${name} must be true or false`);
}

function authBoundedInt(value, fallback, min, max, name) {
  if (value === undefined || value === null || value === "") return fallback;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(`${name} must be between ${min} and ${max}`);
  }
  return parsed;
}

function authList(value, name, maxLength = 512) {
  if (value === undefined || value === null || value === "") return [];
  if (typeof value !== "string" || value.length > 8192) throw new Error(`${name} is invalid`);
  const values = value.split(",").map((item) => item.trim());
  if (values.some((item) => !item || item.length > maxLength || /[\u0000-\u001f\u007f]/.test(item))) {
    throw new Error(`${name} is invalid`);
  }
  return [...new Set(values)];
}

function normalizePublicUrl(value) {
  if (!value) return "";
  if (typeof value !== "string" || value.length > 2048) throw new Error("PUBLIC_URL is invalid");
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error("PUBLIC_URL is invalid");
  }
  if (!["https:", "http:"].includes(parsed.protocol) || parsed.username || parsed.password
    || parsed.search || parsed.hash || /[\u0000-\u0020\u007f]/.test(value)) {
    throw new Error("PUBLIC_URL is invalid");
  }
  const pathname = parsed.pathname.replace(/\/+$/, "");
  return `${parsed.origin}${pathname}`;
}

function authConfig(env) {
  const enabled = authBoolean(env.OIDC_ENABLED, false, "OIDC_ENABLED");
  const mode = env.AUTH_MODE || "admin-only";
  if (!["admin-only", "multiuser"].includes(mode)) throw new Error("AUTH_MODE must be admin-only or multiuser");
  const publicUrl = normalizePublicUrl(env.PUBLIC_URL || "");
  const issuer = typeof env.OIDC_ISSUER === "string" ? env.OIDC_ISSUER.trim().replace(/\/+$/, "") : "";
  const clientId = typeof env.OIDC_CLIENT_ID === "string" ? env.OIDC_CLIENT_ID.trim() : "";
  const clientSecret = typeof env.OIDC_CLIENT_SECRET === "string" ? env.OIDC_CLIENT_SECRET : "";
  const scope = typeof env.OIDC_SCOPE === "string" && env.OIDC_SCOPE.trim()
    ? env.OIDC_SCOPE.trim() : "openid profile email roles";
  const providerName = typeof env.OIDC_PROVIDER_NAME === "string" && env.OIDC_PROVIDER_NAME.trim()
    ? env.OIDC_PROVIDER_NAME.trim() : "SSO";
  const adminSubjects = authList(env.OIDC_ADMIN_SUBJECTS, "OIDC_ADMIN_SUBJECTS");
  const adminRoleClaim = typeof env.OIDC_ADMIN_ROLE_CLAIM === "string" ? env.OIDC_ADMIN_ROLE_CLAIM.trim() : "";
  const adminRoleValues = authList(env.OIDC_ADMIN_ROLE_VALUES, "OIDC_ADMIN_ROLE_VALUES");
  const sessionTtlMs = authBoundedInt(env.AUTH_SESSION_TTL_MS, 12 * 60 * 60 * 1000,
    5 * 60 * 1000, 30 * 24 * 60 * 60 * 1000, "AUTH_SESSION_TTL_MS");
  const transactionTtlMs = authBoundedInt(env.AUTH_TRANSACTION_TTL_MS, 10 * 60 * 1000,
    60 * 1000, 30 * 60 * 1000, "AUTH_TRANSACTION_TTL_MS");
  const normalizedScope = scope.split(/\s+/);
  if (adminRoleClaim && !normalizedScope.includes("roles")) normalizedScope.push("roles");
  const effectiveScope = [...new Set(normalizedScope)].join(" ");
  if (effectiveScope.length > 1024 || /[\u0000-\u001f\u007f]/.test(effectiveScope)
    || effectiveScope.split(/\s+/).some((item) => !/^[A-Za-z0-9:._/-]+$/.test(item))
    || !effectiveScope.split(/\s+/).includes("openid")) {
    throw new Error("OIDC_SCOPE is invalid");
  }
  if (providerName.length > 80 || /[\u0000-\u001f\u007f]/.test(providerName)) {
    throw new Error("OIDC_PROVIDER_NAME is invalid");
  }
  if (adminRoleClaim && (!/^[A-Za-z0-9_.-]{1,128}$/.test(adminRoleClaim)
    || adminRoleClaim.split(".").some((part) => ["__proto__", "prototype", "constructor"].includes(part)))) {
    throw new Error("OIDC_ADMIN_ROLE_CLAIM is invalid");
  }
  if (Boolean(adminRoleClaim) !== (adminRoleValues.length > 0)) {
    if (adminRoleClaim || adminRoleValues.length) throw new Error("OIDC admin role claim and values must be configured together");
  }
  if (enabled) {
    if (!publicUrl || !issuer || !clientId || !clientSecret) {
      throw new Error("Enabled OIDC requires PUBLIC_URL, OIDC_ISSUER, OIDC_CLIENT_ID, and OIDC_CLIENT_SECRET");
    }
    const publicParsed = new URL(publicUrl);
    let issuerParsed;
    try { issuerParsed = new URL(issuer); } catch { throw new Error("OIDC_ISSUER is invalid"); }
    if (issuerParsed.username || issuerParsed.password || issuerParsed.search || issuerParsed.hash
      || !["https:", "http:"].includes(issuerParsed.protocol) || /[\u0000-\u0020\u007f]/.test(issuer)) {
      throw new Error("OIDC_ISSUER is invalid");
    }
    if (publicParsed.protocol !== "https:" || issuerParsed.protocol !== "https:") {
      throw new Error("Enabled OIDC requires HTTPS PUBLIC_URL and OIDC_ISSUER");
    }
    if (clientId.length > 1024 || clientSecret.length > 4096
      || /[\u0000-\u001f\u007f]/.test(clientId) || /[\u0000-\u001f\u007f]/.test(clientSecret)) {
      throw new Error("OIDC client credentials are invalid");
    }
    if (mode === "admin-only" && !adminSubjects.length && !adminRoleClaim) {
      throw new Error("admin-only OIDC requires an administrator subject or signed role mapping");
    }
  }
  return {
    publicUrl,
    mode,
    passwordEnabled: Boolean(env.ADMIN_PASSWORD),
    oidc: { enabled, issuer, clientId, clientSecret, scope: effectiveScope, providerName, adminSubjects, adminRoleClaim, adminRoleValues },
    sessionTtlMs,
    transactionTtlMs,
    // Insecure OIDC can only be opted into by trusted test fixtures, not environment variables.
    allowInsecureLocalTest: false,
  };
}

/**
 * Runtime configuration from the environment. Defaults keep the server private
 * to this machine; Docker sets HOST=0.0.0.0 and publishes the port on 127.0.0.1.
 */
export function loadConfig(env = process.env, argv = process.argv.slice(2)) {
  const portArg = argv.find((item) => item.startsWith("--port="))?.slice(7)
    ?? (argv.includes("--port") ? argv[argv.indexOf("--port") + 1] : undefined);
  const dataDir = path.resolve(env.DATA_DIR || path.join(ROOT, "data"));
  return {
    root: ROOT,
    host: env.HOST || "127.0.0.1",
    port: intFrom(portArg ?? env.PORT, 8765, 1, 65535),
    dataDir,
    webDir: path.resolve(env.WEB_DIR || path.join(ROOT, "web", "dist")),
    // Optional login gate for the panel. Strongly recommended when HOST is not loopback.
    adminPassword: env.ADMIN_PASSWORD || "",
    // Optional base64 32-byte key; otherwise data/secret.key is generated on first start.
    secretKey: env.APP_SECRET || "",
    timezone: env.TZ_DEFAULT || "Asia/Shanghai",
    // Renew a session when it expires within this many minutes.
    renewAheadMinutes: intFrom(env.RENEW_AHEAD_MINUTES, 30, 1, 1440),
    // Background renewal sweep interval.
    renewIntervalMinutes: intFrom(env.RENEW_INTERVAL_MINUTES, 10, 1, 720),
    requestTimeoutMs: intFrom(env.REQUEST_TIMEOUT_MS, 20000, 2000, 120000),
    auth: authConfig(env),
  };
}
