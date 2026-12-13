import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadConfig } from "../server/config.js";
import { SecretBox } from "../server/crypto.js";
import {
  buildSsoSettings,
  loadSsoSettings,
  saveSsoSettings,
  ssoSettingsExist,
} from "../server/sso-settings.js";

const SETTINGS = "sso-settings.json";

function baseEnv(dir, overrides = {}) {
  return {
    DATA_DIR: dir,
    ADMIN_PASSWORD: "admin-test-password",
    OIDC_ENABLED: "true",
    AUTH_MODE: "multiuser",
    PUBLIC_URL: "https://panel.example.invalid",
    OIDC_ISSUER: "https://identity.example.invalid",
    OIDC_CLIENT_ID: "synthetic-client",
    OIDC_CLIENT_SECRET: "synthetic-client-secret",
    OIDC_ADMIN_SUBJECTS: "admin-subject",
    ...overrides,
  };
}

function fixture(overrides = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gc-sso-settings-"));
  const env = baseEnv(dir, overrides);
  return { dir, env, config: loadConfig(env, []) };
}

function writeStored(dir, auth) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, SETTINGS), JSON.stringify({ version: 1, auth }));
}

test("settings presence and the environment fallback", () => {
  const { dir, config } = fixture();
  const box = SecretBox.load(dir);
  assert.equal(ssoSettingsExist(dir), false);
  assert.equal(ssoSettingsExist(""), false);
  assert.equal(ssoSettingsExist(path.join(dir, "missing")), false);
  assert.strictEqual(loadSsoSettings(config, box), config.auth);
});

test("the environment fallback is not persisted by reading it", () => {
  const { dir, config } = fixture();
  const box = SecretBox.load(dir);
  const before = structuredClone(config);
  const loaded = loadSsoSettings(config, box);
  assert.deepEqual(config, before);
  assert.equal(ssoSettingsExist(dir), false);
  buildSsoSettings(config, { providerName: "Read only" });
  assert.deepEqual(config, before);
  assert.equal(loaded.oidc.enabled, true);
});

test("a saved candidate round-trips through the encrypted settings file", () => {
  const { dir, env, config } = fixture();
  const box = SecretBox.load(dir);
  const candidate = buildSsoSettings(config, {
    publicUrl: "https://gateway.example.invalid/",
    issuer: "https://identity.example.invalid/",
    clientId: "synthetic-client",
    clientSecret: "synthetic-client-secret",
    providerName: "Example SSO",
    adminSubjects: ["admin-one", "admin-two"],
    enabled: true,
  });
  saveSsoSettings(config, box, candidate);
  assert.equal(ssoSettingsExist(dir), true);
  const file = path.join(dir, SETTINGS);
  const raw = fs.readFileSync(file, "utf8");
  assert.ok(!raw.includes("synthetic-client-secret"));
  assert.ok(!raw.includes("admin-test-password"));
  assert.match(raw, /enc:v1:/);
  assert.deepEqual(fs.readdirSync(dir).filter((name) => name.includes(".tmp")), []);
  if (process.platform !== "win32") assert.equal(fs.statSync(file).mode & 0o777, 0o600);

  const loaded = loadSsoSettings(loadConfig(env, []), box);
  assert.equal(loaded.publicUrl, "https://gateway.example.invalid");
  assert.equal(loaded.mode, "multiuser");
  assert.equal(loaded.passwordEnabled, true);
  assert.equal(loaded.oidc.enabled, true);
  assert.equal(loaded.oidc.issuer, "https://identity.example.invalid");
  assert.equal(loaded.oidc.clientId, "synthetic-client");
  assert.equal(loaded.oidc.clientSecret, "synthetic-client-secret");
  assert.equal(loaded.oidc.providerName, "Example SSO");
  assert.deepEqual(loaded.oidc.adminSubjects, ["admin-one", "admin-two"]);
});

