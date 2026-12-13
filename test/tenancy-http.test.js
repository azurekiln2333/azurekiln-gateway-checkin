import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createPanel } from "../server/panel.js";
import { resetOidcCaches } from "../server/oidc.js";

const ISSUER = "https://identity.example.invalid";
const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: "jwk" }), kid: "tenant-test-key", use: "sig", alg: "RS256" };
const json = (status, data) => new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
function sign(claims) {
  const input = [ { alg: "RS256", kid: jwk.kid }, claims ].map((value) => Buffer.from(JSON.stringify(value)).toString("base64url")).join(".");
  return `${input}.${crypto.sign("RSA-SHA256", Buffer.from(input), privateKey).toString("base64url")}`;
}

async function fixture(t, { passwordOnly = false } = {}) {
  resetOidcCaches();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "gc-tenant-http-"));
  const codes = new Map();
  const model = { gate: null, upstream: [] };
  const config = { dataDir, webDir: path.join(dataDir, "web"), host: "127.0.0.1",
    adminPassword: "synthetic-panel-password", secretKey: "", timezone: "UTC",
    renewAheadMinutes: 30, renewIntervalMinutes: 10, requestTimeoutMs: 5000,
    auth: { publicUrl: "https://panel.example.invalid", mode: "multiuser", passwordEnabled: true,
      sessionTtlMs: 43200000, transactionTtlMs: 600000,
      oidc: { enabled: true, issuer: ISSUER, clientId: "tenant-client", clientSecret: "tenant-secret",
        providerName: "Synthetic SSO", scope: "openid profile", adminSubjects: ["admin"], adminRoleValues: [] } } };
  if (passwordOnly) {
    config.auth.publicUrl = "";
    config.auth.oidc = { enabled: false, adminSubjects: [], adminRoleValues: [], providerName: "SSO" };
  }
  const fetchImpl = async (input, init = {}) => {
    const url = new URL(input);
    if (url.origin === ISSUER) {
      if (url.pathname === "/.well-known/openid-configuration") return json(200, { issuer: ISSUER,
        authorization_endpoint: `${ISSUER}/authorize`, token_endpoint: `${ISSUER}/token`,
        jwks_uri: `${ISSUER}/jwks`, id_token_signing_alg_values_supported: ["RS256"] });
      if (url.pathname === "/jwks") return json(200, { keys: [jwk] });
      if (url.pathname === "/token") {
        const form = new URLSearchParams(init.body);
        const transaction = codes.get(form.get("code"));
        assert.ok(transaction);
        assert.equal(crypto.createHash("sha256").update(form.get("code_verifier")).digest("base64url"), transaction.challenge);
        const now = Math.floor(Date.now() / 1000);
        return json(200, { access_token: "synthetic-oidc-grant", id_token: sign({ iss: ISSUER,
          aud: config.auth.oidc.clientId, sub: transaction.sub, nonce: transaction.nonce,
          iat: now, exp: now + 300, name: transaction.sub }) });
      }
      throw new Error("Unexpected identity endpoint");
    }
    const headers = new Headers(init.headers);
    model.upstream.push({ path: url.pathname, authorization: headers.get("authorization") });
    if (model.gate) { const gate = model.gate; model.gate = null; gate.started.resolve(); await gate.release.promise; }
    if (url.pathname === "/api/user/login/encryption-key") return json(404, { success: false });
    if (url.pathname === "/api/user/login") return json(200, { success: true, data: {
      require_verification: true, flow_token: "synthetic-flow", methods: [{ method: "2fa", available: true }] } });
    if (url.pathname === "/api/user/login/verify") return json(400, { success: false, message: "验证码错误" });
    if (url.pathname === "/api/user/self") return json(200, { success: true, data: { id: 7, username: "upstream-user", quota: 0 } });
    if (url.pathname === "/api/user/checkin") return json(200, { success: true, data: { enabled: true, stats: { checked_in_today: false, records: [] } } });
    throw new Error("Unexpected upstream endpoint");
  };
  const panel = await createPanel({ config, fetchImpl, log: { log() {}, warn() {}, error() {} } });
  await new Promise((resolve) => panel.server.listen(0, "127.0.0.1", resolve));
  t.after(async () => { await new Promise((resolve) => panel.server.close(resolve)); await panel.close(); });
  const base = `http://127.0.0.1:${panel.server.address().port}`;
  function client() {
    const cookies = new Map();
    return { async call(method, pathname, body, extra = {}) {
      const response = await fetch(base + pathname, { method, redirect: "manual",
        headers: { Cookie: [...cookies].map(([key, value]) => `${key}=${value}`).join("; "),
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
          ...(method === "GET" ? {} : { Origin: base }), ...extra },
        body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(10000) });
      for (const value of response.headers.getSetCookie()) {
        const pair = value.split(";", 1)[0]; const at = pair.indexOf("=");
        cookies.set(pair.slice(0, at), pair.slice(at + 1));
      }
      const text = await response.text();
      return { status: response.status, headers: response.headers, data: text ? JSON.parse(text) : null };
    } };
  }
  async function login(sub) {
    const browser = client();
    const begin = await browser.call("GET", "/api/auth/oidc/login");
    assert.equal(begin.status, 302);
    const location = new URL(begin.headers.get("location"));
    const code = crypto.randomUUID();
    codes.set(code, { sub, nonce: location.searchParams.get("nonce"), challenge: location.searchParams.get("code_challenge") });
    const callback = await browser.call("GET", `/api/auth/oidc/callback?${new URLSearchParams({ code, state: location.searchParams.get("state") })}`);
    assert.equal(callback.status, 302);
    assert.equal(new URL(callback.headers.get("location")).search, "");
    const state = await browser.call("GET", "/api/state");
    assert.equal(state.status, 200);
    assert.equal(state.data.meta.authed, true);
    return { browser, workspaceId: state.data.meta.workspace.id };
  }
  async function seed(id, label) {
    const graph = panel.supervisor.graph(id);
    graph.store.sites.push({ id: "shared-site", gateway: "newapi", name: `site-${label}`, baseUrl: "https://upstream.example.invalid", info: {} });
    const account = { id: "shared-account", siteId: "shared-site", label, authMode: "token", userId: "7", enabled: true, history: [] };
    graph.store.accounts.push(account);
    graph.store.setSecrets(account, { accessToken: `synthetic-token-${label}` });
    graph.store.state.activity.push({ id: `event-${label}`, accountId: account.id, message: `activity-${label}` });
    await graph.store.save();
    return graph;
  }
  return { panel, model, client, login, seed, config };
}

