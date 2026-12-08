import crypto from "node:crypto";
import { constantTimeEqual } from "./crypto.js";
import {
  OidcError,
  buildAuthorizationUrl,
  createTransaction,
  discoverProvider,
  exchangeAuthorizationCode,
  fetchUserInfo,
  identityFromClaims,
  verifyIdTokenForConfig,
} from "./oidc.js";

const SESSION_COOKIE = "gc_session";
const TRANSACTION_COOKIE = "gc_oidc_tx";
const SAFE_CALLBACK_ERRORS = new Set([
  "sso_disabled", "transaction_expired", "state_mismatch", "provider_error", "discovery_failed",
  "token_exchange_failed", "signature_invalid", "userinfo_mismatch", "not_allowed",
]);

class PanelAuthError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function cookieValue(req, name) {
  const header = typeof req?.headers?.cookie === "string" ? req.headers.cookie : "";
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index > 0 && part.slice(0, index).trim() === name) {
      const value = part.slice(index + 1).trim();
      return /^[A-Za-z0-9_-]{32,128}$/.test(value) ? value : "";
    }
  }
  return "";
}

function safeText(value, max) {
  return typeof value === "string" && value.length <= max && !/[\u0000-\u001f\u007f]/.test(value) ? value : "";
}

function principalView(principal) {
  if (!principal) return null;
  return Object.freeze({
    issuer: principal.issuer,
    sub: principal.sub,
    name: principal.name,
    email: principal.email,
    picture: principal.picture,
  });
}

function readClaim(claims, path) {
  if (!path) return undefined;
  let current = claims;
  for (const part of path.split(".")) {
    if (!current || typeof current !== "object" || Array.isArray(current)) return undefined;
    current = current[part];
  }
  return current;
}

function roleMatches(claims, claimName, allowed) {
  if (!claimName || !allowed.length) return false;
  const value = readClaim(claims, claimName);
  const values = Array.isArray(value) ? value : [value];
  return values.some((item) => typeof item === "string" && allowed.includes(item));
}

function responseCookies(res, values) {
  const previous = res.getHeader?.("Set-Cookie");
  const cookies = Array.isArray(previous) ? [...previous] : previous ? [previous] : [];
  res.setHeader("Set-Cookie", [...cookies, ...values]);
}

function allowLocal(auth) {
  if (auth.allowInsecureLocalTest !== true) return false;
  try {
    const host = new URL(auth.publicUrl).hostname.toLowerCase().replace(/^\[|\]$/g, "");
    return host === "localhost" || host === "127.0.0.1" || host === "::1" || /^127(?:\.\d{1,3}){3}$/.test(host);
  } catch {
    return false;
  }
}

function sessionCookie(id, ttlMs, secure) {
  return `${SESSION_COOKIE}=${id}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${Math.floor(ttlMs / 1000)}${secure ? "; Secure" : ""}`;
}

function clearCookie(name, secure) {
  return `${name}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secure ? "; Secure" : ""}`;
}

function sessionContext(session) {
  const principal = principalView(session.principal);
  return Object.freeze({
    sessionId: session.id,
    authKind: session.authKind,
    principal,
    workspaceId: session.workspaceId,
    selectedWorkspaceId: session.selectedWorkspaceId,
    isSsoAdmin: session.isSsoAdmin,
    canManageLegacy: session.authKind === "password" || session.isSsoAdmin,
    canSelectWorkspace: session.isSsoAdmin,
  });
}

