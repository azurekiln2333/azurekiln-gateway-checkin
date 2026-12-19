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

function parseAuthUrl(value, name) {
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(`${name} is invalid`);
  }
  if (!["https:", "http:"].includes(parsed.protocol) || parsed.username || parsed.password
    || parsed.search || parsed.hash || /[\u0000-\u0020\u007f]/.test(value)) {
    throw new Error(`${name} is invalid`);
  }
  return parsed;
}

function normalizePublicUrl(value) {
  if (!value) return "";
  if (typeof value !== "string" || value.length > 2048) throw new Error("PUBLIC_URL is invalid");
  const parsed = parseAuthUrl(value, "PUBLIC_URL");
  const pathname = parsed.pathname.replace(/\/+$/, "");
  return `${parsed.origin}${pathname}`;
}

export function authConfig(env, { validateInactive = false, ignoreOidcEnvironment = false } = {}) {
  const oidcEnv = ignoreOidcEnvironment ? {} : env;
  const enabled = authBoolean(oidcEnv.OIDC_ENABLED, false, "OIDC_ENABLED");
  const mode = oidcEnv.AUTH_MODE || "admin-only";
  if (!["admin-only", "multiuser"].includes(mode)) throw new Error("AUTH_MODE must be admin-only or multiuser");
  const publicUrl = normalizePublicUrl(oidcEnv.PUBLIC_URL || "");
  const issuer = typeof oidcEnv.OIDC_ISSUER === "string" ? oidcEnv.OIDC_ISSUER.trim().replace(/\/+$/, "") : "";
  const clientId = typeof oidcEnv.OIDC_CLIENT_ID === "string" ? oidcEnv.OIDC_CLIENT_ID.trim() : "";
  const clientSecret = typeof oidcEnv.OIDC_CLIENT_SECRET === "string" ? oidcEnv.OIDC_CLIENT_SECRET : "";
  const scope = typeof oidcEnv.OIDC_SCOPE === "string" && oidcEnv.OIDC_SCOPE.trim()
    ? oidcEnv.OIDC_SCOPE.trim() : "openid profile email roles";
  const providerName = typeof oidcEnv.OIDC_PROVIDER_NAME === "string" && oidcEnv.OIDC_PROVIDER_NAME.trim()
    ? oidcEnv.OIDC_PROVIDER_NAME.trim() : "SSO";
  const adminSubjects = authList(oidcEnv.OIDC_ADMIN_SUBJECTS, "OIDC_ADMIN_SUBJECTS");
  const adminRoleClaim = typeof oidcEnv.OIDC_ADMIN_ROLE_CLAIM === "string" ? oidcEnv.OIDC_ADMIN_ROLE_CLAIM.trim() : "";
  const adminRoleValues = authList(oidcEnv.OIDC_ADMIN_ROLE_VALUES, "OIDC_ADMIN_ROLE_VALUES");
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
    throw new Error("OIDC admin role claim and values must be configured together");
  }
  // Saved drafts validate supplied endpoints even while SSO is off. Keep legacy env defaults.
  const issuerParsed = (enabled || validateInactive) && issuer ? parseAuthUrl(issuer, "OIDC_ISSUER") : null;
  if (enabled) {
    if (!publicUrl || !issuerParsed || !clientId || !clientSecret) {
      throw new Error("Enabled OIDC requires PUBLIC_URL, OIDC_ISSUER, OIDC_CLIENT_ID, and OIDC_CLIENT_SECRET");
    }
    if (!publicUrl.startsWith("https://") || issuerParsed.protocol !== "https:") {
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
 * Optional cluster bootstrap from the environment. Invalid values are dropped
 * silently so a typo can never start a node with a weak or malformed setting.
 */
export function clusterConfig(env = {}) {
  const nodeId = stringValue(env.CLUSTER_NODE_ID, 80);
  const selfUrl = stringValue(env.CLUSTER_SELF_URL, 2048);
  const secret = stringValue(env.CLUSTER_SECRET, 1024);
  const heartbeat = env.CLUSTER_HEARTBEAT_MS === undefined || env.CLUSTER_HEARTBEAT_MS === ""
    ? undefined : Number(env.CLUSTER_HEARTBEAT_MS);
  return {
    clusterNodeId: /^[A-Za-z0-9_.-]{3,80}$/.test(nodeId) ? nodeId : "",
    clusterNodeName: stringValue(env.CLUSTER_NODE_NAME, 80),
    clusterSelfUrl: /^https?:\/\//i.test(selfUrl) ? selfUrl : "",
    clusterSecret: secret.length >= 16 ? secret : "",
    clusterHeartbeatMs: Number.isInteger(heartbeat) && heartbeat >= 5000 && heartbeat <= 300000 ? heartbeat : undefined,
  };
}

function stringValue(value, max) {
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > max || /[\u0000-\u001f\u007f]/.test(trimmed)) return "";
  return trimmed;
}

/**
 * Runtime configuration from the environment. Defaults keep the server private
 * to this machine; Docker sets HOST=0.0.0.0 and publishes the port on 127.0.0.1.
 */
export function loadConfig(env = process.env, argv = process.argv.slice(2), { ignoreOidcEnvironment = false } = {}) {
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
    auth: authConfig(env, { ignoreOidcEnvironment }),
    ...clusterConfig(env),
  };
}