test("real panel auth isolates colliding IDs, mutations, exports, imports and notifications", async (t) => {
  const h = await fixture(t);
  const anonymous = h.client();
  const unauthenticated = await anonymous.call("GET", "/api/state");
  assert.equal(unauthenticated.status, 200);
  assert.deepEqual(Object.keys(unauthenticated.data), ["meta"]);
  assert.deepEqual(unauthenticated.data.meta.loginMethods, { password: true, oidc: true });
  const a = await h.login("alice"); const b = await h.login("bob");
  assert.notEqual(a.workspaceId, b.workspaceId);
  const ga = await h.seed(a.workspaceId, "Alice"); const gb = await h.seed(b.workspaceId, "Bob");
  const beforeB = fs.readFileSync(gb.store.file, "utf8");
  const state = await a.browser.call("GET", `/api/state?workspaceId=${b.workspaceId}`, undefined, { "X-Workspace-Id": b.workspaceId });
  assert.equal(state.data.meta.workspace.id, a.workspaceId);
  assert.equal(state.data.accounts[0].label, "Alice");
  assert.equal(JSON.stringify(state.data).includes("activity-Bob"), false);
  assert.equal((await a.browser.call("POST", "/api/auth/workspace", { workspaceId: b.workspaceId })).status, 403);
  assert.equal((await a.browser.call("GET", "/api/auth/workspaces")).status, 403);
  assert.equal((await a.browser.call("PUT", "/api/accounts/shared-account", { label: "Alice edited", verify: false })).status, 200);
  const exported = await a.browser.call("GET", "/api/export");
  assert.equal(exported.data.accounts[0].name, "Alice edited");
  assert.equal(exported.data.accounts[0].token, "synthetic-token-Alice");
  assert.equal((await a.browser.call("POST", "/api/import", { file: JSON.stringify(exported.data), policy: "replace" })).status, 200);
  assert.equal((await a.browser.call("PUT", "/api/settings", { timezone: "Asia/Tokyo" })).status, 200);
  assert.equal((await a.browser.call("PUT", "/api/notifications", { channels: { webhook: { enabled: true, url: "https://notify.example.invalid/alice" } } })).status, 200);
  assert.equal((await a.browser.call("POST", "/api/checkin-all")).status, 202);
  for (let turn = 0; turn < 100 && ga.engine.batch.running; turn += 1) await new Promise(setImmediate);
  assert.equal(ga.engine.batch.running, false);
  assert.equal(ga.engine.batch.results.length, 1);
  assert.equal(gb.engine.batch.results.length, 0);
  assert.equal(ga.notifications.decryptConfig().webhook.url, "https://notify.example.invalid/alice");
  assert.equal(gb.notifications.decryptConfig().webhook.url, "");
  assert.equal(gb.store.settings.timezone, "UTC");
  assert.equal(fs.readFileSync(gb.store.file, "utf8"), beforeB);
  assert.equal((await a.browser.call("POST", "/api/auth/logout", {}, { Origin: "https://foreign.example.invalid" })).status, 403);
  // Fetch controls the connection authority. Use the HTTP transport when the
  // test must put a deliberately different Host header on the actual wire.
  let receivedHost;
  h.panel.server.once("request", (req) => { receivedHost = req.headers.host; });
  const forbiddenHost = await new Promise((resolve, reject) => {
    const req = http.request({ hostname: "127.0.0.1", port: h.panel.server.address().port,
      path: "/api/state", method: "GET", headers: { Host: "foreign.example.invalid" } }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => { text += chunk; });
      res.on("error", reject);
      res.on("end", () => {
        try { resolve({ status: res.statusCode, data: JSON.parse(text) }); } catch (error) { reject(error); }
      });
    });
    req.setTimeout(5000, () => req.destroy(new Error("Synthetic Host request timed out")));
    req.on("error", reject);
    req.end();
  });
  assert.equal(receivedHost, "foreign.example.invalid");
  assert.equal(forbiddenHost.status, 403);
  assert.equal(forbiddenHost.data.error.code, "HOST_FORBIDDEN");
});