test("admin-only SSO round-trips its role mapping and effective scope without subject grants", () => {
  const { dir, env, config } = fixture();
  const candidate = buildSsoSettings(config, {
    mode: "admin-only",
    adminSubjects: [],
    adminRoleClaim: "access.roles",
    adminRoleValues: ["panel-admin", "owner"],
    scope: "openid profile",
  });
  assert.equal(candidate.oidc.scope, "openid profile roles");
  saveSsoSettings(config, SecretBox.load(dir), candidate);

  const loaded = loadSsoSettings(loadConfig(env, []), SecretBox.load(dir));
  assert.equal(loaded.mode, "admin-only");
  assert.equal(loaded.oidc.enabled, true);
  assert.deepEqual(loaded.oidc.adminSubjects, []);
  assert.equal(loaded.oidc.adminRoleClaim, "access.roles");
  assert.deepEqual(loaded.oidc.adminRoleValues, ["panel-admin", "owner"]);
  assert.equal(loaded.oidc.scope, "openid profile roles");
});

test("a disabled password persists across restart while SSO stays available", () => {
  const { dir, env, config } = fixture();
  const box = SecretBox.load(dir);
  assert.equal(config.auth.passwordEnabled, true);
  const candidate = buildSsoSettings(config, { passwordEnabled: false });
  assert.equal(candidate.passwordEnabled, false);
  assert.equal(candidate.oidc.enabled, true);
  assert.equal(Object.hasOwn(candidate, "adminPassword"), false);
  saveSsoSettings(config, box, candidate);
  const loaded = loadSsoSettings(loadConfig(env, []), box);
  assert.equal(loaded.passwordEnabled, false);
  assert.equal(loaded.oidc.enabled, true);
});

test("password login cannot be enabled without an administrator password", () => {
  const { config } = fixture({ ADMIN_PASSWORD: "" });
  assert.equal(config.auth.passwordEnabled, false);
  assert.throws(() => buildSsoSettings(config, { passwordEnabled: true }), /密码/);
  const candidate = buildSsoSettings(config, { providerName: "No password" });
  assert.equal(candidate.passwordEnabled, false);
});

test("buildSsoSettings refuses read-only, unknown and mistyped patch fields", () => {
  const { config } = fixture();
  for (const field of ["passwordConfigured", "canDisablePassword", "hasClientSecret"]) {
    assert.throws(() => buildSsoSettings(config, { [field]: true }), /只读/);
  }
  assert.throws(() => buildSsoSettings(config, { mystery: true }), /未知/);
  assert.throws(() => buildSsoSettings(config, { enabled: "yes" }), /启用 SSO/);
  assert.throws(() => buildSsoSettings(config, { passwordEnabled: "no" }), /密码/);
  assert.throws(() => buildSsoSettings(config, { mode: "everyone" }), /访问模式/);
  assert.throws(() => buildSsoSettings(config, { adminSubjects: "admin" }), /管理员 Subjects/);
  assert.throws(() => buildSsoSettings(config, { adminSubjects: [1] }), /管理员 Subjects/);
  assert.throws(() => buildSsoSettings(config, { adminRoleValues: ["a,b"] }), /管理员角色值/);
  assert.throws(() => buildSsoSettings(config, { clientSecret: "x".repeat(4097) }), /Client Secret/);
  assert.throws(() => buildSsoSettings(config, null), /SSO/);
});

test("buildSsoSettings rejects explicit nulls rather than treating them as omitted fields", () => {
  const { config } = fixture();
  for (const field of [
    "enabled", "passwordEnabled", "publicUrl", "issuer", "clientId", "clientSecret", "scope",
    "providerName", "mode", "adminSubjects", "adminRoleClaim", "adminRoleValues",
  ]) {
    assert.throws(() => buildSsoSettings(config, { [field]: null }), { code: "SSO_SETTINGS_INVALID" }, field);
  }
  assert.throws(() => buildSsoSettings(config, { providerName: "Updated", unexpected: null }), /未知/);
});

