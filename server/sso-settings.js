import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { authConfig } from "./config.js";

const FILE_NAME = "sso-settings.json";
const VERSION = 1;
const STORAGE_FIELDS = new Set([
  "enabled", "publicUrl", "issuer", "clientId", "clientSecret", "scope", "providerName",
  "mode", "adminSubjects", "adminRoleClaim", "adminRoleValues", "passwordEnabled",
]);
const loadedAuth = new WeakMap();

const READ_ONLY_FIELDS = new Set(["passwordConfigured", "canDisablePassword", "hasClientSecret"]);
const WRITABLE_FIELDS = new Set([
  "enabled", "publicUrl", "issuer", "clientId", "scope", "providerName", "mode",
  "adminSubjects", "adminRoleClaim", "adminRoleValues", "clientSecret", "passwordEnabled",
]);

function invalid(message) {
  const error = new Error(message);
  error.code = "SSO_SETTINGS_INVALID";
  error.status = 400;
  return error;
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function settingsFile(dataDir) {
  return path.join(dataDir, FILE_NAME);
}

function textValue(value, max, name) {
  if (typeof value !== "string" || value.length > max || /[\u0000-\u001f\u007f]/.test(value)) {
    throw invalid(`${name} 无效`);
  }
  return value;
}

// authConfig parses comma-separated lists. Never let a single JSON entry add another grant.
function listValue(value, name) {
  if (!Array.isArray(value) || value.length > 200 || value.some((item) =>
    typeof item !== "string" || !item.trim() || item.length > 512 || /[\u0000-\u001f\u007f,]/.test(item))) {
    throw invalid(`${name} 无效`);
  }
  return value.join(",");
}

function activeAuth(config) {
  return loadedAuth.get(config) || config.auth;
}

function fieldsFromAuth(auth) {
  if (!isPlainObject(auth?.oidc)) throw invalid("SSO 配置无效");
  const { publicUrl, mode, passwordEnabled, oidc } = auth;
  return { ...oidc, publicUrl, mode, passwordEnabled };
}

function mapAuthConfigError(error) {
  const text = String(error?.message || "");
  if (text.includes("AUTH_MODE")) return "访问模式无效";
  if (text.includes("HTTPS")) return "启用 SSO 需要 HTTPS 地址";
  if (text.includes("OIDC_CLIENT_SECRET") || text.includes("Enabled OIDC requires")) {
    return "启用 SSO 需要填写 Public URL、Issuer、Client ID 与 Client Secret";
  }
  if (text.includes("admin-only") || text.includes("administrator")) {
    return "admin-only 模式需要配置管理员 Subjects 或管理员角色";
  }
  if (text.includes("admin role")) return "管理员角色声明与角色值必须同时配置";
  if (text.includes("OIDC_SCOPE")) return "Scope 无效";
  if (text.includes("OIDC_PROVIDER_NAME")) return "提供方名称无效";
  if (text.includes("ADMIN_ROLE_CLAIM")) return "管理员角色声明无效";
  if (text.includes("OIDC_ADMIN_SUBJECTS")) return "管理员 Subjects 无效";
  if (text.includes("OIDC_ADMIN_ROLE_VALUES")) return "管理员角色值无效";
  if (text.includes("PUBLIC_URL")) return "Public URL 无效";
  if (text.includes("OIDC_ISSUER")) return "Issuer 地址无效";
  if (text.includes("credentials are invalid")) return "Client ID 或 Client Secret 无效";
  return "SSO 配置无效";
}

// Patches, persisted snapshots and save candidates all pass through the same validator.
function buildAuth(config, fields) {
  if (!isPlainObject(fields)) throw invalid("SSO 配置无效");
  if (typeof fields.enabled !== "boolean") throw invalid("启用 SSO 取值无效");
  if (typeof fields.passwordEnabled !== "boolean") throw invalid("密码登录取值无效");
  if (!["admin-only", "multiuser"].includes(fields.mode)) throw invalid("访问模式无效");
  if (fields.passwordEnabled && !config.adminPassword) throw invalid("未配置管理员密码，无法启用密码登录");
  if (!fields.passwordEnabled && !fields.enabled) throw invalid("至少保留一种登录方式");

  const env = {
    OIDC_ENABLED: fields.enabled,
    AUTH_MODE: fields.mode,
    PUBLIC_URL: textValue(fields.publicUrl, 2048, "Public URL"),
    OIDC_ISSUER: textValue(fields.issuer, 2048, "Issuer"),
    OIDC_CLIENT_ID: textValue(fields.clientId, 1024, "Client ID"),
    OIDC_CLIENT_SECRET: textValue(fields.clientSecret, 4096, "Client Secret"),
    OIDC_SCOPE: textValue(fields.scope, 1024, "Scope"),
    OIDC_PROVIDER_NAME: textValue(fields.providerName, 80, "提供方名称"),
    OIDC_ADMIN_SUBJECTS: listValue(fields.adminSubjects, "管理员 Subjects"),
    OIDC_ADMIN_ROLE_CLAIM: textValue(fields.adminRoleClaim, 128, "管理员角色声明"),
    OIDC_ADMIN_ROLE_VALUES: listValue(fields.adminRoleValues, "管理员角色值"),
    ADMIN_PASSWORD: fields.passwordEnabled ? config.adminPassword : "",
    AUTH_SESSION_TTL_MS: config.auth.sessionTtlMs,
    AUTH_TRANSACTION_TTL_MS: config.auth.transactionTtlMs,
  };
  try {
    const validated = authConfig(env, { validateInactive: true });
    validated.allowInsecureLocalTest = config.auth.allowInsecureLocalTest === true;
    return validated;
  } catch (error) {
    throw invalid(mapAuthConfigError(error));
  }
}

export function ssoSettingsExist(dataDir) {
  if (typeof dataDir !== "string" || !dataDir) return false;
  try {
    const stats = fs.lstatSync(settingsFile(dataDir));
    if (!stats.isFile()) throw invalid("SSO 配置无法解析");
    return true;
  } catch (error) {
    if (error?.code === "ENOENT") return false;
    if (error?.code === "SSO_SETTINGS_INVALID") throw error;
    throw invalid("无法读取 SSO 配置");
  }
}

export function buildSsoSettings(config, patch) {
  if (!isPlainObject(patch)) throw invalid("SSO 配置格式无效");
  const currentAuth = activeAuth(config);
  const current = currentAuth.oidc;
  const fields = {
    issuer: "", clientId: "", clientSecret: "", scope: "", providerName: "",
    adminSubjects: [], adminRoleClaim: "", adminRoleValues: [],
    ...fieldsFromAuth(currentAuth),
  };
  let providedSecret = "";
  for (const [key, value] of Object.entries(patch)) {
    if (READ_ONLY_FIELDS.has(key)) throw invalid("SSO 配置包含只读字段");
    if (!WRITABLE_FIELDS.has(key)) throw invalid("SSO 配置包含未知字段");
    if (value == null) continue;
    if (key === "clientSecret") providedSecret = textValue(value, 4096, "Client Secret").trim();
    else if (key === "publicUrl") fields[key] = textValue(value, 2048, "Public URL").trim();
    else fields[key] = value;
  }
  if (providedSecret) fields.clientSecret = providedSecret;
  const candidate = buildAuth(config, fields);
  if (current.clientSecret && !providedSecret
    && (candidate.oidc.issuer !== current.issuer || candidate.oidc.clientId !== current.clientId)) {
    throw invalid("修改 Issuer 或 Client ID 后需重新填写 Client Secret");
  }
  return candidate;
}

export function loadSsoSettings(config, box) {
  const dataDir = config?.dataDir;
  if (!dataDir || !ssoSettingsExist(dataDir)) {
    if (config && config.auth) loadedAuth.set(config, config.auth);
    return config?.auth;
  }

  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(settingsFile(dataDir), "utf8"));
  } catch {
    throw invalid("SSO 配置无法解析");
  }
  if (!isPlainObject(parsed) || parsed.version !== VERSION || !isPlainObject(parsed.auth)
    || Object.keys(parsed.auth).some((key) => !STORAGE_FIELDS.has(key))) {
    throw invalid("SSO 配置无法解析");
  }
  const stored = parsed.auth;
  if (typeof stored.clientSecret !== "string") throw invalid("SSO 配置无法解析");
  try {
    stored.clientSecret = box.open(stored.clientSecret);
  } catch {
    throw invalid("SSO 密钥无法解密");
  }
  if (stored.passwordEnabled === true && !config.adminPassword) stored.passwordEnabled = false;
  const auth = buildAuth(config, stored);
  loadedAuth.set(config, auth);
  return auth;
}

export function saveSsoSettings(config, box, candidate) {
  const dataDir = config?.dataDir;
  if (typeof dataDir !== "string" || !dataDir) throw invalid("SSO 配置无效");
  const auth = buildAuth(config, fieldsFromAuth(candidate));
  const stored = fieldsFromAuth(auth);
  stored.clientSecret = box.seal(stored.clientSecret);
  const payload = { version: VERSION, auth: stored };

  fs.mkdirSync(dataDir, { recursive: true });
  const file = settingsFile(dataDir);
  const temp = `${file}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`;
  const fd = fs.openSync(temp, "wx", 0o600);
  try {
    try {
      fs.writeFileSync(fd, `${JSON.stringify(payload, null, 2)}\n`);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(temp, file);
  } catch (error) {
    try { fs.unlinkSync(temp); } catch { /* preserve the original error */ }
    throw error;
  }
  // Some platforms do not support syncing the parent directory after rename.
  try {
    const dirFd = fs.openSync(dataDir, "r");
    try { fs.fsyncSync(dirFd); } finally { fs.closeSync(dirFd); }
  } catch { /* best effort */ }
  loadedAuth.set(config, auth);
  return auth;
}