export function createPanelAuth({ config, dataDir, box, log = console, fetchImpl = globalThis.fetch, now = Date.now, workspaces }) {
  const authConfig = config?.auth || {};
  const oidc = authConfig.oidc || {};
  const sessionTtlMs = authConfig.sessionTtlMs ?? 12 * 60 * 60 * 1000;
  const transactionTtlMs = authConfig.transactionTtlMs ?? 10 * 60 * 1000;
  const sessions = new Map();
  const transactions = new Map();
  const secureCookies = typeof authConfig.publicUrl === "string" && authConfig.publicUrl.startsWith("https://");
  const authRequired = Boolean(config?.adminPassword) || Boolean(oidc.enabled);
  let discovery = null;
  let legacyWorkspace = { id: "legacy", kind: "legacy", displayName: "Legacy" };
  let closed = false;

  function requireRegistry() {
    if (!workspaces || typeof workspaces.ensure !== "function" || typeof workspaces.get !== "function"
      || typeof workspaces.list !== "function") throw new Error("Workspace registry is required");
  }

  function issueSession(req, { authKind, principal = null, workspaceId = "legacy", selectedWorkspaceId = workspaceId,
    selectedWorkspace = legacyWorkspace, isSsoAdmin = false }) {
    if (closed) throw new PanelAuthError(401, "AUTH_REQUIRED", "Authentication required");
    const previousId = cookieValue(req, SESSION_COOKIE);
    if (previousId) sessions.delete(previousId);
    const current = now();
    for (const [id, session] of sessions) {
      if (session.expiresAt <= current) sessions.delete(id);
    }
    while (sessions.size >= 10000) sessions.delete(sessions.keys().next().value);
    const id = crypto.randomBytes(32).toString("base64url");
    sessions.set(id, {
      id,
      authKind,
      principal: principalView(principal),
      workspaceId,
      selectedWorkspaceId,
      selectedWorkspace: selectedWorkspace ? { id: selectedWorkspace.id, kind: selectedWorkspace.kind,
        displayName: safeText(selectedWorkspace.displayName, 256) } : null,
      isSsoAdmin,
      expiresAt: current + sessionTtlMs,
    });
    return id;
  }

  function rotateFromRequest(req, details) {
    return issueSession(req, details);
  }

  function resolveSession(req) {
    if (closed) return null;
    const id = cookieValue(req, SESSION_COOKIE);
    if (!id) return null;
    const value = sessions.get(id);
    if (!value) return null;
    if (value.expiresAt <= now()) {
      sessions.delete(id);
      return null;
    }
    return sessionContext(value);
  }

  function requireSession(req) {
    const session = resolveSession(req);
    if (session) return session;
    if (!authRequired) {
      return Object.freeze({
        sessionId: null,
        authKind: "password",
        principal: null,
        workspaceId: "legacy",
        selectedWorkspaceId: "legacy",
        isSsoAdmin: false,
        canManageLegacy: true,
        canSelectWorkspace: false,
      });
    }
    throw new PanelAuthError(401, "AUTH_REQUIRED", "Authentication required");
  }

  function redirectUri() {
    if (typeof authConfig.publicUrl !== "string" || !authConfig.publicUrl) throw new OidcError("discovery_failed");
    return `${authConfig.publicUrl}/api/auth/oidc/callback`;
  }

  function cookieSecureFlag() {
    return secureCookies;
  }

  async function init() {
    if (closed) throw new Error("Auth instance is closed");
    if (!Number.isSafeInteger(sessionTtlMs) || sessionTtlMs < 300000 || sessionTtlMs > 2592000000
      || !Number.isSafeInteger(transactionTtlMs) || transactionTtlMs < 60000 || transactionTtlMs > 1800000) {
      throw new Error("Auth lifetimes are out of bounds");
    }
    if (!authRequired && !oidc.enabled) return;
    if (oidc.enabled) {
      requireRegistry();
      const legacy = await workspaces.get("legacy");
      if (!legacy || legacy.id !== "legacy" || legacy.kind !== "legacy") throw new Error("Legacy workspace is unavailable");
      legacyWorkspace = { id: legacy.id, kind: legacy.kind, displayName: safeText(legacy.displayName, 256) };
      if (!authConfig.publicUrl || !oidc.issuer || !oidc.clientId || !oidc.clientSecret) {
        throw new Error("Enabled OIDC provider configuration is incomplete");
      }
      const insecure = allowLocal(authConfig);
      if ((!authConfig.publicUrl.startsWith("https://") || !oidc.issuer.startsWith("https://")) && !insecure) {
        throw new Error("Enabled OIDC requires HTTPS endpoints");
      }
      if (authConfig.mode !== "admin-only" && authConfig.mode !== "multiuser") {
        throw new Error("Invalid OIDC mode");
      }
      if (authConfig.mode === "admin-only" && !oidc.adminSubjects?.length
        && !(oidc.adminRoleClaim && oidc.adminRoleValues?.length)) {
        throw new Error("admin-only OIDC requires an administrator policy");
      }
      try {
        discovery = await discoverProvider({
          issuer: oidc.issuer,
          allowInsecureLocalTest: insecure,
        }, { fetchImpl, allowLocal: insecure, now });
      } catch {
        throw new Error("OIDC provider discovery failed");
      }
    }
  }

  function publicConfig() {
    return Object.freeze({
      passwordEnabled: Boolean(config.adminPassword),
      mode: authConfig.mode || "admin-only",
      sso: Object.freeze({
        enabled: Boolean(oidc.enabled),
        providerName: oidc.enabled ? safeText(oidc.providerName, 80) || "SSO" : "",
        loginUrl: oidc.enabled ? "/api/auth/oidc/login" : "",
      }),
    });
  }

  function meta(req) {
    const context = resolveSession(req);
    const authMeta = {
      authRequired,
      authed: !authRequired || Boolean(context),
    };
    if (!oidc.enabled) return Object.freeze(authMeta);
    const selected = context?.sessionId ? sessions.get(context.sessionId)?.selectedWorkspace : null;
    return Object.freeze({
      ...authMeta,
      loginMethods: Object.freeze({ password: Boolean(config.adminPassword), oidc: true }),
      currentUser: context?.authKind === "oidc" && context.principal ? Object.freeze({
        name: context.principal.name,
        email: context.principal.email,
        picture: context.principal.picture,
        provider: safeText(oidc.providerName, 80) || "SSO",
      }) : null,
      isAdmin: context?.authKind === "oidc" && context.isSsoAdmin === true,
      workspace: selected ? Object.freeze({ id: selected.id, kind: selected.kind }) : null,
      canSelectWorkspace: context?.canSelectWorkspace === true,
    });
  }

  async function loginPassword(req, res, password) {
    if (!config.adminPassword) {
      if (oidc.enabled) throw new PanelAuthError(401, "PASSWORD_DISABLED", "Password login is disabled");
      return { ok: true };
    }
    if (typeof password !== "string" || password.length > 8192
      || !constantTimeEqual(password, config.adminPassword)) {
      await new Promise((resolve) => setTimeout(resolve, 600));
      throw new PanelAuthError(401, "BAD_PASSWORD", "Management password is incorrect");
    }
    const id = rotateFromRequest(req, { authKind: "password", workspaceId: "legacy", selectedWorkspaceId: "legacy" });
    res.setHeader("Set-Cookie", sessionCookie(id, sessionTtlMs, cookieSecureFlag()));
    return { ok: true };
  }

  function cleanTransactions() {
    const current = now();
    for (const [id, transaction] of transactions) {
      if (transaction.expiresAt <= current) transactions.delete(id);
    }
    while (transactions.size >= 256) transactions.delete(transactions.keys().next().value);
  }

  async function beginOidc(req, res) {
    if (!oidc.enabled || !discovery) throw new PanelAuthError(404, "SSO_DISABLED", "SSO is disabled");
    cleanTransactions();
    const values = createTransaction();
    const transaction = {
      ...values,
      redirectUri: redirectUri(),
      expiresAt: now() + transactionTtlMs,
    };
    transactions.set(transaction.id, transaction);
    const location = buildAuthorizationUrl({
      clientId: oidc.clientId,
      scope: oidc.scope,
      allowInsecureLocalTest: allowLocal(authConfig),
    }, {
      discovery,
      redirectUri: transaction.redirectUri,
      state: transaction.state,
      nonce: transaction.nonce,
      codeChallenge: transaction.challenge,
      allowLocal: allowLocal(authConfig),
    });
    res.writeHead(302, {
      Location: location,
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "Set-Cookie": `${TRANSACTION_COOKIE}=${transaction.id}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${Math.ceil(transactionTtlMs / 1000)}${cookieSecureFlag() ? "; Secure" : ""}`,
    });
    res.end();
  }

  function callbackUrl(reason = "") {
    const base = authConfig.publicUrl || "";
    if (!reason) return `${base}/#overview`;
    const code = SAFE_CALLBACK_ERRORS.has(reason) ? reason : "provider_error";
    return `${base}/?auth_error=${encodeURIComponent(code)}`;
  }

  function callbackError(error) {
    if (error instanceof PanelAuthError) {
      if (error.code === "NOT_ALLOWED") return "not_allowed";
      if (error.code === "SSO_DISABLED") return "sso_disabled";
    }
    if (error instanceof OidcError) {
      if (error.reason === "transaction_expired") return error.reason;
      if (error.reason === "state_mismatch") return error.reason;
      if (error.reason === "discovery_failed") return error.reason;
      if (error.reason === "token_exchange_failed") return error.reason;
      if (error.reason === "signature_invalid" || error.reason === "unknown_key") return "signature_invalid";
      if (error.reason === "userinfo_mismatch") return error.reason;
    }
    return "provider_error";
  }

  function callbackResponse(res, location, extraCookies = []) {
    responseCookies(res, [clearCookie(TRANSACTION_COOKIE, cookieSecureFlag()), ...extraCookies]);
    res.writeHead(302, {
      Location: location,
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
      "Set-Cookie": res.getHeader("Set-Cookie"),
    });
    res.end();
  }

  function callbackParams(req) {
    let url;
    try { url = new URL(req.url || "/", "http://local"); } catch { throw new OidcError("provider_error"); }
    for (const key of ["state", "code", "error"]) {
      if (url.searchParams.getAll(key).length > 1) throw new OidcError("provider_error");
    }
    return url.searchParams;
  }

  async function completeOidc(req, res) {
    const txId = cookieValue(req, TRANSACTION_COOKIE);
    const tx = transactions.get(txId);
    if (txId) transactions.delete(txId);
    let cookies = [];
    try {
      if (!oidc.enabled || !discovery) throw new OidcError("sso_disabled");
      if (!tx || tx.expiresAt <= now()) throw new OidcError("transaction_expired");
      const params = callbackParams(req);
      const providerError = params.get("error");
      if (providerError) throw new OidcError("provider_error");
      const state = params.get("state");
      const code = params.get("code");
      if (!state || !constantTimeEqual(state, tx.state)) throw new OidcError("state_mismatch");
      if (!code || code.length > 4096 || /[\u0000-\u0020\u007f]/.test(code)) throw new OidcError("provider_error");
      const tokens = await exchangeAuthorizationCode({ ...oidc, allowInsecureLocalTest: allowLocal(authConfig) }, {
        discovery,
        code,
        redirectUri: tx.redirectUri,
        codeVerifier: tx.verifier,
      }, { fetchImpl, allowLocal: allowLocal(authConfig) });
      const claims = await verifyIdTokenForConfig({
        issuer: oidc.issuer,
        clientId: oidc.clientId,
        allowInsecureLocalTest: allowLocal(authConfig),
      }, tokens.idToken, { discovery, fetchImpl, now, allowLocal: allowLocal(authConfig), nonce: tx.nonce });
      const userInfo = discovery.userinfoEndpoint
        ? await fetchUserInfo(discovery, tokens.accessToken, { fetchImpl, allowLocal: allowLocal(authConfig) })
        : null;
      const principal = identityFromClaims(claims, userInfo, { issuer: discovery.issuer });
      const subjectAdmin = oidc.adminSubjects?.includes(principal.sub) === true;
      const roleAdmin = roleMatches(claims, oidc.adminRoleClaim, oidc.adminRoleValues || []);
      const isSsoAdmin = subjectAdmin || roleAdmin;
      if (authConfig.mode === "admin-only" && !isSsoAdmin) throw new PanelAuthError(403, "NOT_ALLOWED", "This account is not authorized");
      const ownWorkspace = await workspaces.ensure(principal);
      if (!ownWorkspace || typeof ownWorkspace.id !== "string" || ownWorkspace.kind !== "user") {
        throw new Error("Workspace provisioning failed");
      }
      const selectedWorkspaceId = isSsoAdmin ? "legacy" : ownWorkspace.id;
      const id = rotateFromRequest(req, {
        authKind: "oidc",
        principal,
        workspaceId: ownWorkspace.id,
        selectedWorkspaceId,
        selectedWorkspace: isSsoAdmin ? legacyWorkspace : ownWorkspace,
        isSsoAdmin,
      });
      cookies = [sessionCookie(id, sessionTtlMs, cookieSecureFlag())];
    } catch (error) {
      const reason = callbackError(error);
      try { log.warn?.(`[auth] OIDC callback rejected: ${reason}`); } catch { /* Logging must not affect auth response. */ }
      callbackResponse(res, callbackUrl(reason));
      return;
    }
    callbackResponse(res, callbackUrl(), cookies);
  }

  async function logout(req, res) {
    const id = cookieValue(req, SESSION_COOKIE);
    if (id) sessions.delete(id);
    res.setHeader("Set-Cookie", clearCookie(SESSION_COOKIE, cookieSecureFlag()));
    return { ok: true };
  }

  async function requireAdmin(req) {
    const context = requireSession(req);
    if (!context.isSsoAdmin || context.authKind !== "oidc") throw new PanelAuthError(403, "FORBIDDEN", "SSO administrator access required");
    return context;
  }

  async function listWorkspaces(req) {
    await requireAdmin(req);
    const result = await workspaces.list();
    return Array.isArray(result) ? result.map(({ id, kind, displayName }) => ({ id, kind, displayName })) : [];
  }

  async function selectWorkspace(req, id) {
    const context = await requireAdmin(req);
    if (typeof id !== "string" || id.length > 128) throw new PanelAuthError(400, "BAD_REQUEST", "Workspace ID is invalid");
    const workspace = await workspaces.get(id);
    if (!workspace || workspace.id !== id) throw new PanelAuthError(404, "NOT_FOUND", "Workspace not found");
    const current = sessions.get(context.sessionId);
    if (!current || current.expiresAt <= now() || current.authKind !== "oidc" || !current.isSsoAdmin) {
      throw new PanelAuthError(401, "AUTH_REQUIRED", "Authentication required");
    }
    current.selectedWorkspaceId = id;
    current.selectedWorkspace = { id: workspace.id, kind: workspace.kind, displayName: safeText(workspace.displayName, 256) };
    return { workspace: { id: workspace.id, kind: workspace.kind, displayName: workspace.displayName } };
  }

  async function close() {
    closed = true;
    sessions.clear();
    transactions.clear();
    discovery = null;
  }

  return Object.freeze({
    init,
    session: resolveSession,
    require: requireSession,
    meta,
    publicConfig,
    loginPassword,
    beginOidc,
    completeOidc,
    logout,
    workspaces: listWorkspaces,
    selectWorkspace,
    close,
  });
}