test("SSO admin selection stays request-bound and password sessions remain legacy-only", async (t) => {
  const h = await fixture(t);
  const a = await h.login("alice"); const b = await h.login("bob"); const admin = await h.login("admin");
  await h.seed(a.workspaceId, "Alice"); await h.seed(b.workspaceId, "Bob"); await h.seed("legacy", "Legacy");
  const listing = await admin.browser.call("GET", "/api/auth/workspaces");
  assert.ok(listing.data.workspaces.some((entry) => entry.id === a.workspaceId));
  assert.equal((await admin.browser.call("POST", "/api/auth/workspace", { workspaceId: a.workspaceId })).status, 200);
  const gate = { started: Promise.withResolvers(), release: Promise.withResolvers() };
  h.model.gate = gate;
  const pending = admin.browser.call("POST", "/api/accounts/shared-account/status");
  try {
    await gate.started.promise;
    assert.equal((await admin.browser.call("POST", "/api/auth/workspace", { workspaceId: b.workspaceId })).status, 200);
    const state = await admin.browser.call("GET", "/api/state");
    assert.equal(state.data.meta.workspace.id, b.workspaceId);
    assert.equal(state.data.accounts[0].label, "Bob");
    gate.release.resolve();
    assert.equal((await pending).data.account.label, "Alice");
  } finally { gate.release.resolve(); await pending; }
  const password = h.client();
  assert.equal((await password.call("POST", "/api/auth/login", { password: h.config.adminPassword })).status, 200);
  const legacy = await password.call("GET", "/api/state");
  assert.equal(legacy.data.meta.workspace.id, "legacy");
  assert.equal(legacy.data.meta.isAdmin, false);
  assert.equal(legacy.data.accounts[0].label, "Legacy");
  assert.equal((await password.call("GET", "/api/auth/workspaces")).status, 403);
  assert.equal((await password.call("POST", "/api/auth/workspace", { workspaceId: a.workspaceId })).status, 403);
});

test("ephemeral pending contexts are isolated even with the same site, credentials and caller data", async (t) => {
  const h = await fixture(t);
  const a = await h.login("alice"); const b = await h.login("bob");
  const ga = await h.seed(a.workspaceId, "Alice"); const gb = await h.seed(b.workspaceId, "Bob");
  const counts = [0, 0];
  for (const [index, graph] of [ga, gb].entries()) {
    const context = graph.engine.context.bind(graph.engine);
    t.mock.method(graph.engine, "context", (...args) => { counts[index] += 1; return context(...args); });
  }
  const before = [ga, gb].map((graph) => fs.readFileSync(graph.store.file, "utf8"));
  const input = { siteId: "shared-site", authMode: "password", username: "ephemeral", password: "synthetic-password" };
  assert.equal((await a.browser.call("POST", "/api/accounts/preview", input)).data.needCode, true);
  assert.equal((await a.browser.call("POST", "/api/accounts/preview", { ...input, code: "WRONG-CODE" })).data.needCode, true);
  assert.equal((await b.browser.call("POST", "/api/accounts/preview", input)).data.needCode, true);
  assert.deepEqual(counts, [1, 1]);
  for (const [index, graph] of [ga, gb].entries()) {
    assert.equal(graph.engine.pending.size, 0);
    assert.equal(graph.store.accounts.length, 1);
    assert.equal(fs.readFileSync(graph.store.file, "utf8"), before[index]);
  }
});

