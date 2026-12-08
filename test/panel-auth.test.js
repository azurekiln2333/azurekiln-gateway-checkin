import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { loadConfig } from "../server/config.js";
import { createPanelAuth } from "../server/panel-auth.js";
import { OidcError, exchangeAuthorizationCode, resetOidcCaches, verifyIdToken } from "../server/oidc.js";

const ISSUER = "http://127.0.0.1:43127";
const CLIENT_ID = "synthetic-client";
const CLIENT_SECRET = "synthetic-client-secret";
const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: "jwk" }), kid: "synthetic-kid", use: "sig", alg: "RS256" };

function signedToken(claims, signer = privateKey, kid = jwk.kid) {
  const header = Buffer.from(JSON.stringify({ alg: "RS256", kid, typ: "JWT" })).toString("base64url");
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
  const input = `${header}.${payload}`;
  return `${input}.${crypto.sign("RSA-SHA256", Buffer.from(input), signer).toString("base64url")}`;
}

function response(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function fakeResponse() {
  const headers = new Map();
  return {
    status: 200,
    headers,
    getHeader(name) { return headers.get(name); },
    setHeader(name, value) { headers.set(name, value); },
    writeHead(status, values = {}) {
      this.status = status;
      for (const [name, value] of Object.entries(values)) headers.set(name, value);
      return this;
    },
    end() { this.ended = true; },
  };
}

function setCookieHeader(responseValue) {
  const values = responseValue.headers.get("Set-Cookie");
  return Array.isArray(values) ? values : [values || ""];
}

function cookiePair(value, name) {
  const found = value.find((item) => item.startsWith(`${name}=`));
  assert.ok(found, `${name} cookie was set`);
  return found.split(";", 1)[0];
}

function panelConfig({ password = "", mode = "multiuser", sessionTtlMs = 43200000, transactionTtlMs = 600000, adminSubjects = [] } = {}) {
  return {
    adminPassword: password,
    dataDir: "unused-by-panel-auth-fixture",
    auth: {
      publicUrl: "http://127.0.0.1:43128",
      mode,
      passwordEnabled: Boolean(password),
      allowInsecureLocalTest: true,
      sessionTtlMs,
      transactionTtlMs,
      oidc: {
        enabled: true,
        issuer: ISSUER,
        clientId: CLIENT_ID,
        clientSecret: CLIENT_SECRET,
        scope: "openid profile email roles",
        providerName: "Test SSO",
        adminSubjects,
        adminRoleClaim: "roles",
        adminRoleValues: ["panel-admin"],
      },
    },
  };
}

function registry() {
  const entries = new Map([["legacy", { id: "legacy", kind: "legacy", displayName: "Legacy" }]]);
  return {
    entries,
    async ensure(principal) {
      const key = `${principal.issuer}\n${principal.sub}`;
      if (!entries.has(key)) {
        const id = `user-${crypto.createHash("sha256").update(key).digest("hex").slice(0, 16)}`;
        entries.set(key, { id, kind: "user", displayName: principal.name || principal.sub });
      }
      return entries.get(key);
    },
    async get(id) {
      return [...entries.values()].find((item) => item.id === id) || null;
    },
    async list() {
      return [...entries.values()].map(({ id, kind, displayName }) => ({ id, kind, displayName }));
    },
  };
}

async function fixture(options = {}) {
  resetOidcCaches();
  let latestNonce = "";
  let latestChallenge = "";
  const config = panelConfig(options);
  const workspaces = registry();
  const fakeFetch = async (input, init = {}) => {
    const url = new URL(input);
    if (url.pathname === "/.well-known/openid-configuration") {
      return response(200, {
        issuer: ISSUER,
        authorization_endpoint: `${ISSUER}/authorize?provider_noise=ignored`,
        token_endpoint: `${ISSUER}/token`,
        jwks_uri: `${ISSUER}/jwks`,
        userinfo_endpoint: `${ISSUER}/userinfo`,
        id_token_signing_alg_values_supported: ["RS256"],
      });
    }
    if (url.pathname === "/token") {
      assert.equal(init.method, "POST");
      assert.equal(init.redirect, "error");
      assert.equal(init.headers.Authorization, `Basic ${Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString("base64")}`);
      const form = new URLSearchParams(init.body);
      assert.equal(form.get("grant_type"), "authorization_code");
      assert.equal(crypto.createHash("sha256").update(form.get("code_verifier")).digest("base64url"), latestChallenge);
      assert.equal(form.get("redirect_uri"), "http://127.0.0.1:43128/api/auth/oidc/callback");
      const nowSeconds = Math.floor(Date.now() / 1000);
      const claims = {
        iss: ISSUER,
        sub: options.sub || "synthetic-user",
        aud: options.audience || CLIENT_ID,
        ...(options.azp === undefined ? {} : { azp: options.azp }),
        iat: options.iat ?? nowSeconds,
        exp: options.exp ?? nowSeconds + 300,
        nonce: latestNonce,
        name: "Synthetic Person",
        email: options.email || "panel-admin@example.invalid",
        ...(options.roles === undefined ? {} : { roles: options.roles }),
        ...(options.claimOverrides || {}),
      };
      return response(200, {
        access_token: "synthetic-access-token",
        id_token: options.idToken ?? signedToken(claims, options.signer || privateKey, options.kid || jwk.kid),
      });
    }
    if (url.pathname === "/jwks") return response(200, { keys: [jwk] });
    if (url.pathname === "/userinfo") return response(200, {
      sub: options.userInfoSub || options.sub || "synthetic-user",
      name: "Synthetic Profile",
      email: options.email || "panel-admin@example.invalid",
      picture: "https://images.example.invalid/avatar.png",
      ...(options.userInfoOverrides || {}),
    });
    throw new Error(`Unexpected synthetic OIDC request ${init.method || "GET"} ${url.pathname}`);
  };
  const auth = createPanelAuth({ config, dataDir: config.dataDir, box: null, log: { warn() {} }, fetchImpl: fakeFetch,
    now: options.now || Date.now, workspaces });
  await auth.init();

  async function begin() {
    const res = fakeResponse();
    await auth.beginOidc({ headers: {} }, res);
    assert.equal(res.status, 302);
    const location = new URL(res.headers.get("Location"));
    assert.equal(location.searchParams.get("provider_noise"), null, "provider-supplied query is discarded");
    assert.equal(location.searchParams.get("response_type"), "code");
    assert.equal(location.searchParams.get("code_challenge_method"), "S256");
    latestNonce = location.searchParams.get("nonce");
    latestChallenge = location.searchParams.get("code_challenge");
    const txCookie = cookiePair(setCookieHeader(res), "gc_oidc_tx");
    return { txCookie, state: location.searchParams.get("state") };
  }

  async function callback({ txCookie, state, code = "synthetic-code" }) {
    const res = fakeResponse();
    const query = new URLSearchParams({ code, state });
    await auth.completeOidc({
      headers: { cookie: txCookie },
      url: `/api/auth/oidc/callback?${query}`,
    }, res);
    return res;
  }

  return { auth, config, workspaces, begin, callback, close: () => auth.close() };
}

const baseConfigEnv = {
  OIDC_ENABLED: "false",
  ADMIN_PASSWORD: "legacy-password",
};

test("client_secret_basic form-encodes reserved client ID and secret characters before joining", async () => {
  const clientId = "client+%:id";
  const clientSecret = "secret+%:value";
  let authorization = "";
  await exchangeAuthorizationCode({
    clientId,
    clientSecret,
    allowInsecureLocalTest: false,
  }, {
    discovery: { tokenEndpoint: "https://identity.example.invalid/token" },
    code: "synthetic-code",
    codeVerifier: "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLM",
    redirectUri: "https://panel.example.invalid/api/auth/oidc/callback",
  }, {
    fetchImpl: async (_input, init) => {
      authorization = init.headers.Authorization;
      return response(200, { id_token: "synthetic-signed-token" });
    },
  });
  const encoded = Buffer.from(authorization.slice("Basic ".length), "base64").toString("utf8");
  const separator = encoded.indexOf(":");
  assert.ok(separator > 0);
  const decodedClient = new URLSearchParams(`client_id=${encoded.slice(0, separator)}`).get("client_id");
  const decodedSecret = new URLSearchParams(`client_secret=${encoded.slice(separator + 1)}`).get("client_secret");
  assert.equal(decodedClient, clientId);
  assert.equal(decodedSecret, clientSecret);
  assert.equal(encoded.slice(0, separator), "client%2B%25%3Aid");
  assert.equal(encoded.slice(separator + 1), "secret%2B%25%3Avalue");
});

test("auth config keeps legacy defaults and parses TTLs and comma-separated admin policy", () => {
  const legacy = loadConfig(baseConfigEnv, []);
  assert.equal(legacy.port, 8765);
  assert.equal(legacy.adminPassword, "legacy-password");
  assert.equal(legacy.auth.oidc.enabled, false);
  assert.equal(legacy.auth.sessionTtlMs, 43200000);
  assert.equal(legacy.auth.transactionTtlMs, 600000);
  assert.equal(legacy.auth.oidc.providerName, "SSO");

  const sso = loadConfig({
    ...baseConfigEnv,
    OIDC_ENABLED: "true",
    PUBLIC_URL: "https://panel.example.invalid/",
    AUTH_MODE: "multiuser",
    OIDC_ISSUER: "https://identity.example.invalid/tenant/",
    OIDC_CLIENT_ID: "client-id",
    OIDC_CLIENT_SECRET: "never-return-this",
    OIDC_ADMIN_SUBJECTS: "operator-a, operator-b,operator-a",
    OIDC_ADMIN_ROLE_CLAIM: "access.roles",
    OIDC_ADMIN_ROLE_VALUES: "panel-admin, owner",
    OIDC_SCOPE: "openid profile",
  }, []);
  assert.deepEqual(sso.auth.oidc.adminSubjects, ["operator-a", "operator-b"]);
  assert.deepEqual(sso.auth.oidc.adminRoleValues, ["panel-admin", "owner"]);
  assert.equal(sso.auth.oidc.scope, "openid profile roles");
  assert.equal(sso.auth.publicUrl, "https://panel.example.invalid");
  assert.equal(sso.auth.oidc.issuer, "https://identity.example.invalid/tenant");
  assert.equal(JSON.stringify(sso.auth).includes("never-return-this"), true, "only internal config retains the client secret");
});

test("auth config fails closed on malformed enabled OIDC and unsafe lifetimes", () => {
  const valid = {
    ...baseConfigEnv,
    OIDC_ENABLED: "true",
    PUBLIC_URL: "https://panel.example.invalid",
    AUTH_MODE: "admin-only",
    OIDC_ISSUER: "https://identity.example.invalid",
    OIDC_CLIENT_ID: "client-id",
    OIDC_CLIENT_SECRET: "secret",
    OIDC_ADMIN_SUBJECTS: "root-subject",
  };
  assert.throws(() => loadConfig({ ...valid, OIDC_ENABLED: "sometimes" }, []), /OIDC_ENABLED/);
  assert.throws(() => loadConfig({ ...valid, PUBLIC_URL: "http://panel.example.invalid" }, []), /HTTPS/);
  assert.throws(() => loadConfig({ ...valid, OIDC_ADMIN_SUBJECTS: "" }, []), /administrator subject/);
  assert.throws(() => loadConfig({ ...valid, OIDC_ADMIN_ROLE_CLAIM: "roles" }, []), /configured together/);
  assert.throws(() => loadConfig({ ...valid, AUTH_SESSION_TTL_MS: "1" }, []), /AUTH_SESSION_TTL_MS/);
  assert.throws(() => loadConfig({ ...valid, AUTH_TRANSACTION_TTL_MS: "999999999" }, []), /AUTH_TRANSACTION_TTL_MS/);
});

test("explicit loopback fixture opt-in is required for HTTP issuer and callback", async () => {
  const f = await fixture();
  try {
    const begun = await f.begin();
    assert.match(begun.txCookie, /^gc_oidc_tx=/);
  } finally {
    await f.close();
  }
  const config = panelConfig();
  config.auth.allowInsecureLocalTest = false;
  const auth = createPanelAuth({ config, workspaces: registry(), fetchImpl: async () => { throw new Error("must not fetch"); } });
  await assert.rejects(auth.init(), /requires HTTPS/);
  await auth.close();
});

test("signed OIDC role elevates only the configured role and admin selects workspaces server-side", async () => {
  const f = await fixture({ sub: "operator-sub", roles: ["panel-admin"], email: "same@example.invalid" });
  try {
    const tx = await f.begin();
    const responseValue = await f.callback(tx);
    assert.equal(responseValue.status, 302);
    assert.equal(responseValue.headers.get("Location"), "http://127.0.0.1:43128/#overview");
    const cookies = setCookieHeader(responseValue);
    const sessionCookie = cookiePair(cookies, "gc_session");
    assert.ok(cookies.some((value) => value.startsWith("gc_oidc_tx=") && value.includes("Max-Age=0")));
    assert.equal(sessionCookie.includes("operator-sub"), false);

    const req = { headers: { cookie: sessionCookie } };
    const context = f.auth.require(req);
    assert.equal(context.authKind, "oidc");
    assert.equal(context.principal.sub, "operator-sub");
    assert.equal(context.isSsoAdmin, true);
    assert.equal(context.workspaceId.startsWith("user-"), true);
    assert.equal(context.selectedWorkspaceId, "legacy");
    assert.deepEqual(f.auth.meta(req).workspace, { id: "legacy", kind: "legacy" });
    const list = await f.auth.workspaces(req);
    assert.equal(list.length, 2);
    assert.equal("principal" in list[1], false);
    const selected = await f.auth.selectWorkspace(req, list[1].id);
    assert.equal(selected.workspace.id, list[1].id);
    assert.equal(f.auth.require(req).selectedWorkspaceId, list[1].id);
    assert.equal(f.auth.meta(req).workspace.id, list[1].id);
  } finally {
    await f.close();
  }
});

test("ordinary SSO users stay in their issuer+subject workspace despite matching admin email", async () => {
  const f = await fixture({ sub: "ordinary-sub", email: "panel-admin@example.invalid", roles: ["viewer"] });
  try {
    const tx = await f.begin();
    const responseValue = await f.callback(tx);
    const sessionCookie = cookiePair(setCookieHeader(responseValue), "gc_session");
    const req = { headers: { cookie: sessionCookie } };
    const context = f.auth.require(req);
    assert.equal(context.isSsoAdmin, false);
    assert.equal(context.canManageLegacy, false);
    assert.notEqual(context.selectedWorkspaceId, "legacy");
    assert.deepEqual(f.auth.meta(req).currentUser, {
      name: "Synthetic Profile",
      email: "panel-admin@example.invalid",
      picture: "https://images.example.invalid/avatar.png",
      provider: "Test SSO",
    });
    await assert.rejects(f.auth.workspaces(req), (error) => error.status === 403 && error.code === "FORBIDDEN");
    await assert.rejects(f.auth.selectWorkspace(req, "legacy"), (error) => error.status === 403);
  } finally {
    await f.close();
  }
});

test("password manager stays in legacy and require throws 401 for missing OIDC sessions", async () => {
  const f = await fixture({ password: "local-manager-password", mode: "multiuser" });
  try {
    assert.throws(() => f.auth.require({ headers: {} }), (error) => error.status === 401 && error.code === "AUTH_REQUIRED");
    const res = fakeResponse();
    await f.auth.loginPassword({ headers: {} }, res, "local-manager-password");
    const sessionCookie = cookiePair(setCookieHeader(res), "gc_session");
    const context = f.auth.require({ headers: { cookie: sessionCookie } });
    assert.equal(context.authKind, "password");
    assert.equal(context.workspaceId, "legacy");
    assert.equal(context.selectedWorkspaceId, "legacy");
    assert.equal(context.isSsoAdmin, false);
    assert.equal(context.canManageLegacy, true);
    await assert.rejects(f.auth.workspaces({ headers: { cookie: sessionCookie } }), (error) => error.status === 403);
  } finally {
    await f.close();
  }
});

test("admin-only rejects UserInfo role elevation and admits an explicitly configured subject", async () => {
  const denied = await fixture({ mode: "admin-only", roles: ["viewer"],
    userInfoOverrides: { roles: ["panel-admin"], isAdmin: true } });
  try {
    const result = await denied.callback(await denied.begin());
    assert.equal(result.headers.get("Location"), "http://127.0.0.1:43128/?auth_error=not_allowed");
    assert.equal(setCookieHeader(result).some((value) => value.startsWith("gc_session=")), false);
    assert.equal(denied.workspaces.entries.size, 1, "denied login does not provision a workspace");
  } finally {
    await denied.close();
  }
  const admitted = await fixture({ mode: "admin-only", sub: "configured-operator",
    adminSubjects: ["configured-operator"], roles: [] });
  try {
    const result = await admitted.callback(await admitted.begin());
    const cookie = cookiePair(setCookieHeader(result), "gc_session");
    const context = admitted.auth.require({ headers: { cookie } });
    assert.equal(context.isSsoAdmin, true);
    assert.equal(context.selectedWorkspaceId, "legacy");
  } finally {
    await admitted.close();
  }
});

test("expired browser transactions and server sessions fail closed", async () => {
  let current = Date.now();
  const f = await fixture({ now: () => current, transactionTtlMs: 60000, sessionTtlMs: 300000 });
  try {
    const expired = await f.begin();
    current += 60001;
    const rejected = await f.callback(expired);
    assert.equal(rejected.headers.get("Location"), "http://127.0.0.1:43128/?auth_error=transaction_expired");
    assert.equal(setCookieHeader(rejected).some((value) => value.startsWith("gc_session=")), false);
    const successful = await f.callback(await f.begin());
    const cookie = cookiePair(setCookieHeader(successful), "gc_session");
    const req = { headers: { cookie } };
    assert.equal(f.auth.require(req).authKind, "oidc");
    current += 300001;
    assert.equal(f.auth.session(req), null);
    assert.equal(f.auth.meta(req).authed, false);
    assert.throws(() => f.auth.require(req), (error) => error.status === 401 && error.code === "AUTH_REQUIRED");
  } finally {
    await f.close();
  }
});

test("OIDC callback consumes state once and exposes only a bounded error code", async () => {
  const f = await fixture({ roles: [] });
  try {
    const tx = await f.begin();
    const bad = await f.callback({ ...tx, state: "wrong-state" });
    assert.equal(bad.status, 302);
    assert.equal(bad.headers.get("Location"), "http://127.0.0.1:43128/?auth_error=state_mismatch");
    assert.ok(setCookieHeader(bad).some((value) => value.startsWith("gc_oidc_tx=") && value.includes("Max-Age=0")));

    const replay = await f.callback(tx);
    assert.equal(replay.headers.get("Location"), "http://127.0.0.1:43128/?auth_error=transaction_expired");
    assert.equal(setCookieHeader(replay).some((value) => value.startsWith("gc_session=")), false);
  } finally {
    await f.close();
  }
});

test("OIDC callback rejects invalid signed claims and mismatched UserInfo without leaking provider data", async (t) => {
  const wrongKey = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;
  const cases = [
    { name: "malformed token", options: { idToken: "malformed-token" }, safe: "provider_error" },
    { name: "signature", options: { signer: wrongKey }, safe: "signature_invalid" },
    { name: "issuer", options: { claimOverrides: { iss: "https://attacker.example.invalid" } }, safe: "provider_error" },
    { name: "audience", options: { audience: "another-client" }, safe: "provider_error" },
    { name: "expired", options: { exp: Math.floor(Date.now() / 1000) - 600 }, safe: "provider_error" },
    { name: "nonce", options: { claimOverrides: { nonce: "unbound-nonce" } }, safe: "provider_error" },
    { name: "UserInfo subject", options: { userInfoSub: "different-subject" }, safe: "userinfo_mismatch" },
  ];
  for (const item of cases) {
    await t.test(item.name, async () => {
      const f = await fixture({ ...item.options, sub: "synthetic-user", roles: [] });
      try {
        const tx = await f.begin();
        const responseValue = await f.callback(tx);
        assert.equal(responseValue.status, 302);
        assert.equal(responseValue.headers.get("Location"), `http://127.0.0.1:43128/?auth_error=${item.safe}`);
        assert.equal(setCookieHeader(responseValue).some((value) => value.startsWith("gc_session=")), false);
      } finally {
        await f.close();
      }
    });
  }
});

test("ID-token validation enforces azp and nonce claims", () => {
  const nowSeconds = Math.floor(Date.now() / 1000);
  const base = {
    iss: ISSUER,
    sub: "subject",
    aud: [CLIENT_ID, "other-client"],
    azp: CLIENT_ID,
    iat: nowSeconds,
    exp: nowSeconds + 60,
    nonce: "bound-nonce",
  };
  const token = signedToken(base);
  const accepted = verifyIdToken(token, { config: { issuer: ISSUER, clientId: CLIENT_ID }, issuer: ISSUER,
    jwks: [jwk], nonce: "bound-nonce" });
  assert.equal(accepted.sub, "subject");
  assert.throws(() => verifyIdToken(token, { config: { issuer: ISSUER, clientId: CLIENT_ID }, issuer: ISSUER,
    jwks: [jwk], nonce: "other-nonce" }), (error) => error instanceof OidcError && error.reason === "nonce_mismatch");
  const invalidAzp = signedToken({ ...base, azp: "another-client" });
  assert.throws(() => verifyIdToken(invalidAzp, { config: { issuer: ISSUER, clientId: CLIENT_ID }, issuer: ISSUER,
    jwks: [jwk], nonce: "bound-nonce" }), (error) => error instanceof OidcError && error.reason === "audience_mismatch");
});
