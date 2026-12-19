import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { createApp } from "../server/index.js";
import { mergeState, stateDigest, normalizeClusterUrl } from "../server/cluster.js";

const quiet = { log() {}, warn() {}, error() {} };
const CLUSTER_SECRET = "cluster-test-secret-0123456789abcdef";

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function closeServer(server) {
  return server?.listening ? new Promise((resolve) => server.close(() => resolve())) : Promise.resolve();
}

function localPassThroughFetch(fallback = async () => jsonResponse(404, {})) {
  return async (input, init) => {
    const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
    if (url.hostname === "127.0.0.1" || url.hostname === "localhost") {
      return globalThis.fetch(input, init);
    }
    return fallback(input, init);
  };
}

function jsonResponse(status, data) {
  return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
}

/** A stand-in upstream gateway so check-ins can run without network access. */
function upstreamFixture() {
  const state = { checkins: 0 };
  const emptyStatus = () => ({
    enabled: true,
    stats: { checked_in_today: state.checkins > 0, records: [] },
  });
  const fetchImpl = localPassThroughFetch(async (input, init = {}) => {
    const url = new URL(input);
    if (url.hostname === "gateway.example.invalid") {
      if (url.pathname === "/api/status") {
        return jsonResponse(200, { success: true, data: { system_name: "Test Gateway", quota_per_unit: 500000, turnstile_check: false } });
      }
      if (url.pathname === "/api/user/login/encryption-key") return jsonResponse(404, { success: false });
      if (url.pathname === "/api/user/self") {
        return jsonResponse(200, { success: true, data: { id: 7, username: "tester", email: "tester@example.invalid", quota: 1000000 } });
      }
      if (url.pathname === "/api/user/checkin") {
        if ((init.method || "GET").toUpperCase() === "POST") {
          state.checkins += 1;
          return jsonResponse(200, { success: true, data: { quota_awarded: 250000 } });
        }
        return jsonResponse(200, { success: true, data: emptyStatus() });
      }
      return jsonResponse(404, { success: false });
    }
    return jsonResponse(404, { success: false });
  });
  return { fetchImpl, state };
}