test("enabled SSO requires HTTPS endpoints", () => {
  const { config } = fixture({ OIDC_ENABLED: "false" });
  assert.throws(() => buildSsoSettings(config, {
    enabled: true,
    publicUrl: "http://panel.example.invalid",
    issuer: "https://identity.example.invalid",
    clientId: "synthetic-client",
    clientSecret: "synthetic-client-secret",
  }), /HTTPS/);
  assert.throws(() => buildSsoSettings(config, {
    enabled: true,
    publicUrl: "https://gateway.example.invalid",
    issuer: "http://identity.example.invalid",
    clientId: "synthetic-client",
    clientSecret: "synthetic-client-secret",
  }), /HTTPS/);
});

test("an inactive saved config still validates supplied URLs", () => {
  const { config } = fixture({ OIDC_ENABLED: "false" });
  assert.throws(() => buildSsoSettings(config, { issuer: "not-a-url" }), /Issuer/);
  assert.throws(() => buildSsoSettings(config, { publicUrl: "ftp://panel.example.invalid" }), /Public URL/);
  const inactive = buildSsoSettings(config, { issuer: "https://identity.example.invalid" });
  assert.equal(inactive.oidc.enabled, false);
  assert.equal(inactive.oidc.issuer, "https://identity.example.invalid");
});

test("validation errors never echo the supplied values", () => {
  const { config } = fixture();
  const secret = "s3cr3t-".repeat(600);
  try {
    buildSsoSettings(config, { clientSecret: secret });
    assert.fail("oversized secret was accepted");
  } catch (error) {
    assert.match(error.message, /Client Secret/);
    assert.ok(!error.message.includes("s3cr3t"));
  }
});

test("changing the issuer or client id requires re-entering the client secret", () => {
  const { config } = fixture();
  assert.throws(() => buildSsoSettings(config, { issuer: "https://replacement.example.invalid" }), /Client Secret/);
  assert.throws(() => buildSsoSettings(config, { clientId: "replacement-client" }), /Client Secret/);
  const changed = buildSsoSettings(config, {
    issuer: "https://replacement.example.invalid", clientSecret: "synthetic-replacement",
  });
  assert.equal(changed.oidc.clientSecret, "synthetic-replacement");
  const kept = buildSsoSettings(config, { providerName: "Updated SSO" });
  assert.equal(kept.oidc.clientSecret, "synthetic-client-secret");
  const cleared = buildSsoSettings(config, { clientSecret: "" });
  assert.equal(cleared.oidc.clientSecret, "synthetic-client-secret");
  const whitespace = buildSsoSettings(config, { clientSecret: "   " });
  assert.equal(whitespace.oidc.clientSecret, "synthetic-client-secret");
});

test("buildSsoSettings keeps at least one login method", () => {
  const { config } = fixture();
  assert.throws(() => buildSsoSettings(config, { enabled: false, passwordEnabled: false }), /至少保留/);
});

test("loadSsoSettings fails closed on corrupt, undecryptable or incomplete settings", () => {
  const { dir, env, config } = fixture();
  const box = SecretBox.load(dir);
  const file = path.join(dir, SETTINGS);

  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, "{not json");
  assert.throws(() => loadSsoSettings(loadConfig(env, []), box), /SSO/);

  fs.writeFileSync(file, JSON.stringify({ version: 2, auth: {} }));
  assert.throws(() => loadSsoSettings(loadConfig(env, []), box), /SSO/);

  fs.writeFileSync(file, JSON.stringify({ version: 1, auth: { enabled: true, mode: "multiuser" } }));
  assert.throws(() => loadSsoSettings(loadConfig(env, []), box), /SSO/);

  saveSsoSettings(config, box, buildSsoSettings(config, {}));
  const other = new SecretBox(crypto.randomBytes(32));
  assert.throws(() => loadSsoSettings(loadConfig(env, []), other), /SSO/);
});

test("loadSsoSettings rejects null and unknown fields in an otherwise valid saved configuration", () => {
  const { dir, config } = fixture();
  const box = SecretBox.load(dir);
  saveSsoSettings(config, box, buildSsoSettings(config, {}));
  const { auth } = JSON.parse(fs.readFileSync(path.join(dir, SETTINGS), "utf8"));
  for (const [field, value] of Object.entries({
    passwordEnabled: null, clientSecret: null, scope: null, adminRoleValues: null, unexpected: true,
  })) {
    writeStored(dir, { ...auth, [field]: value });
    assert.throws(() => loadSsoSettings(config, box), { code: "SSO_SETTINGS_INVALID" }, field);
  }
});

