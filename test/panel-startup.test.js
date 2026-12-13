import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SESSION_TTL_MS = 30 * 60 * 1000;
const TRANSACTION_TTL_MS = 2 * 60 * 1000;
const DRAFT = {
  enabled: false,
  publicUrl: "",
  issuer: "https://saved.identity.example.invalid",
  clientId: "startup-test-client",
  clientSecret: "startup-test-client-secret",
  providerName: "Saved disabled draft",
  mode: "multiuser",
};

function loopbackPort() {
  return new Promise((resolve, reject) => {
    const listener = net.createServer();
    listener.once("error", reject);
    listener.listen(0, "127.0.0.1", () => {
      const { port } = listener.address();
      listener.close((error) => error ? reject(error) : resolve(port));
    });
  });
}

function childEnvironment(dataDir, port, password, overrides = {}) {
  const env = {};
  for (const name of ["PATH", "PATHEXT", "SystemRoot", "WINDIR", "TEMP", "TMP", "HOME",
    "USERPROFILE", "APPDATA", "LOCALAPPDATA"]) {
    if (process.env[name] !== undefined) env[name] = process.env[name];
  }
  return Object.assign(env, {
    DATA_DIR: dataDir,
    WEB_DIR: path.join(dataDir, "web-dist"),
    HOST: "127.0.0.1",
    PORT: String(port),
    ADMIN_PASSWORD: password,
    OIDC_ENABLED: "false",
    OIDC_ISSUER: "",
    OIDC_CLIENT_ID: "",
    OIDC_CLIENT_SECRET: "",
    AUTH_MODE: "multiuser",
    AUTH_SESSION_TTL_MS: String(SESSION_TTL_MS),
    AUTH_TRANSACTION_TTL_MS: String(TRANSACTION_TTL_MS),
    ...overrides,
  });
}

async function spawnMain(dataDir, password, overrides = {}) {
  const port = await loopbackPort();
  const child = spawn(process.execPath, [path.join(ROOT, "server", "index.js"), `--port=${port}`], {
    cwd: ROOT,
    env: childEnvironment(dataDir, port, password, overrides),
    stdio: "ignore",
    windowsHide: true,
  });
  await new Promise((resolve, reject) => {
    child.once("spawn", resolve);
    child.once("error", reject);
  });

  let exitPromise;
  const exited = () => exitPromise ||= new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resolve({ code: child.exitCode, signal: child.signalCode });
    } else child.once("exit", (code, signal) => resolve({ code, signal }));
  });

  return {
    child,
    port,
    exited,
    async stop() {
      if (child.exitCode !== null || child.signalCode !== null) return;
      const exit = exited();
      child.kill("SIGTERM");
      let timer;
      const result = await Promise.race([
        exit,
        new Promise((resolve) => { timer = setTimeout(() => resolve(null), 5000); }),
      ]);
      clearTimeout(timer);
      if (!result) {
        if (process.platform === "win32") child.kill();
        else child.kill("SIGKILL");
        await exit;
      }
    },
  };
}

async function waitForPanel(instance, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    if (instance.child.exitCode !== null || instance.child.signalCode !== null) {
      throw new Error(`Panel exited before becoming ready (code ${instance.child.exitCode ?? "none"})`);
    }
    try {
      const response = await fetch(`http://127.0.0.1:${instance.port}/api/state`, {
        signal: AbortSignal.timeout(1000),
      });
      if (response.ok) {
        await response.arrayBuffer();
        return true;
      }
      lastError = new Error(`Panel readiness returned HTTP ${response.status}`);
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`Panel did not become ready: ${lastError?.name || "timeout"}`);
}