async function freePort() {
  return new Promise((resolve, reject) => {
    const listener = net.createServer();
    listener.once("error", reject);
    listener.listen(0, "127.0.0.1", () => {
      const { port } = listener.address();
      listener.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

/** One fully isolated node: own DATA_DIR, own secret.key, own HTTP listener. */
async function startNode(t, { name, cluster = {}, fetchImpl } = {}) {
  const dataDir = makeTempDir(`gc-cluster-${name}-`);
  const port = await freePort();
  const app = createApp({
    config: {
      dataDir, webDir: path.join(dataDir, "web"), adminPassword: "", secretKey: "", timezone: "UTC",
      renewAheadMinutes: 30, renewIntervalMinutes: 600, requestTimeoutMs: 5000,
      clusterNodeName: name, clusterHeartbeatMs: 60000, ...cluster,
    },
    fetchImpl: fetchImpl || localPassThroughFetch(),
    log: quiet,
  });
  await new Promise((resolve) => app.server.listen(port, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${port}`;
  t.after(async () => {
    await closeServer(app.server);
    await app.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  async function call(method, pathname, body) {
    const response = await fetch(`${base}${pathname}`, {
      method,
      headers: body === undefined ? {} : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    });
    const text = await response.text();
    return { status: response.status, data: text ? JSON.parse(text) : null };
  }
  const node = { name, dataDir, port, base, app, call, store: app.store, cluster: app.cluster };
  node.state = async () => (await call("GET", "/api/state")).data;
  node.enable = async () => {
    const generated = await call("PUT", "/api/cluster", { enabled: true, generateSecret: true, nodeName: name, selfUrl: base });
    assert.equal(generated.status, 200, JSON.stringify(generated.data));
    return generated.data;
  };
  node.useClusterSecret = async () => {
    const result = await call("PUT", "/api/cluster", { enabled: true, clusterSecret: CLUSTER_SECRET, nodeName: name, selfUrl: base });
    assert.equal(result.status, 200, JSON.stringify(result.data));
  };
  node.bind = async (target) => {
    const result = await node.call("POST", "/api/cluster/peers", { url: target.base, clusterSecret: CLUSTER_SECRET });
    return result;
  };
  return node;
}

/** Two or three nodes sharing one cluster secret and bound both ways. */
async function startCluster(t, count = 2, options = {}) {
  const nodes = [];
  for (let index = 0; index < count; index += 1) {
    const node = await startNode(t, { ...options, name: options.names?.[index] || `node-${index}` });
    await node.useClusterSecret();
    nodes.push(node);
  }
  for (let index = 0; index < nodes.length; index += 1) {
    const target = nodes[(index + 1) % nodes.length];
    const bound = await nodes[index].bind(target);
    assert.equal(bound.status, 200, `bind ${nodes[index].name} -> ${target.name}: ${JSON.stringify(bound.data)}`);
  }
  for (const node of nodes) await node.call("POST", "/api/cluster/sync");
  return nodes;
}

async function waitFor(predicate, { timeoutMs = 8000, intervalMs = 40, label = "condition" } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      if (await predicate()) return true;
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error(`timed out waiting for ${label}${lastError ? `: ${lastError.message}` : ""}`);
}

async function pushAndWait(nodes, check) {
  const results = await nodes[0].call("POST", "/api/cluster/sync");
  assert.equal(results.status, 200, JSON.stringify(results.data));
  await waitFor(check, { label: "cluster convergence" });
}

function addSite(node, overrides = {}) {
  const site = {
    id: overrides.id || `site_${crypto.randomBytes(4).toString("hex")}`,
    gateway: "newapi", baseUrl: overrides.baseUrl || `https://gateway-${crypto.randomBytes(3).toString("hex")}.example.invalid`,
    name: overrides.name || "测试站点", info: {}, createdAt: new Date().toISOString(),
  };
  void node;
  return site;
}

function addAccount(node, site, overrides = {}) {
  const account = {
    id: overrides.id || `acct_${crypto.randomBytes(4).toString("hex")}`,
    siteId: site.id, createdAt: new Date().toISOString(), enabled: true,
    authMode: "token", userId: "7", username: "", secrets: {},
    schedule: { enabled: false, time: "08:00", jitter: 0 }, history: [],
  };
  node.store.setSecrets(account, { accessToken: overrides.accessToken || "token-0123456789" });
  return account;
}

test("cluster document defaults are standalone and never expose the shared secret", async (t) => {
  const node = await startNode(t, { name: "solo", cluster: { clusterHeartbeatMs: undefined } });
  const view = await node.call("GET", "/api/cluster");
  assert.equal(view.status, 200);
  assert.equal(view.data.enabled, false);
  assert.equal(view.data.role, "standalone");
  assert.match(view.data.nodeId, /^node_[a-f0-9]{12}$/);
  assert.equal(view.data.heartbeatIntervalMs, 15000);
  assert.equal(view.data.hasSecret, false);
  assert.equal(Object.hasOwn(view.data, "secret"), false);
  assert.equal(JSON.stringify(view.data).includes("secret"), false);

  const file = path.join(node.dataDir, "cluster.json");
  assert.equal(fs.existsSync(file), false, "cluster.json is not created before configuration changes");
  const update = await node.call("PUT", "/api/cluster", { generateSecret: true });
  assert.equal(update.status, 200);
  assert.ok(fs.existsSync(file), "cluster.json is written once the configuration changes");
  assert.ok(update.data.generatedSecret.length >= 32);
  const saved = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(saved.version, 1);
  assert.ok(saved.secret.startsWith("enc:v1:"), "the cluster secret is sealed with the node SecretBox");
  assert.equal(fs.readFileSync(file, "utf8").includes(update.data.generatedSecret), false);
  if (process.platform !== "win32") {
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  }
  const reloaded = await node.call("GET", "/api/cluster");
  assert.equal(reloaded.data.hasSecret, true);

  const meta = (await node.state()).meta;
  assert.equal(meta.cluster.enabled, false);
  assert.equal(meta.cluster.role, "standalone");
  assert.equal(meta.cluster.canManageCluster, true);
});

test("node URLs accept http/https hosts but reject credentials, query, fragment and control characters", () => {
  assert.equal(normalizeClusterUrl("http://10.0.0.5:8765"), "http://10.0.0.5:8765");
  assert.equal(normalizeClusterUrl("https://node.tailnet.ts.net/"), "https://node.tailnet.ts.net");
  assert.equal(normalizeClusterUrl("http://[fd7a:115c:a1e0::1]:8765/"), "http://[fd7a:115c:a1e0::1]:8765");
  for (const badUrl of [
    "ftp://node.example", "http://user:pass@node.example", "http://node.example/?a=1",
    "http://node.example/#frag", "http://node.example/\u0000", "javascript:alert(1)", "", "not a url",
  ]) {
    assert.throws(() => normalizeClusterUrl(badUrl), /节点地址格式不正确/, badUrl);
  }
});

test("mergeState is deterministic and converges in both directions", () => {
  const site = { id: "site-1", gateway: "newapi", baseUrl: "https://a.example", name: "A", info: {}, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:01.000Z" };
  const left = {
    settings: { timezone: "UTC", updatedAt: "2026-01-01T00:00:00.000Z" },
    sites: [site], accounts: [], activity: [],
    notifications: { channels: {}, events: {}, updatedAt: "2026-01-01T00:00:00.000Z" },
    tombstones: { sites: {}, accounts: {} }, syncMeta: { updatedAt: "2026-01-01T00:00:00.000Z" },
    clusterMeta: { coreNodeId: "", coreUpdatedAt: "", peers: [], peerTombstones: {} },
  };
  const right = {
    ...structuredClone(left),
    sites: [{ ...site, name: "B", updatedAt: "2026-01-01T00:00:05.000Z" }],
  };
  const forward = mergeState(left, right);
  const backward = mergeState(right, left);
  assert.equal(forward.sites[0].name, "B");
  assert.equal(stateDigest(forward), stateDigest(backward), "merge order must not change the digest");
});

test("standby nodes only sync and never run scheduled or core check-ins", async (t) => {
  const [core, standby] = await startCluster(t, 2, { names: ["core", "standby"] });
  assert.equal((await core.call("GET", "/api/cluster")).data.role, "core", "an unset core defaults to core");
  assert.equal((await standby.call("GET", "/api/cluster")).data.role, "core");
  assert.equal(standby.app.scheduler.cluster, standby.cluster, "scheduler knows the cluster");

  const switched = await core.call("PUT", "/api/cluster/core", { coreNodeId: core.cluster.doc.nodeId });
  assert.equal(switched.status, 200);
  assert.equal(switched.data.cluster.coreNodeId, core.cluster.doc.nodeId);
  await waitFor(async () => (await standby.call("GET", "/api/cluster")).data.coreNodeId === core.cluster.doc.nodeId,
    { label: "standby learns the core" });
  assert.equal((await standby.call("GET", "/api/cluster")).data.role, "standby");
  assert.equal(standby.cluster.isCheckinCore(), false);
  assert.equal(core.cluster.isCheckinCore(), true);

  // A standby scheduler tick must not run renew sweeps or daily notifications.
  let swept = 0;
  let notified = 0;
  standby.app.engine.sweep = async () => { swept += 1; };
  standby.app.engine.notifications = {
    tick: async () => { notified += 1; },
    captureResult: () => null,
    enqueueResult: () => {},
    safeText: (value) => value,
  };
  await standby.app.scheduler.tick();
  assert.equal(swept, 0, "standby nodes never run renewal sweeps");
  assert.equal(notified, 0, "standby nodes never run the daily notification summary");
  await core.app.scheduler.tick();
});

test("sites and accounts added on any node reach every other node with its own secret.key", async (t) => {
  const nodes = await startCluster(t, 3, { names: ["alpha", "beta", "gamma"] });
  const [alpha, beta, gamma] = nodes;
  assert.notEqual(fs.readFileSync(path.join(alpha.dataDir, "secret.key"), "utf8"),
    fs.readFileSync(path.join(beta.dataDir, "secret.key"), "utf8"));

  const site = addSite(alpha);
  const account = addAccount(alpha, site, { accessToken: "alpha-access-token-0001" });
  alpha.store.sites.push(site);
  alpha.store.accounts.push(account);
  await alpha.store.commitAccounts({ sites: alpha.store.sites, accounts: alpha.store.accounts });

  await waitFor(() => beta.store.account(account.id) && gamma.store.account(account.id), { label: "account replication" });
  assert.equal(beta.store.account(account.id).siteId, site.id);
  assert.equal(gamma.store.site(site.id).name, site.name);
  for (const node of [beta, gamma]) {
    assert.equal(node.store.secrets(node.store.account(account.id)).accessToken, "alpha-access-token-0001",
      `${node.name} decrypts the replicated secret with its own key`);
    const disk = fs.readFileSync(node.store.file, "utf8");
    assert.equal(disk.includes("alpha-access-token-0001"), false, `${node.name} never stores the plaintext token`);
  }
  assert.notEqual(beta.store.account(account.id).secrets.accessToken, account.secrets.accessToken,
    "ciphertext is re-sealed per node");
  assert.equal(beta.store.state.notifications === beta.app.notifications.state, true,
    "the live notifications object survives a sync");

  // Edit the credential and the operator-visible fields from another node.
  const betaAccount = beta.store.account(account.id);
  beta.store.setSecrets(betaAccount, { accessToken: "beta-access-token-0002" });
  betaAccount.label = "改自 beta";
  await beta.store.commitAccounts({ sites: beta.store.sites, accounts: beta.store.accounts });
  await waitFor(() => alpha.store.account(account.id)?.label === "改自 beta"
    && alpha.store.secrets(alpha.store.account(account.id)).accessToken === "beta-access-token-0002",
  { label: "credential rotation replication" });
  assert.equal(gamma.store.secrets(gamma.store.account(account.id)).accessToken, "beta-access-token-0002");

  // Settings propagate as well without polluting the settings payload with sync fields.
  const timezone = await alpha.call("PUT", "/api/settings", { timezone: "Asia/Shanghai" });
  assert.equal(timezone.status, 200);
  await waitFor(() => beta.store.settings.timezone === "Asia/Shanghai" && gamma.store.settings.timezone === "Asia/Shanghai",
    { label: "settings replication" });
  assert.equal(Object.hasOwn(beta.store.settings, "updatedAt"), false);
  assert.equal(Object.hasOwn((await beta.state()).settings, "updatedAt"), false);
  assert.equal(beta.store.state.syncMeta.settingsUpdatedAt, alpha.store.state.syncMeta.settingsUpdatedAt);
});

test("deletions propagate through tombstones and never resurrect", async (t) => {
  const [alpha, beta] = await startCluster(t, 2, { names: ["alpha", "beta"] });
  const site = addSite(alpha);
  const account = addAccount(alpha, site);
  alpha.store.sites.push(site);
  alpha.store.accounts.push(account);
  await alpha.store.commitAccounts({ sites: alpha.store.sites, accounts: alpha.store.accounts });
  await waitFor(() => beta.store.account(account.id), { label: "initial replication" });
  assert.ok(alpha.store.state.tombstones);

  const deleted = await alpha.call("DELETE", `/api/accounts/${account.id}`);
  assert.equal(deleted.status, 200);
  assert.ok(Date.parse(alpha.store.state.tombstones.accounts[account.id]) > 0,
    "a delete writes a tombstone with its own timestamp");
  await waitFor(() => beta.store.account(account.id) === null, { label: "account tombstone" });

  const siteDeleted = await alpha.call("DELETE", `/api/sites/${site.id}`);
  assert.equal(siteDeleted.status, 200);
  assert.ok(Date.parse(alpha.store.state.tombstones.sites[site.id]) > 0);
  await waitFor(() => beta.store.site(site.id) === null, { label: "site tombstone" });

  // Re-pushing the stale snapshot must not bring the account back.
  await beta.call("POST", "/api/cluster/sync");
  await alpha.call("POST", "/api/cluster/sync");
  assert.equal(beta.store.account(account.id), null);
  assert.equal(beta.store.site(site.id), null);
});

test("internal routes reject missing, late, forged and replayed signatures", async (t) => {
  const [alpha, beta] = await startCluster(t, 2, { names: ["alpha", "beta"] });
  const body = JSON.stringify({ nodeId: alpha.cluster.doc.nodeId, nodeName: "alpha", url: alpha.base });

  const unsigned = await fetch(`${beta.base}/api/cluster/internal/heartbeat`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body,
  });
  assert.equal(unsigned.status, 401, "no signature cannot authenticate");

  // A valid signature without the anti-replay nonce is refused.
  const noNonce = alpha.cluster.signHeaders("POST", "/api/cluster/internal/heartbeat", body);
  delete noNonce["X-Cluster-Nonce"];
  const noNonceResponse = await fetch(`${beta.base}/api/cluster/internal/heartbeat`, {
    method: "POST", headers: { "Content-Type": "application/json", ...noNonce }, body,
  });
  assert.equal(noNonceResponse.status, 401, "the nonce header is mandatory");

  const badNonce = alpha.cluster.signHeaders("POST", "/api/cluster/internal/heartbeat", body);
  badNonce["X-Cluster-Nonce"] = "not-a-hex-nonce";
  const badNonceResponse = await fetch(`${beta.base}/api/cluster/internal/heartbeat`, {
    method: "POST", headers: { "Content-Type": "application/json", ...badNonce }, body,
  });
  assert.equal(badNonceResponse.status, 401, "a malformed nonce is refused before any HMAC work");

  const forged = alpha.cluster.signHeaders("POST", "/api/cluster/internal/heartbeat", body);
  forged["X-Cluster-Signature"] = "0".repeat(64);
  const forgedResponse = await fetch(`${beta.base}/api/cluster/internal/heartbeat`, {
    method: "POST", headers: { "Content-Type": "application/json", ...forged }, body,
  });
  assert.equal(forgedResponse.status, 401, "a forged signature is refused");

  const stale = alpha.cluster.signHeaders("POST", "/api/cluster/internal/heartbeat", body, Date.now() - 6 * 60 * 1000);
  const staleResponse = await fetch(`${beta.base}/api/cluster/internal/heartbeat`, {
    method: "POST", headers: { "Content-Type": "application/json", ...stale }, body,
  });
  assert.equal(staleResponse.status, 401, "a timestamp outside the 5 minute window is refused");

  const fresh = alpha.cluster.signHeaders("POST", "/api/cluster/internal/heartbeat", body);
  const accepted = await fetch(`${beta.base}/api/cluster/internal/heartbeat`, {
    method: "POST", headers: { "Content-Type": "application/json", ...fresh }, body,
  });
  assert.equal(accepted.status, 200);
  assert.equal((await accepted.json()).nodeId, beta.cluster.doc.nodeId);

  const replayed = await fetch(`${beta.base}/api/cluster/internal/heartbeat`, {
    method: "POST", headers: { "Content-Type": "application/json", ...fresh }, body,
  });
  assert.equal(replayed.status, 401, "replaying the captured nonce is refused");
  assert.equal((await replayed.json()).error.code, "CLUSTER_AUTH_FAILED");

  const twice = alpha.cluster.signHeaders("POST", "/api/cluster/internal/heartbeat", body);
  const first = await fetch(`${beta.base}/api/cluster/internal/heartbeat`, {
    method: "POST", headers: { "Content-Type": "application/json", ...twice }, body,
  });
  const second = await fetch(`${beta.base}/api/cluster/internal/heartbeat`, {
    method: "POST", headers: { "Content-Type": "application/json", ...twice }, body,
  });
  assert.equal(first.status, 200);
  assert.equal(second.status, 401, "one nonce authorizes exactly one request");
  assert.notEqual(alpha.cluster.signHeaders("GET", "/api/cluster/internal/snapshot", "")["X-Cluster-Nonce"],
    alpha.cluster.signHeaders("GET", "/api/cluster/internal/snapshot", "")["X-Cluster-Nonce"],
    "every signature gets a fresh nonce even within the same millisecond");

  // A body swapped after signing invalidates the body digest.
  const signed = alpha.cluster.signHeaders("POST", "/api/cluster/internal/heartbeat", body);
  const tampered = await fetch(`${beta.base}/api/cluster/internal/heartbeat`, {
    method: "POST", headers: { "Content-Type": "application/json", ...signed },
    body: JSON.stringify({ nodeId: alpha.cluster.doc.nodeId, nodeName: "other" }),
  });
  assert.equal(tampered.status, 401);

  const snapshot = await fetch(`${beta.base}/api/cluster/internal/snapshot`, {
    headers: alpha.cluster.signHeaders("GET", "/api/cluster/internal/snapshot", ""),
  });
  assert.equal(snapshot.status, 200);
  const payload = await snapshot.json();
  assert.equal(typeof payload.state.state.data, "string");
  assert.equal(JSON.stringify(payload).includes("enc:v1:"), false, "ciphertext sealed by the node key is never relayed");
});

test("an unauthenticated state poll never exposes cluster identity", async (t) => {
  const dataDir = makeTempDir("gc-cluster-anon-");
  const app = createApp({
    config: {
      dataDir, webDir: path.join(dataDir, "web"), adminPassword: "synthetic-anon-password", secretKey: "",
      timezone: "UTC", renewAheadMinutes: 30, renewIntervalMinutes: 600, requestTimeoutMs: 5000,
      clusterHeartbeatMs: 60000,
    },
    fetchImpl: localPassThroughFetch(),
    log: quiet,
  });
  await new Promise((resolve) => app.server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    await closeServer(app.server);
    await app.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const login = await fetch(`${base}/api/auth/login`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ password: "synthetic-anon-password" }),
  });
  const cookie = login.headers.getSetCookie()[0].split(";", 1)[0];
  const enabled = await fetch(`${base}/api/cluster`, {
    method: "PUT", headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify({ generateSecret: true, enabled: true }),
  });
  assert.equal(enabled.status, 200);

  const anonymous = await (await fetch(`${base}/api/state`)).json();
  assert.equal(Object.hasOwn(anonymous.meta, "cluster"), false,
    "anonymous callers must not learn nodeId, nodeName, role or peerCount");
  assert.equal(JSON.stringify(anonymous).includes("node_"), false, "no node identifier leaks through /api/state");
  assert.equal(anonymous.meta.authed, false);

  const authed = await (await fetch(`${base}/api/state`, { headers: { Cookie: cookie } })).json();
  assert.equal(authed.meta.cluster.enabled, true);
  assert.match(authed.meta.cluster.nodeId, /^node_/);
  assert.equal(authed.meta.cluster.canManageCluster, true);
});

test("a signed request may not claim another node's identity in its body", async (t) => {
  const [alpha, beta] = await startCluster(t, 2, { names: ["alpha", "beta"] });
  const body = JSON.stringify({ nodeId: beta.cluster.doc.nodeId, nodeName: "alpha", url: alpha.base });
  const signed = alpha.cluster.signHeaders("POST", "/api/cluster/internal/heartbeat", body);
  const response = await fetch(`${beta.base}/api/cluster/internal/heartbeat`, {
    method: "POST", headers: { "Content-Type": "application/json", ...signed }, body,
  });
  assert.equal(response.status, 403, "the signing node must match the body identity");
  assert.equal((await response.json()).error.code, "NODE_IDENTITY_MISMATCH");

  const pushBody = JSON.stringify({ nodeId: beta.cluster.doc.nodeId, digest: "x", state: { v: 1 } });
  const pushSigned = alpha.cluster.signHeaders("POST", "/api/cluster/internal/push", pushBody);
  const push = await fetch(`${beta.base}/api/cluster/internal/push`, {
    method: "POST", headers: { "Content-Type": "application/json", ...pushSigned }, body: pushBody,
  });
  assert.equal(push.status, 403, "push also binds the body identity to the signature");
});

test("an unbound node cannot reach the check-in core endpoint", async (t) => {
  const [alpha, beta] = await startCluster(t, 2, { names: ["alpha", "beta"] });
  // The HMAC secret authenticates the caller, but alpha is not bound on beta?
  // It is; use a second, deliberately unbound identity signed with the shared key.
  const stranger = "node_unbound0001";
  const bodyText = JSON.stringify({ kind: "single", accountId: "does-not-matter" });
  const timestampText = String(Date.now());
  const nonce = crypto.randomBytes(16).toString("hex");
  const digest = crypto.createHash("sha256").update(bodyText, "utf8").digest("hex");
  const payload = `POST\n/api/cluster/internal/execute-checkin\n${timestampText}\n${nonce}\n${digest}`;
  const signature = crypto.createHmac("sha256", CLUSTER_SECRET).update(payload).digest("hex");
  const response = await fetch(`${beta.base}/api/cluster/internal/execute-checkin`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json", "X-Cluster-Node-Id": stranger,
      "X-Cluster-Timestamp": timestampText, "X-Cluster-Nonce": nonce, "X-Cluster-Signature": signature,
    },
    body: bodyText,
  });
  assert.equal(response.status, 403, "an unbound node never reaches the check-in engine");
  assert.equal((await response.json()).error.code, "PEER_UNKNOWN");
  assert.equal(alpha.cluster.doc.peers.length, 1);
  assert.equal(beta.cluster.doc.peers.some((peer) => peer.nodeId === stranger), false);
});

test("AES-GCM payloads are bound to the sender identity through AAD", async (t) => {
  const [alpha, beta] = await startCluster(t, 2, { names: ["alpha", "beta"] });
  // beta seals its snapshot with AAD "beta"; replaying it as alpha must fail to open.
  const snapshot = await fetch(`${beta.base}/api/cluster/internal/snapshot`, {
    headers: alpha.cluster.signHeaders("GET", "/api/cluster/internal/snapshot", ""),
  });
  assert.equal(snapshot.status, 200);
  const sealed = (await snapshot.json()).state;
  const bodyText = JSON.stringify({ nodeId: alpha.cluster.doc.nodeId, digest: sealed.digest, state: sealed.state });
  const headers = alpha.cluster.signHeaders("POST", "/api/cluster/internal/push", bodyText);
  const response = await fetch(`${beta.base}/api/cluster/internal/push`, {
    method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: bodyText,
  });
  assert.equal(response.status, 400, "a ciphertext minted for another node cannot be transplanted");
  assert.equal((await response.json()).error.code, "SYNC_DECRYPT_FAILED");
  assert.ok(beta.cluster.lastSyncError.includes("解密"), "the failed sync is reported to the operator");
});

test("a redirecting peer is refused instead of followed", async (t) => {
  const node = await startNode(t, {
    name: "redirect-guard",
    fetchImpl: async () => new Response(null, { status: 302, headers: { Location: "http://evil.example/internal" } }),
  });
  await node.useClusterSecret();
  const result = await node.call("POST", "/api/cluster/peers", { url: "http://127.0.0.1:9" });
  assert.equal(result.status, 502, JSON.stringify(result.data));
  assert.equal(result.data.error.code, "CLUSTER_HANDSHAKE_FAILED");
  assert.match(result.data.error.message, /重定向/);
  assert.equal(node.cluster.doc.peers.length, 0, "a redirecting peer is never bound");
});

test("internal auth failures are rate limited per source without affecting normal traffic", async (t) => {
  const [alpha, beta] = await startCluster(t, 2, { names: ["alpha", "beta"] });
  const bodyText = JSON.stringify({ nodeId: alpha.cluster.doc.nodeId, nodeName: "alpha" });
  // Legitimate traffic never trips the limiter.
  for (let index = 0; index < 35; index += 1) {
    const headers = alpha.cluster.signHeaders("POST", "/api/cluster/internal/heartbeat", bodyText);
    const response = await fetch(`${beta.base}/api/cluster/internal/heartbeat`, {
      method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: bodyText,
    });
    assert.equal(response.status, 200, `legit request ${index} must stay allowed`);
  }
  assert.equal(beta.cluster.authFailures.size, 0, "successful calls record no failures");
  assert.equal(beta.cluster.isRateLimited("203.0.113.9"), false);

  // Failures inside the window enable the limiter; expired windows clear it.
  beta.cluster.authFailures.set("203.0.113.9", { firstAt: Date.now(), count: 31 });
  assert.equal(beta.cluster.isRateLimited("203.0.113.9"), true);
  beta.cluster.authFailures.set("198.51.100.7", { firstAt: Date.now() - 61_000, count: 99 });
  assert.equal(beta.cluster.isRateLimited("198.51.100.7"), false, "the window expires after a minute");
});

test("handshaking with a different cluster secret is refused without binding", async (t) => {
  const alpha = await startNode(t, { name: "alpha" });
  const beta = await startNode(t, { name: "beta" });
  await alpha.call("PUT", "/api/cluster", { enabled: true, clusterSecret: "alpha-secret-0123456789abcdef", selfUrl: alpha.base });
  await beta.call("PUT", "/api/cluster", { enabled: true, clusterSecret: "beta-secret-0123456789abcdef", selfUrl: beta.base });
  const result = await alpha.call("POST", "/api/cluster/peers", { url: beta.base, clusterSecret: "alpha-secret-0123456789abcdef" });
  assert.equal(result.status >= 400, true);
  assert.equal(alpha.cluster.doc.peers.length, 0, "a failed handshake binds nothing");
  assert.equal(beta.cluster.doc.peers.length, 0);
});

test("heartbeats report latency, and an offline node catches up after reconnecting", async (t) => {
  const [alpha, beta] = await startCluster(t, 2, { names: ["alpha", "beta"] });
  const heartbeat = await alpha.call("POST", "/api/cluster/heartbeat");
  assert.equal(heartbeat.status, 200);
  const peer = heartbeat.data.cluster.peers.find((item) => item.nodeId === beta.cluster.doc.nodeId);
  assert.equal(peer.status, "online");
  assert.equal(typeof peer.latencyMs, "number");
  assert.ok(peer.lastSeenAt);
  assert.equal(peer.synced, true, "a converged cluster reports synced peers");

  // Simulate the peer being unreachable, then edit data only on alpha.
  await closeServer(beta.app.server);
  await beta.app.close();
  const offline = await alpha.call("POST", "/api/cluster/heartbeat");
  assert.equal(offline.status, 200);
  const offlinePeer = offline.data.cluster.peers.find((item) => item.nodeId === beta.cluster.doc.nodeId);
  assert.equal(offlinePeer.status, "offline");
  assert.equal(offlinePeer.synced, false);
  assert.ok(offlinePeer.lastError, "an offline peer records why it failed");

  const site = addSite(alpha, { name: "离线期间的站点" });
  alpha.store.sites.push(site);
  await alpha.store.commitAccounts({ sites: alpha.store.sites, accounts: alpha.store.accounts });
  assert.equal(beta.store.site(site.id), null);

  // Restart the peer on the same DATA_DIR and port, then let it heal itself.
  const restarted = createApp({
    config: {
      dataDir: beta.dataDir, webDir: path.join(beta.dataDir, "web"), adminPassword: "", secretKey: "",
      timezone: "UTC", renewAheadMinutes: 30, renewIntervalMinutes: 600, requestTimeoutMs: 5000,
      clusterHeartbeatMs: 60000,
    },
    fetchImpl: localPassThroughFetch(),
    log: quiet,
  });
  await new Promise((resolve) => restarted.server.listen(beta.port, "127.0.0.1", resolve));
  try {
    const recovered = await alpha.call("POST", "/api/cluster/heartbeat");
    assert.equal(recovered.status, 200);
    const recoveredPeer = recovered.data.cluster.peers.find((item) => item.nodeId === beta.cluster.doc.nodeId);
    assert.equal(recoveredPeer.status, "online", "the restart is detected by the next heartbeat");
    await waitFor(() => restarted.store.site(site.id), { label: "offline catch-up" });
    assert.equal(restarted.store.site(site.id).name, "离线期间的站点");
    await alpha.call("POST", "/api/cluster/sync");
    const settled = await alpha.call("POST", "/api/cluster/heartbeat");
    const settledPeer = settled.data.cluster.peers.find((item) => item.nodeId === beta.cluster.doc.nodeId);
    assert.equal(settledPeer.synced, true, "after reconciliation the digests match again");
  } finally {
    await closeServer(restarted.server);
    await restarted.close();
  }
});

test("core switching, manual check-in forwarding and CORE_OFFLINE", async (t) => {
  const upstream = upstreamFixture();
  const [core, standby] = await startCluster(t, 2, { names: ["core", "standby"], fetchImpl: upstream.fetchImpl });
  const coreId = core.cluster.doc.nodeId;
  assert.equal((await core.call("PUT", "/api/cluster/core", { coreNodeId: coreId })).status, 200);
  await waitFor(async () => (await standby.call("GET", "/api/cluster")).data.role === "standby", { label: "standby role" });

  const site = addSite(core, { baseUrl: "https://gateway.example.invalid" });
  const account = addAccount(core, site);
  core.store.sites.push(site);
  core.store.accounts.push(account);
  await core.store.commitAccounts({ sites: core.store.sites, accounts: core.store.accounts });
  await waitFor(() => standby.store.account(account.id), { label: "account reaches the standby" });

  // A manual check-in requested on the standby runs on the core and syncs back.
  const manual = await standby.call("POST", `/api/accounts/${account.id}/checkin`, {});
  assert.equal(manual.status, 200, JSON.stringify(manual.data));
  assert.equal(upstream.state.checkins, 1);
  assert.equal(core.store.account(account.id).lastRun.result, "success");
  await waitFor(() => standby.store.account(account.id).lastRun?.result === "success",
    { label: "check-in result replicated back" });
  assert.equal(standby.store.account(account.id).lastRun.result, "success");

  // checkin-all from the standby is forwarded too.
  const all = await standby.call("POST", "/api/checkin-all", {});
  assert.equal(all.status, 202, JSON.stringify(all.data));
  assert.ok(all.data.batch);

  // The core going away produces a clear 503.
  await new Promise((resolve) => core.app.server.close(resolve));
  await standby.call("POST", "/api/cluster/heartbeat");
  const failed = await standby.call("POST", `/api/accounts/${account.id}/checkin`, {});
  assert.equal(failed.status, 503, JSON.stringify(failed.data));
  assert.equal(failed.data.error.code, "CORE_OFFLINE");
  assert.match(failed.data.error.message, /签到核心机当前离线/);

  const failedAll = await standby.call("POST", "/api/checkin-all", {});
  assert.equal(failedAll.status, 503);
  assert.equal(failedAll.data.error.code, "CORE_OFFLINE");

  // Switching the core back to the standby makes it run check-ins locally again.
  const switched = await standby.call("PUT", "/api/cluster/core", { coreNodeId: standby.cluster.doc.nodeId });
  assert.equal(switched.status, 200);
  assert.equal(switched.data.cluster.role, "core");
  const local = await standby.call("POST", `/api/accounts/${account.id}/checkin`, {});
  assert.equal(local.status, 200, JSON.stringify(local.data));
});

test("core selection validates that the node is bound", async (t) => {
  const [alpha, beta] = await startCluster(t, 2, { names: ["alpha", "beta"] });
  const missing = await alpha.call("PUT", "/api/cluster/core", { coreNodeId: "node_does_not_exist" });
  assert.equal(missing.status, 400);
  assert.equal(missing.data.error.code, "INVALID_CORE");
  const unknownPeer = await beta.call("DELETE", `/api/cluster/peers/${alpha.cluster.doc.nodeId}`);
  assert.equal(unknownPeer.status, 200);
  assert.equal(unknownPeer.data.cluster.peers.some((peer) => peer.nodeId === alpha.cluster.doc.nodeId), false);
  assert.ok(beta.cluster.doc.peerTombstones[alpha.cluster.doc.nodeId], "removal is tombstoned for other nodes");
});

test("cluster admin routes require an administrator in the legacy workspace", async (t) => {
  const dataDir = makeTempDir("gc-cluster-admin-");
  const app = createApp({
    config: {
      dataDir, webDir: path.join(dataDir, "web"), adminPassword: "synthetic-password", secretKey: "",
      timezone: "UTC", renewAheadMinutes: 30, renewIntervalMinutes: 600, requestTimeoutMs: 5000,
      clusterHeartbeatMs: 60000,
    },
    fetchImpl: localPassThroughFetch(),
    log: quiet,
  });
  await new Promise((resolve) => app.server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    await closeServer(app.server);
    await app.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const call = async (method, pathname, body, headers = {}) => {
    const response = await fetch(`${base}${pathname}`, {
      method,
      headers: { ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, data: text ? JSON.parse(text) : null, headers: response.headers };
  };

  const anonymousMeta = await call("GET", "/api/state");
  assert.equal(anonymousMeta.status, 200);
  assert.equal(Object.hasOwn(anonymousMeta.data.meta, "cluster"), false,
    "an unauthenticated poll never learns the node identity or role");
  const anonymous = await call("PUT", "/api/cluster", { generateSecret: true });
  assert.equal(anonymous.status, 401, "cluster administration needs a session");
  const login = await call("POST", "/api/auth/login", { password: "synthetic-password" });
  assert.equal(login.status, 200);
  const cookie = login.headers.getSetCookie()[0].split(";", 1)[0];
  const authorized = await call("GET", "/api/cluster", undefined, { Cookie: cookie });
  assert.equal(authorized.status, 200);
  assert.equal(authorized.data.nodeId.startsWith("node_"), true);
  const adminMeta = await call("GET", "/api/state", undefined, { Cookie: cookie });
  assert.equal(adminMeta.data.meta.cluster.canManageCluster, true);
  const enabled = await call("PUT", "/api/cluster", { generateSecret: true, enabled: true }, { Cookie: cookie });
  assert.equal(enabled.status, 200, JSON.stringify(enabled.data));
  assert.equal(enabled.data.enabled, true, "PUT /api/cluster answers with a flat view");
  assert.equal(Object.hasOwn(enabled.data, "cluster"), false);
  assert.equal(typeof enabled.data.generatedSecret, "string");
  assert.equal(typeof enabled.data.stateDigest, "string");
  assert.equal(enabled.data.lastSyncError, "");
  assert.equal(enabled.data.siteCount, 0);
  assert.equal(enabled.data.accountCount, 0);
  const badInterval = await call("PUT", "/api/cluster", { heartbeatIntervalMs: 1000 }, { Cookie: cookie });
  assert.equal(badInterval.status, 400);
  const shortSecret = await call("PUT", "/api/cluster", { clusterSecret: "short" }, { Cookie: cookie });
  assert.equal(shortSecret.status, 400);
  const weakSecret = await call("PUT", "/api/cluster", { clusterSecret: "only-23-chars-abcdefghi" }, { Cookie: cookie });
  assert.equal(weakSecret.status, 400, "a manual secret must be at least 24 characters");
  const spacedSecret = await call("PUT", "/api/cluster", { clusterSecret: "cluster secret with spaces!!" }, { Cookie: cookie });
  assert.equal(spacedSecret.status, 400, "a manual secret may not contain whitespace");
  const strongSecret = await call("PUT", "/api/cluster", { clusterSecret: CLUSTER_SECRET }, { Cookie: cookie });
  assert.equal(strongSecret.status, 200, JSON.stringify(strongSecret.data));
  const badUrl = await call("PUT", "/api/cluster", { selfUrl: "http://user:pass@node.example" }, { Cookie: cookie });
  assert.equal(badUrl.status, 400);
});

test("panel routes internal cluster traffic to the legacy graph without a session", async (t) => {
  const { createPanel } = await import("../server/panel.js");
  const dataDir = makeTempDir("gc-cluster-panel-");
  const panel = await createPanel({
    config: {
      dataDir, webDir: path.join(dataDir, "web"), host: "127.0.0.1", adminPassword: "synthetic-panel-password",
      secretKey: "", timezone: "UTC", renewAheadMinutes: 30, renewIntervalMinutes: 600, requestTimeoutMs: 5000,
      clusterHeartbeatMs: 60000,
      auth: {
        publicUrl: "", mode: "multiuser", passwordEnabled: true, sessionTtlMs: 43200000, transactionTtlMs: 600000,
        oidc: { enabled: false, adminSubjects: [], adminRoleValues: [], providerName: "SSO" },
      },
    },
    fetchImpl: localPassThroughFetch(),
    log: quiet,
  });
  await new Promise((resolve) => panel.server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    await closeServer(panel.server);
    await panel.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${panel.server.address().port}`;
  const request = (method, pathname, body, headers = {}) => fetch(`${base}${pathname}`, {
    method,
    headers: { ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

  // Internal node traffic skips browser session/Origin rules and is gated by the cluster HMAC.
  const unsigned = await request("POST", "/api/cluster/internal/heartbeat", { nodeId: "node_aaaaaaaaaaaa" });
  assert.equal(unsigned.status, 403, "a disabled cluster refuses internal traffic before any signature check");
  const login = await request("POST", "/api/auth/login", { password: "synthetic-panel-password" });
  const cookie = login.headers.getSetCookie()[0].split(";", 1)[0];
  const enabled = await request("PUT", "/api/cluster", { generateSecret: true, enabled: true }, { Cookie: cookie });
  assert.equal(enabled.status, 200, JSON.stringify(await enabled.clone().json()));
  const signed = await request("POST", "/api/cluster/internal/snapshot", {});
  assert.equal(signed.status, 401, "signed route still rejects a missing signature");
});

test("an internal route on a disabled cluster is refused before any signature work", async (t) => {
  const node = await startNode(t, { name: "disabled" });
  const response = await fetch(`${node.base}/api/cluster/internal/snapshot`, {
    headers: {
      "X-Cluster-Node-Id": "node_aaaaaaaaaaaa",
      "X-Cluster-Timestamp": String(Date.now()),
      "X-Cluster-Signature": "0".repeat(64),
    },
  });
  assert.equal(response.status, 403);
  assert.equal((await response.json()).error.code, "CLUSTER_DISABLED");
});

test("notification configuration and sealed channel secrets replicate with each node's own key", async (t) => {
  const [alpha, beta] = await startCluster(t, 2, { names: ["alpha", "beta"] });
  const updated = await alpha.call("PUT", "/api/notifications", {
    channels: {
      webhook: { enabled: true, url: "https://hooks.example.invalid/notify", headers: { "X-Token": "token-123" } },
      telegram: { enabled: true, botToken: "123456:telegram-bot-token", chatId: "-100123" },
    },
    events: { failure: true, attention: false, dailySummary: true, summaryTime: "09:30" },
  });
  assert.equal(updated.status, 200, JSON.stringify(updated.data));
  await waitFor(async () => (await beta.call("GET", "/api/notifications")).data.events?.summaryTime === "09:30",
    { label: "notification config replication" });
  const betaView = (await beta.call("GET", "/api/notifications")).data;
  assert.equal(betaView.channels.webhook.enabled, true);
  assert.equal(betaView.channels.webhook.hasUrl, true);
  assert.equal(betaView.channels.telegram.enabled, true);
  assert.equal(betaView.channels.telegram.hasBotToken, true);
  assert.equal(betaView.events.failure, true);
  assert.equal(betaView.events.attention, false);
  assert.equal(betaView.events.dailySummary, true);

  const plainUrl = alpha.app.notifications.state.channels.webhook.url;
  const betaUrl = beta.app.notifications.state.channels.webhook.url;
  assert.equal(typeof plainUrl, "string");
  assert.notEqual(plainUrl, betaUrl, "channel secrets are re-sealed with the receiving node's key");
  assert.equal(fs.readFileSync(beta.store.file, "utf8").includes("hooks.example.invalid"), false,
    "sealed notification secrets never hit disk in plaintext");

  // A second node edits only one event; the first node's other fields stay intact.
  const second = await beta.call("PUT", "/api/notifications", { events: { failure: false } });
  assert.equal(second.status, 200);
  await waitFor(async () => (await alpha.call("GET", "/api/notifications")).data.events?.failure === false,
    { label: "field-level event merge" });
  const alphaView = (await alpha.call("GET", "/api/notifications")).data;
  assert.equal(alphaView.events.dailySummary, true, "an untouched event survives the merge");
  assert.equal(alphaView.events.summaryTime, "09:30");
  assert.equal(alphaView.channels.telegram.hasBotToken, true);
});

test("a cluster state push never re-broadcasts (no sync storm)", async (t) => {
  const [alpha, beta] = await startCluster(t, 2, { names: ["alpha", "beta"] });
  let pushes = 0;
  const original = beta.cluster.pushNow.bind(beta.cluster);
  beta.cluster.pushNow = (...args) => { pushes += 1; return original(...args); };

  const site = addSite(alpha, { name: "storm-check" });
  alpha.store.sites.push(site);
  await alpha.store.commitAccounts({ sites: alpha.store.sites, accounts: alpha.store.accounts });
  await waitFor(() => beta.store.site(site.id), { label: "apply on beta" });
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.equal(pushes, 0, "applying a merged state must not queue another push");
  assert.equal(beta.cluster.pushTimer, null);
});