test("session lifetimes come from configuration, not the saved settings", () => {
  const { dir, env, config } = fixture({ AUTH_SESSION_TTL_MS: "3600000", AUTH_TRANSACTION_TTL_MS: "120000" });
  const box = SecretBox.load(dir);
  saveSsoSettings(config, box, buildSsoSettings(config, { providerName: "TTL SSO" }));
  const loaded = loadSsoSettings(loadConfig(env, []), box);
  assert.equal(loaded.sessionTtlMs, 3600000);
  assert.equal(loaded.transactionTtlMs, 120000);
  const raw = fs.readFileSync(path.join(dir, SETTINGS), "utf8");
  assert.ok(!raw.includes("3600000"));
});

test("a rejected save leaves the previously stored settings untouched", () => {
  const { dir, config } = fixture();
  const box = SecretBox.load(dir);
  saveSsoSettings(config, box, buildSsoSettings(config, { providerName: "First SSO" }));
  const file = path.join(dir, SETTINGS);
  const before = fs.readFileSync(file, "utf8");
  const broken = { ...buildSsoSettings(config, {}), oidc: { ...buildSsoSettings(config, {}).oidc, enabled: false } };
  assert.throws(() => saveSsoSettings(config, box, { ...broken, passwordEnabled: false }), /至少保留/);
  assert.equal(fs.readFileSync(file, "utf8"), before);
  assert.equal(loadSsoSettings(config, box).oidc.providerName, "First SSO");
});

test("saveSsoSettings returns the validated effective auth for a hot swap", () => {
  const { dir, config } = fixture();
  const box = SecretBox.load(dir);
  const saved = saveSsoSettings(config, box, buildSsoSettings(config, { passwordEnabled: false }));
  assert.equal(saved.passwordEnabled, false);
  assert.equal(saved.oidc.enabled, true);
  assert.equal(saved.sessionTtlMs, config.auth.sessionTtlMs);
  assert.equal(saved.transactionTtlMs, config.auth.transactionTtlMs);
  assert.equal(saved.allowInsecureLocalTest, config.auth.allowInsecureLocalTest);
  assert.equal(config.auth.passwordEnabled, true);
  assert.equal(config.auth.oidc.clientSecret, "synthetic-client-secret");
});

test("persisted settings that remove every login method fail closed", () => {
  const { dir, env } = fixture();
  const box = SecretBox.load(dir);
  writeStored(dir, {
    enabled: false, publicUrl: "https://gateway.example.invalid", issuer: "https://identity.example.invalid",
    clientId: "synthetic-client", scope: "openid", providerName: "SSO", mode: "multiuser",
    adminSubjects: [], adminRoleClaim: "", adminRoleValues: [],
    passwordEnabled: false, clientSecret: "",
  });
  assert.throws(() => loadSsoSettings(loadConfig(env, []), box), /至少保留/);
});

test("a persisted password login is ignored when the environment has no administrator password", () => {
  const { dir } = fixture({ ADMIN_PASSWORD: "" });
  const box = SecretBox.load(dir);
  writeStored(dir, {
    enabled: true, publicUrl: "https://gateway.example.invalid", issuer: "https://identity.example.invalid",
    clientId: "synthetic-client", scope: "openid profile", providerName: "SSO", mode: "multiuser",
    adminSubjects: [], adminRoleClaim: "", adminRoleValues: [],
    passwordEnabled: true, clientSecret: box.seal("synthetic-client-secret"),
  });
  const env = baseEnv(dir, { ADMIN_PASSWORD: "" });
  const loaded = loadSsoSettings(loadConfig(env, []), box);
  assert.equal(loaded.passwordEnabled, false);
  assert.equal(loaded.oidc.enabled, true);
});