async function request(instance, pathname, { method = "GET", body, cookie } = {}) {
  const response = await fetch(`http://127.0.0.1:${instance.port}${pathname}`, {
    method,
    headers: {
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: "manual",
    signal: AbortSignal.timeout(5000),
  });
  const text = await response.text();
  return { response, data: text ? JSON.parse(text) : null };
}

function sessionCookie(response) {
  const value = response.headers.getSetCookie().find((item) => item.startsWith("gc_session="));
  assert.ok(value, "password login should issue a session cookie");
  return { cookie: value.split(";", 1)[0], header: value };
}

async function savedDraftFixture(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "gc-panel-startup-"));
  const initialPassword = `startup-initial-${randomUUID()}`;
  let instance;
  t.after(async () => {
    await instance?.stop();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  instance = await spawnMain(dataDir, initialPassword);
  await waitForPanel(instance);

  const initialConfig = await request(instance, "/api/auth/config");
  assert.equal(initialConfig.response.status, 200);
  assert.equal(initialConfig.data.passwordEnabled, true);
  assert.equal((await request(instance, "/api/auth/sso-settings")).response.status, 401);
  const login = await request(instance, "/api/auth/login", {
    method: "POST", body: { password: initialPassword },
  });
  assert.equal(login.response.status, 200);
  const { cookie } = sessionCookie(login.response);
  const save = await request(instance, "/api/auth/sso-settings", {
    method: "PUT", cookie, body: DRAFT,
  });
  assert.equal(save.response.status, 200);
  assert.equal(save.data.enabled, false);
  assert.equal(save.data.issuer, DRAFT.issuer);
  assert.equal(save.data.hasClientSecret, true);
  assert.equal(Object.hasOwn(save.data, "clientSecret"), false);
  assert.ok(fs.existsSync(path.join(dataDir, "sso-settings.json")));
  const encryptedFile = fs.readFileSync(path.join(dataDir, "sso-settings.json"), "utf8");
  assert.ok(!encryptedFile.includes(DRAFT.clientSecret));
  await instance.stop();

  return {
    dataDir,
    initialPassword,
    start: async (password = initialPassword, overrides = {}) => {
      instance = await spawnMain(dataDir, password, overrides);
      await waitForPanel(instance);
      return instance;
    },
    stop: async () => instance?.stop(),
  };
}

test("main serves full state in true anonymous mode", async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "gc-panel-anonymous-"));
  let instance;
  t.after(async () => {
    await instance?.stop();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  instance = await spawnMain(dataDir, "");

  await waitForPanel(instance);
  const { data: state } = await request(instance, "/api/state");
  assert.equal(state.meta.authRequired, false);
  assert.equal(state.meta.authed, true);
  assert.ok(Array.isArray(state.sites));
  assert.ok(Array.isArray(state.accounts));
  assert.ok(state.settings);
});

test("main normally reloads a saved disabled SSO draft with valid OIDC environment defaults", async (t) => {
  const saved = await savedDraftFixture(t);
  const password = `startup-normal-restart-${randomUUID()}`;
  const sessionTtlMs = 40 * 60 * 1000;
  const transactionTtlMs = 4 * 60 * 1000;
  const instance = await saved.start(password, {
    AUTH_SESSION_TTL_MS: String(sessionTtlMs),
    AUTH_TRANSACTION_TTL_MS: String(transactionTtlMs),
    OIDC_ENABLED: "false",
    PUBLIC_URL: "https://environment.panel.example.invalid",
    AUTH_MODE: "multiuser",
    OIDC_ISSUER: "https://environment.identity.example.invalid",
    OIDC_CLIENT_ID: "environment-client",
    OIDC_CLIENT_SECRET: "environment-client-secret",
    OIDC_ADMIN_SUBJECTS: "environment-admin",
  });

  const publicConfig = await request(instance, "/api/auth/config");
  assert.equal(publicConfig.response.status, 200);
  assert.equal(publicConfig.data.passwordEnabled, true);
  assert.equal(publicConfig.data.sso.enabled, false);
  const previousPassword = await request(instance, "/api/auth/login", {
    method: "POST", body: { password: saved.initialPassword },
  });
  assert.equal(previousPassword.response.status, 401);

  const login = await request(instance, "/api/auth/login", {
    method: "POST", body: { password },
  });
  assert.equal(login.response.status, 200);
  const { cookie, header } = sessionCookie(login.response);
  assert.ok(header.includes(`Max-Age=${sessionTtlMs / 1000}`));
  const settings = await request(instance, "/api/auth/sso-settings", { cookie });
  assert.equal(settings.response.status, 200);
  assert.equal(settings.data.enabled, false);
  assert.equal(settings.data.issuer, DRAFT.issuer);
  assert.equal(settings.data.clientId, DRAFT.clientId);
  assert.equal(settings.data.providerName, DRAFT.providerName);
  assert.equal(settings.data.hasClientSecret, true);
  assert.ok(!Object.hasOwn(settings.data, "clientSecret"));
  assert.ok(!JSON.stringify(settings.data).includes(DRAFT.clientSecret));
});