const settingsUrl = "/api/auth/sso-settings";
const provider = {
  publicUrl: "https://panel.example.invalid", enabled: true, issuer: ISSUER,
  clientId: "tenant-client", clientSecret: "tenant-secret", providerName: "VaultSSO",
  adminSubjects: ["admin"], scope: "openid profile", mode: "multiuser",
};

test("a password administrator can enable SSO and a verified SSO admin can retire passwords", async (t) => {
  const h = await fixture(t, { passwordOnly: true });
  const password = h.client();
  const credentials = { password: h.config.adminPassword };
  assert.equal((await password.call("GET", settingsUrl)).status, 401);
  assert.equal((await password.call("POST", "/api/auth/login", credentials)).status, 200);
  assert.equal((await password.call("GET", "/api/state")).data.meta.canManageSso, true);
  const initial = await password.call("GET", settingsUrl);
  assert.equal(initial.data.enabled, false);
  assert.equal(initial.data.hasClientSecret, false);
  assert.equal(initial.data.passwordEnabled, true);
  assert.equal(initial.data.canDisablePassword, false);
  assert.equal((await password.call("PUT", settingsUrl, provider, { Origin: ISSUER })).status, 403);
  const saved = await password.call("PUT", settingsUrl, provider);
  assert.equal(saved.status, 200);
  assert.equal(saved.data.hasClientSecret, true);
  assert.equal(saved.data.providerName, "VaultSSO");
  assert.ok(!Object.hasOwn(saved.data, "clientSecret"));
  assert.ok(!JSON.stringify(saved.data).includes(provider.clientSecret));
  assert.equal((await password.call("PUT", settingsUrl, { passwordEnabled: false })).status, 403);
  const renamed = await password.call("PUT", settingsUrl, { providerName: "Example", clientSecret: "" });
  assert.equal(renamed.data.hasClientSecret, true);
  assert.equal((await h.client().call("GET", "/api/auth/config")).data.sso.providerName, "Example");
  const user = await h.login("alice");
  assert.equal((await user.browser.call("GET", settingsUrl)).status, 403);
  assert.equal((await user.browser.call("PUT", settingsUrl, { enabled: false })).status, 403);
  assert.equal((await user.browser.call("GET", "/api/state")).data.meta.canManageSso, false);
  const { browser: admin } = await h.login("admin");
  assert.equal((await admin.call("GET", settingsUrl)).data.canDisablePassword, true);
  await admin.call("POST", "/api/auth/workspace", { workspaceId: user.workspaceId });
  assert.equal((await admin.call("GET", settingsUrl)).status, 403);
  await admin.call("POST", "/api/auth/workspace", { workspaceId: "legacy" });
  assert.equal((await admin.call("PUT", settingsUrl, { passwordEnabled: false, adminSubjects: ["other"] })).status, 400);
  const only = await admin.call("PUT", settingsUrl, { passwordEnabled: false });
  assert.equal(only.status, 200);
  assert.equal(only.data.passwordEnabled, false);
  assert.equal((await password.call("GET", "/api/state")).data.meta.authed, false);
  assert.equal((await password.call("GET", settingsUrl)).status, 401);
  assert.equal((await password.call("POST", "/api/auth/login", credentials)).data.error.code, "PASSWORD_DISABLED");
  assert.deepEqual((await admin.call("GET", "/api/state")).data.meta.loginMethods, { password: false, oidc: true });
  assert.equal((await admin.call("PUT", settingsUrl, { enabled: false })).status, 400);
  assert.equal((await admin.call("PUT", settingsUrl, { adminSubjects: ["other"] })).status, 400);
  assert.equal((await h.login("admin")).workspaceId, "legacy");
  assert.equal((await admin.call("PUT", settingsUrl, { passwordEnabled: true })).status, 200);
  assert.equal((await password.call("POST", "/api/auth/login", credentials)).status, 200);
});

test("failed discovery preserves the active provider and changes to trust expire old sessions", async (t) => {
  const h = await fixture(t);
  const { browser } = await h.login("admin");
  const bad = await browser.call("PUT", settingsUrl, { issuer: "https://offline.example.invalid", clientSecret: "new-secret" });
  assert.equal(bad.status, 400);
  assert.ok(!JSON.stringify(bad.data).includes("new-secret"));
  assert.equal((await browser.call("GET", settingsUrl)).data.issuer, ISSUER);
  const password = h.client();
  await password.call("POST", "/api/auth/login", { password: h.config.adminPassword });
  assert.equal((await password.call("PUT", settingsUrl, { adminSubjects: ["new-admin"] })).status, 200);
  assert.equal((await browser.call("GET", settingsUrl)).status, 401);
  assert.equal((await h.login("new-admin")).workspaceId, "legacy");
  assert.notEqual((await h.login("admin")).workspaceId, "legacy");
});