test("main starts with a saved disabled SSO draft despite an invalid legacy OIDC issuer", async (t) => {
  const saved = await savedDraftFixture(t);
  const password = `startup-restart-${randomUUID()}`;
  const sessionTtlMs = 45 * 60 * 1000;
  const transactionTtlMs = 3 * 60 * 1000;
  const instance = await saved.start(password, {
    AUTH_SESSION_TTL_MS: String(sessionTtlMs),
    AUTH_TRANSACTION_TTL_MS: String(transactionTtlMs),
    OIDC_ENABLED: "true",
    PUBLIC_URL: "https://old.panel.example.invalid",
    AUTH_MODE: "multiuser",
    OIDC_ISSUER: "not-a-valid-issuer",
    OIDC_CLIENT_ID: "old-environment-client",
    OIDC_CLIENT_SECRET: "old-environment-secret",
    OIDC_ADMIN_SUBJECTS: "old-environment-admin",
  });
  const publicConfig = await request(instance, "/api/auth/config");
  assert.equal(publicConfig.response.status, 200);
  assert.equal(publicConfig.data.passwordEnabled, true);
  assert.equal(publicConfig.data.sso.enabled, false);

  const login = await request(instance, "/api/auth/login", {
    method: "POST", body: { password },
  });
  assert.equal(login.response.status, 200);
  const { cookie, header } = sessionCookie(login.response);
  assert.ok(header.includes(`Max-Age=${sessionTtlMs / 1000}`));
  assert.ok(header.includes("HttpOnly"));
  const settings = await request(instance, "/api/auth/sso-settings", { cookie });
  assert.equal(settings.response.status, 200);
  assert.equal(settings.data.enabled, false);
  assert.equal(settings.data.issuer, DRAFT.issuer);
  assert.equal(settings.data.clientId, DRAFT.clientId);
  assert.equal(settings.data.hasClientSecret, true);
  assert.ok(!JSON.stringify(settings.data).includes(DRAFT.clientSecret));
});

test("main starts with a saved disabled SSO draft despite an invalid legacy OIDC_ENABLED", async (t) => {
  const saved = await savedDraftFixture(t);
  const password = `startup-restart-${randomUUID()}`;
  const instance = await saved.start(password, { OIDC_ENABLED: "invalid-legacy-value" });

  const publicConfig = await request(instance, "/api/auth/config");
  assert.equal(publicConfig.response.status, 200);
  assert.equal(publicConfig.data.passwordEnabled, true);
  assert.equal(publicConfig.data.sso.enabled, false);
  const previousPassword = await request(instance, "/api/auth/login", {
    method: "POST", body: { password: saved.initialPassword },
  });
  assert.equal(previousPassword.response.status, 401);
  const login = await request(instance, "/api/auth/login", {
    method: "POST", body: { password },
  });
  assert.equal(login.response.status, 200);
  const settings = await request(instance, "/api/auth/sso-settings", { cookie: sessionCookie(login.response).cookie });
  assert.equal(settings.response.status, 200);
  assert.equal(settings.data.enabled, false);
  assert.equal(settings.data.issuer, DRAFT.issuer);
});

test("saved SSO drafts keep session and transaction lifetimes environment-validated", async (t) => {
  for (const [name, variable] of [
    ["session", "AUTH_SESSION_TTL_MS"],
    ["transaction", "AUTH_TRANSACTION_TTL_MS"],
  ]) {
    await t.test(`${name} lifetime`, async (t) => {
      const saved = await savedDraftFixture(t);
      const instance = await spawnMain(saved.dataDir, `startup-invalid-${randomUUID()}`, { [variable]: "1" });
      t.after(() => instance.stop());
      let timer;
      try {
        const result = await Promise.race([
          instance.exited(),
          new Promise((resolve) => { timer = setTimeout(() => resolve(null), 5000); }),
        ]);
        assert.ok(result, `startup should reject an invalid ${name} TTL`);
        assert.equal(result.code, 1);
      } finally {
        clearTimeout(timer);
        await instance.stop();
      }
    });
  }
});
