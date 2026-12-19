import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { constantTimeEqual } from "./crypto.js";
import { SECRET_FIELDS } from "./store.js";

const VERSION = 1;
const FILE_NAME = "cluster.json";
const DEFAULT_HEARTBEAT_MS = 15000;
const MIN_HEARTBEAT_MS = 5000;
const MAX_HEARTBEAT_MS = 300000;
const MAX_BODY = 8 * 1024 * 1024;
const MAX_ACTIVITY = 200;
const MAX_PERIOD_KEYS = 8;
const TOMBSTONE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;
const PUSH_DEBOUNCE_MS = 150;
const DEFAULT_TIMEOUT_MS = 8000;
const SEEN_LIMIT = 2048;
const HKDF_SALT = "gateway-checkin-cluster-sync-v1";
const HKDF_INFO = "gateway-checkin-cluster-sync-v1";
const NODE_ID_PATTERN = /^[A-Za-z0-9_.-]{3,80}$/;
const NONCE_PATTERN = /^[0-9a-f]{16,64}$/i;
const MIN_CLUSTER_SECRET = 24;
const MAX_CLUSTER_SECRET = 1024;
const RATE_LIMIT_WINDOW_MS = 60 * 1000;
const RATE_LIMIT_MAX_FAILURES = 30;
const RATE_LIMIT_BACKOFF_MS = 150;
const SECRET_PREFIX = "enc:v1:";
const NOTIFICATION_SECRET_FIELDS = ["url", "headers", "botToken", "chatId", "deviceKey"];

/** Error shape shared with the HTTP routers without importing them. */
export class ClusterError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function boundedHeartbeatMs(value, fallback = DEFAULT_HEARTBEAT_MS) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < MIN_HEARTBEAT_MS || parsed > MAX_HEARTBEAT_MS) return fallback;
  return parsed;
}

/** Valid HTTP(S) node URL; rejects credentials, query, fragment and control characters. */
export function normalizeClusterUrl(value, { allowPath = true } = {}) {
  if (typeof value !== "string") throw new ClusterError(400, "INVALID_URL", "节点地址格式不正确");
  const raw = value.trim();
  if (!raw || raw.length > 2048 || /[\u0000-\u0020\u007f]/.test(raw)) {
    throw new ClusterError(400, "INVALID_URL", "节点地址格式不正确");
  }
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new ClusterError(400, "INVALID_URL", "节点地址格式不正确");
  }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new ClusterError(400, "INVALID_URL", "节点地址格式不正确");
  }
  if (!url.hostname) throw new ClusterError(400, "INVALID_URL", "节点地址格式不正确");
  const pathname = allowPath ? url.pathname.replace(/\/+$/, "") : "";
  return `${url.origin}${pathname}`;
}

function validName(value, max = 80) {
  return typeof value === "string" && value.trim().length > 0 && value.length <= max
    && !/[\u0000-\u001f\u007f]/.test(value);
}

function epoch(value) {
  return Date.parse(typeof value === "string" ? value : "") || 0;
}

/** Short digest of a plaintext secret: comparable across nodes, not reversible. */
function secretFingerprint(value) {
  if (typeof value !== "string" || !value) return "";
  return crypto.createHash("sha256").update(value, "utf8").digest("hex").slice(0, 32);
}

/** Strip prototype-polluting keys from untrusted inbound JSON before use. */
export function stripPrototypeKeys(value) {
  if (Array.isArray(value)) {
    for (const item of value) stripPrototypeKeys(item);
    return value;
  }
  if (!isPlainObject(value)) return value;
  for (const key of Object.keys(value)) {
    if (key === "__proto__" || key === "constructor" || key === "prototype") {
      delete value[key];
      continue;
    }
    stripPrototypeKeys(value[key]);
  }
  return value;
}

/** Manual cluster secrets must be strong, printable, and bounded. */
function validClusterSecret(value) {
  return typeof value === "string" && value.length >= MIN_CLUSTER_SECRET && value.length <= MAX_CLUSTER_SECRET
    && /[\u0021-\u007e]/.test(value) && !/[\u0000-\u0020\u007f]/.test(value);
}

function laterIso(left, right) {
  return epoch(right) > epoch(left) ? right : left;
}

function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (isPlainObject(value)) {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function deepEqual(a, b) {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    if (a.length !== b.length) return false;
    for (let index = 0; index < a.length; index += 1) if (!deepEqual(a[index], b[index])) return false;
    return true;
  }
  const left = Object.keys(a);
  const right = Object.keys(b);
  if (left.length !== right.length) return false;
  for (const key of left) {
    if (!Object.hasOwn(b, key) || !deepEqual(a[key], b[key])) return false;
  }
  return true;
}

function emptyTombstones() {
  return { sites: {}, accounts: {} };
}

function normalizeSettings(raw) {
  const input = isPlainObject(raw) ? raw : {};
  const { updatedAt, ...rest } = structuredClone(input);
  void updatedAt;
  const timezone = typeof rest.timezone === "string" && rest.timezone ? rest.timezone : "Asia/Shanghai";
  return { ...rest, timezone };
}

function settingsUpdatedAtOf(state) {
  if (typeof state?.syncMeta?.settingsUpdatedAt === "string" && state.syncMeta.settingsUpdatedAt) {
    return state.syncMeta.settingsUpdatedAt;
  }
  if (typeof state?.settings?.updatedAt === "string" && state.settings.updatedAt) {
    return state.settings.updatedAt;
  }
  return typeof state?.syncMeta?.updatedAt === "string" ? state.syncMeta.updatedAt : "";
}

function normalizeTombstones(raw) {
  const input = isPlainObject(raw) ? raw : {};
  return {
    sites: isPlainObject(input.sites) ? { ...input.sites } : {},
    accounts: isPlainObject(input.accounts) ? { ...input.accounts } : {},
  };
}

function normalizeFlatTombstones(raw) {
  const input = isPlainObject(raw) ? raw : {};
  const out = {};
  for (const [id, at] of Object.entries(input)) {
    if (typeof at === "string" && at) out[id] = at;
  }
  return out;
}

function pruneFlatTombstones(raw, now) {
  const map = normalizeFlatTombstones(raw);
  for (const [id, at] of Object.entries(map)) {
    const stamp = epoch(at);
    if (stamp && stamp < now - TOMBSTONE_TTL_MS) delete map[id];
  }
  return map;
}

function pruneTombstones(raw, now) {
  const tombstones = normalizeTombstones(raw);
  for (const kind of ["sites", "accounts"]) {
    for (const [id, at] of Object.entries(tombstones[kind])) {
      const stamp = epoch(at);
      if (stamp && stamp < now - TOMBSTONE_TTL_MS) delete tombstones[kind][id];
    }
  }
  return tombstones;
}

function normalizeFieldStampsMap(raw) {
  const source = isPlainObject(raw) ? raw : {};
  const out = {};
  // Sorted keys keep the digest stable when two nodes learned the same stamps
  // in a different order.
  for (const key of Object.keys(source).sort()) {
    const value = source[key];
    if (key.length <= 200 && typeof value === "string") out[key] = value;
  }
  return out;
}

function fieldStampsOf(entity) {
  return normalizeFieldStampsMap(entity?.fieldStamps);
}

function notificationStampsOf(state) {
  const fromMeta = isPlainObject(state?.syncMeta?.notificationFieldStamps)
    ? state.syncMeta.notificationFieldStamps : null;
  if (fromMeta && Object.keys(fromMeta).length) return normalizeFieldStampsMap(fromMeta);
  return normalizeFieldStampsMap(state?.notifications?.fieldStamps);
}

function notificationsUpdatedAtOf(state) {
  if (typeof state?.syncMeta?.notificationsUpdatedAt === "string" && state.syncMeta.notificationsUpdatedAt) {
    return state.syncMeta.notificationsUpdatedAt;
  }
  return typeof state?.notifications?.updatedAt === "string" ? state.notifications.updatedAt : "";
}

function cleanNotifications(raw) {
  if (!isPlainObject(raw)) return {};
  const { updatedAt, fieldStamps, ...rest } = structuredClone(raw);
  void updatedAt;
  void fieldStamps;
  return rest;
}

/**
 * Canonical form of an entity for digesting. Secrets arrive here already
 * decrypted by the sending node, so a fingerprint (not the value) is hashed:
 * two nodes agree on it without comparing ciphertexts sealed by other keys.
 */
function canonicalEntity(kind, item) {
  const secrets = isPlainObject(item.secrets) ? item.secrets : {};
  const fields = {
    id: item.id || "",
    updatedAt: item.updatedAt || "",
    updatedAtMs: epoch(item.updatedAt) || null,
    fieldStamps: fieldStampsOf(item),
    secrets: Object.fromEntries(Object.keys(secrets).sort()
      .map((field) => [field, secretFingerprint(secrets[field])])),
  };
  if (kind === "site") {
    Object.assign(fields, {
      gateway: item.gateway || "", baseUrl: item.baseUrl || "", name: item.name || "",
      info: item.info || {}, createdAt: item.createdAt || "",
    });
  } else {
    Object.assign(fields, {
      siteId: item.siteId || "", label: item.label || "", username: item.username || "",
      userId: item.userId || "", identity: item.identity ?? null, enabled: item.enabled !== false,
      schedule: item.schedule ?? null, createdAt: item.createdAt || "",
      needCode: item.needCode === true, needTurnstile: item.needTurnstile === true,
      turnstileKind: item.turnstileKind || "",
    });
  }
  return fields;
}

function byId(left, right) {
  return String(left.id || "").localeCompare(String(right.id || ""));
}

/**
 * Stable digest of the business state. Both nodes hash the same canonical
 * projection (decrypted secrets become fingerprints), so a rotated credential
 * or a deletion not yet merged still changes the digest and triggers a sync.
 * Volatile runtime fields (sessions, attention, last run) stay out of it.
 */
export function stateDigest(state) {
  const source = isPlainObject(state) ? state : {};
  const sites = (Array.isArray(source.sites) ? source.sites : [])
    .filter((item) => isPlainObject(item) && item.id).map((item) => canonicalEntity("site", item)).sort(byId);
  const accounts = (Array.isArray(source.accounts) ? source.accounts : [])
    .filter((item) => isPlainObject(item) && item.id).map((item) => canonicalEntity("account", item)).sort(byId);
  // Expired tombstones are dropped on both sides so a clock-skewed prune cannot
  // make two otherwise identical nodes look divergent.
  const tombstones = pruneTombstones(normalizeTombstones(source.tombstones), Date.now());
  const settingsContent = normalizeSettings(source.settings);
  const notifications = isPlainObject(source.notifications) ? source.notifications : {};
  const channels = {};
  for (const name of Object.keys(isPlainObject(notifications.channels) ? notifications.channels : {}).sort()) {
    const channel = notifications.channels[name];
    if (!isPlainObject(channel)) continue;
    channels[name] = {
      enabled: channel.enabled === true,
      serverUrl: name === "bark" ? channel.serverUrl || "" : undefined,
      secrets: Object.fromEntries(NOTIFICATION_SECRET_FIELDS.map((field) => [field, secretFingerprint(channel[field])])),
    };
  }
  const fieldStamps = notificationStampsOf(source);
  const meta = isPlainObject(source.clusterMeta) ? source.clusterMeta : {};
  // Peer membership is per-node by construction (each node lists the others),
  // so only the elected core participates in the cross-node digest.
  const clusterMeta = {
    coreNodeId: meta.coreNodeId || "",
    coreUpdatedAt: meta.coreUpdatedAt || "",
    coreUpdatedAtMs: epoch(meta.coreUpdatedAt) || null,
  };
  const digest = crypto.createHash("sha256");
  const put = (label, value) => {
    digest.update(label);
    digest.update("\n");
    digest.update(JSON.stringify(value));
    digest.update("\n");
  };
  put("sites", sites.map((item) => [item.id, item.updatedAt, item.name, item.baseUrl, item.gateway, stableStringify(item.info), stableStringify(item.fieldStamps)]));
  put("accounts", accounts.map((item) => [item.id, item.updatedAt, item.siteId, item.label, item.username, item.userId,
    item.enabled, stableStringify(item.schedule), stableStringify(item.secrets), stableStringify(item.fieldStamps)]));
  put("tombstones", { sites: stableStringify(tombstones.sites), accounts: stableStringify(tombstones.accounts) });
  // The settings timestamp is a sync artifact: compare the content instead.
  put("settings", settingsContent);
  put("core", [clusterMeta.coreNodeId, clusterMeta.coreUpdatedAt]);
  put("notifications", {
    events: notifications.events || {},
    channels,
    fieldStamps,
    dedup: notifications.dedup || {},
    daily: notifications.daily || {},
    sent: notifications.sent || {},
  });
  return digest.digest("hex");
}

/** Merge timestamp maps: later timestamp wins, equal timestamps keep the left entry. */
export function mergeTimestampMaps(leftRaw, rightRaw) {
  const left = isPlainObject(leftRaw) ? leftRaw : {};
  const right = isPlainObject(rightRaw) ? rightRaw : {};
  const out = {};
  for (const key of new Set([...Object.keys(left), ...Object.keys(right)])) {
    const a = typeof left[key] === "string" ? left[key] : "";
    const b = typeof right[key] === "string" ? right[key] : "";
    out[key] = !a ? b : !b ? a : (epoch(b) > epoch(a) ? b : a);
  }
  return out;
}

/** Pick the later of two core-node configs; ties fall back to a stable order. */
function pickCore(left, right) {
  const leftAt = epoch(left?.coreUpdatedAt);
  const rightAt = epoch(right?.coreUpdatedAt);
  if (rightAt > leftAt) return { coreNodeId: right.coreNodeId || "", coreUpdatedAt: right.coreUpdatedAt || "" };
  if (leftAt > rightAt) return { coreNodeId: left.coreNodeId || "", coreUpdatedAt: left.coreUpdatedAt || "" };
  const a = left?.coreNodeId || "";
  const b = right?.coreNodeId || "";
  return { coreNodeId: a && a < b ? a : (a ? a : b), coreUpdatedAt: left?.coreUpdatedAt || right?.coreUpdatedAt || "" };
}

/**
 * Merge two versions of one entity. Whole-object `updatedAt` decides the base
 * copy. When both sides changed different fields, the later entity's fields win;
 * per-field stamps then restore any field the other side stamped later.
 */
function mergeEntity(kind, left, right) {
  if (!left) return structuredClone(right);
  if (!right) return structuredClone(left);
  const leftAt = epoch(left.updatedAt);
  const rightAt = epoch(right.updatedAt);
  const base = rightAt > leftAt ? structuredClone(right) : structuredClone(left);
  if (leftAt === rightAt) return base;
  const older = rightAt > leftAt ? left : right;
  const olderStamps = fieldStampsOf(older);
  const baseStamps = fieldStampsOf(base);
  for (const [path, at] of Object.entries(olderStamps)) {
    if (epoch(at) <= epoch(baseStamps[path])) continue;
    applyFieldStamp(kind, base, path, older, at);
  }
  return base;
}

function applyFieldStamp(kind, target, path, source, at) {
  const parts = path.split(".");
  if (kind === "account" && parts[0] === "secrets" && parts.length === 2) {
    const field = parts[1];
    const value = source.secrets?.[field];
    target.secrets ||= {};
    if (value) target.secrets[field] = value;
    else delete target.secrets[field];
  } else {
    let node = target;
    for (let index = 0; index < parts.length - 1; index += 1) {
      const key = parts[index];
      if (!node[key] || typeof node[key] !== "object") node[key] = {};
      node = node[key];
    }
    let resolved = source;
    for (const part of parts) resolved = resolved === undefined || resolved === null ? undefined : resolved[part];
    node[parts[parts.length - 1]] = resolved === undefined ? null : structuredClone(resolved);
  }
  target.fieldStamps = { ...fieldStampsOf(target), [path]: at };
}

function mergeEntities(kind, localRaw, remoteRaw, tombsRaw) {
  const local = Array.isArray(localRaw) ? localRaw : [];
  const remote = Array.isArray(remoteRaw) ? remoteRaw : [];
  const tombs = isPlainObject(tombsRaw) ? tombsRaw : {};
  const localById = new Map();
  for (const item of local) if (isPlainObject(item) && typeof item.id === "string" && item.id) localById.set(item.id, item);
  const remoteById = new Map();
  for (const item of remote) if (isPlainObject(item) && typeof item.id === "string" && item.id) remoteById.set(item.id, item);
  const ids = [...new Set([...localById.keys(), ...remoteById.keys()])];
  const out = [];
  for (const id of ids) {
    const left = localById.get(id);
    const right = remoteById.get(id);
    const alive = mergeEntity(kind, left, right);
    if (!alive) continue;
    const tomb = typeof tombs[id] === "string" ? epoch(tombs[id]) : 0;
    if (tomb && tomb > Math.max(epoch(left?.updatedAt), epoch(right?.updatedAt))) continue;
    if (typeof alive.updatedAt !== "string") alive.updatedAt = "";
    out.push(alive);
  }
  return out.sort(byId);
}

function mergeActivities(localRaw, remoteRaw) {
  const byId = new Map();
  for (const item of [...(Array.isArray(localRaw) ? localRaw : []), ...(Array.isArray(remoteRaw) ? remoteRaw : [])]) {
    if (!isPlainObject(item) || typeof item.id !== "string") continue;
    const existing = byId.get(item.id);
    if (!existing) { byId.set(item.id, item); continue; }
    const existingAt = epoch(existing.at);
    const incomingAt = epoch(item.at);
    if (incomingAt > existingAt || (incomingAt === existingAt && stableStringify(item) < stableStringify(existing))) byId.set(item.id, item);
  }
  return [...byId.values()]
    .sort((a, b) => epoch(b.at) - epoch(a.at) || String(a.id).localeCompare(String(b.id)))
    .slice(0, MAX_ACTIVITY);
}

function mergeNotifications(localRaw, remoteRaw, localMeta = {}, remoteMeta = {}) {
  const left = isPlainObject(localRaw) ? localRaw : {};
  const right = isPlainObject(remoteRaw) ? remoteRaw : {};
  const leftAt = typeof localMeta.notificationsUpdatedAt === "string" && localMeta.notificationsUpdatedAt
    ? localMeta.notificationsUpdatedAt : (typeof left.updatedAt === "string" ? left.updatedAt : "");
  const rightAt = typeof remoteMeta.notificationsUpdatedAt === "string" && remoteMeta.notificationsUpdatedAt
    ? remoteMeta.notificationsUpdatedAt : (typeof right.updatedAt === "string" ? right.updatedAt : "");
  const rightNewer = epoch(rightAt) > epoch(leftAt);
  const leftStamps = normalizeFieldStampsMap(
    isPlainObject(localMeta.notificationFieldStamps) && Object.keys(localMeta.notificationFieldStamps).length
      ? localMeta.notificationFieldStamps : left.fieldStamps,
  );
  const rightStamps = normalizeFieldStampsMap(
    isPlainObject(remoteMeta.notificationFieldStamps) && Object.keys(remoteMeta.notificationFieldStamps).length
      ? remoteMeta.notificationFieldStamps : right.fieldStamps,
  );
  const mergedStamps = mergeTimestampMaps(leftStamps, rightStamps);
  // Keep the older merged stamps: a field wins when its own stamp is newer than the base.
  const base = rightNewer ? right : left;
  const other = rightNewer ? left : right;
  const baseStamps = rightNewer ? rightStamps : leftStamps;
  const otherStamps = rightNewer ? leftStamps : rightStamps;
  const channels = {};
  const names = new Set([...Object.keys(base.channels || {}), ...Object.keys(other.channels || {})]);
  for (const name of names) {
    const chosen = isPlainObject(base.channels?.[name]) ? structuredClone(base.channels[name]) : {};
    const fallback = isPlainObject(other.channels?.[name]) ? other.channels[name] : {};
    const fields = new Set([...Object.keys(chosen), ...Object.keys(fallback)]);
    const result = {};
    for (const field of fields) {
      const leafPath = `channels.${name}.${field}`;
      const otherAt = epoch(otherStamps[leafPath]);
      const baseAt = epoch(baseStamps[leafPath]);
      if (otherAt > baseAt) result[field] = structuredClone(fallback[field]);
      else result[field] = chosen[field] !== undefined ? structuredClone(chosen[field]) : structuredClone(fallback[field]);
    }
    channels[name] = result;
  }
  const events = {};
  const eventNames = new Set([...Object.keys(base.events || {}), ...Object.keys(other.events || {})]);
  for (const name of eventNames) {
    const leafPath = `events.${name}`;
    const otherAt = epoch(otherStamps[leafPath]);
    const baseAt = epoch(baseStamps[leafPath]);
    if (otherAt > baseAt && other.events && other.events[name] !== undefined) events[name] = other.events[name];
    else events[name] = base.events?.[name] !== undefined ? base.events[name] : other.events?.[name];
  }
  const receipts = {};
  for (const kind of ["dedup", "sent"]) {
    const out = {};
    for (const source of [left[kind] || {}, right[kind] || {}]) {
      for (const [key, value] of Object.entries(source)) {
        if (typeof value === "number") out[key] = out[key] === undefined ? value : Math.max(out[key], value);
        else if (out[key] === undefined) out[key] = value;
      }
    }
    receipts[kind] = out;
  }
  const daily = {};
  for (const source of [left.daily || {}, right.daily || {}]) {
    for (const [date, records] of Object.entries(source)) {
      if (!isPlainObject(records)) continue;
      const target = daily[date] ||= {};
      for (const [accountId, record] of Object.entries(records)) {
        if (!isPlainObject(record)) continue;
        const current = target[accountId];
        if (!current || epoch(record.at) > epoch(current.at)
          || (epoch(record.at) === epoch(current.at) && stableStringify(record) < stableStringify(current))) {
          target[accountId] = { ...record };
        }
      }
    }
  }
  const dates = [...new Set(Object.keys(daily).concat(Object.keys(receipts.sent).map((key) => key.split(":")[1])))]
    .filter(Boolean).sort().slice(-MAX_PERIOD_KEYS);
  for (const date of Object.keys(daily)) if (!dates.includes(date)) delete daily[date];
  for (const key of Object.keys(receipts.sent)) if (!dates.includes(key.split(":")[1])) delete receipts.sent[key];
  return {
    notifications: { channels, events, ...receipts, daily },
    updatedAt: laterIso(leftAt, rightAt),
    fieldStamps: mergedStamps,
  };
}

function mergePeers(localRaw, remoteRaw, tombstones, selfNodeId) {
  const left = Array.isArray(localRaw) ? localRaw : [];
  const right = Array.isArray(remoteRaw) ? remoteRaw : [];
  const merged = new Map();
  for (const peer of [...left, ...right]) {
    if (!isPlainObject(peer) || !NODE_ID_PATTERN.test(String(peer.nodeId || ""))) continue;
    if (peer.nodeId === selfNodeId) continue;
    const tomb = epoch(tombstones?.[peer.nodeId]);
    if (tomb && tomb >= epoch(peer.addedAt)) continue;
    const existing = merged.get(peer.nodeId);
    if (!existing || epoch(peer.addedAt) > epoch(existing.addedAt)) merged.set(peer.nodeId, { ...peer });
  }
  return [...merged.values()].sort((a, b) => String(a.nodeId).localeCompare(String(b.nodeId)));
}

/**
 * Deterministic LWW merge. Every conflict resolves by timestamp, and equal
 * timestamps keep the left entry, so a single push round-trips and all nodes
 * converge without a coordinator.
 */
export function mergeState(localRaw, remoteRaw, { selfNodeId = "", now = Date.now() } = {}) {
  const left = isPlainObject(localRaw) ? localRaw : {};
  const right = isPlainObject(remoteRaw) ? remoteRaw : {};
  const leftMeta = isPlainObject(left.syncMeta) ? left.syncMeta : {};
  const rightMeta = isPlainObject(right.syncMeta) ? right.syncMeta : {};
  const tombstones = pruneTombstones({
    sites: mergeTimestampMaps(left.tombstones?.sites, right.tombstones?.sites),
    accounts: mergeTimestampMaps(left.tombstones?.accounts, right.tombstones?.accounts),
  }, now);
  const settingsLeft = normalizeSettings(left.settings);
  const settingsRight = normalizeSettings(right.settings);
  const settingsLeftAt = settingsUpdatedAtOf(left);
  const settingsRightAt = settingsUpdatedAtOf(right);
  const settings = epoch(settingsRightAt) > epoch(settingsLeftAt) ? settingsRight : settingsLeft;
  const settingsUpdatedAt = laterIso(settingsLeftAt, settingsRightAt);
  const leftCluster = isPlainObject(left.clusterMeta) ? left.clusterMeta : {};
  const rightCluster = isPlainObject(right.clusterMeta) ? right.clusterMeta : {};
  const peerTombstones = pruneFlatTombstones(mergeTimestampMaps(leftCluster.peerTombstones, rightCluster.peerTombstones), now);
  const core = pickCore(leftCluster, rightCluster);
  const peers = mergePeers(leftCluster.peers, rightCluster.peers, peerTombstones, selfNodeId);
  const mergedNotifications = mergeNotifications(
    left.notifications,
    right.notifications,
    { notificationsUpdatedAt: notificationsUpdatedAtOf(left), notificationFieldStamps: notificationStampsOf(left) },
    { notificationsUpdatedAt: notificationsUpdatedAtOf(right), notificationFieldStamps: notificationStampsOf(right) },
  );
  return {
    version: VERSION,
    settings,
    sites: mergeEntities("site", left.sites, right.sites, tombstones.sites),
    accounts: mergeEntities("account", left.accounts, right.accounts, tombstones.accounts),
    activity: mergeActivities(left.activity, right.activity),
    notifications: mergedNotifications.notifications,
    tombstones,
    syncMeta: {
      updatedAt: laterIso(leftMeta.updatedAt || "", rightMeta.updatedAt || ""),
      settingsUpdatedAt,
      notificationsUpdatedAt: mergedNotifications.updatedAt,
      notificationFieldStamps: mergedNotifications.fieldStamps,
    },
    clusterMeta: {
      coreNodeId: core.coreNodeId,
      coreUpdatedAt: core.coreUpdatedAt,
      peers,
      peerTombstones,
    },
  };
}

function syncStateOf(state) {
  const source = isPlainObject(state) ? state : {};
  const syncMeta = isPlainObject(source.syncMeta) ? source.syncMeta : {};
  return {
    settings: normalizeSettings(source.settings),
    sites: Array.isArray(source.sites) ? source.sites : [],
    accounts: Array.isArray(source.accounts) ? source.accounts : [],
    activity: Array.isArray(source.activity) ? source.activity : [],
    notifications: cleanNotifications(source.notifications),
    tombstones: normalizeTombstones(source.tombstones),
    syncMeta: {
      updatedAt: typeof syncMeta.updatedAt === "string" ? syncMeta.updatedAt : "",
      settingsUpdatedAt: settingsUpdatedAtOf(source),
      notificationsUpdatedAt: notificationsUpdatedAtOf(source),
      notificationFieldStamps: notificationStampsOf(source),
    },
    clusterMeta: {
      coreNodeId: source.clusterMeta?.coreNodeId || "",
      coreUpdatedAt: source.clusterMeta?.coreUpdatedAt || "",
      peers: Array.isArray(source.clusterMeta?.peers) ? source.clusterMeta.peers : [],
      peerTombstones: normalizeFlatTombstones(source.clusterMeta?.peerTombstones),
    },
  };
}

function isSealed(value) {
  return typeof value === "string" && value.startsWith(SECRET_PREFIX);
}

/**
 * Coordinates local-first multi-node sync: every node keeps its own DATA_DIR
 * and secret.key, exchanges only cluster-key encrypted payloads signed with
 * HMAC-SHA256, and converges through deterministic LWW merges.
 */
export class ClusterService {
  constructor({ store, box, config = {}, fetchImpl = globalThis.fetch, log = console, engine = null, notifications = null }) {
    this.store = store;
    this.box = box;
    this.config = config;
    this.fetchImpl = fetchImpl;
    this.log = log;
    this.engine = engine;
    this.notifications = notifications;
    this.file = path.join(store.dataDir, FILE_NAME);
    this.env = {
      nodeId: config.clusterNodeId || "",
      nodeName: config.clusterNodeName || "",
      selfUrl: config.clusterSelfUrl || "",
      secret: config.clusterSecret || "",
      heartbeatIntervalMs: config.clusterHeartbeatMs,
    };
    this.doc = this.#read();
    this.peerState = new Map();
    this.seen = new Map();
    this.timers = new Set();
    this.pushTimer = null;
    this.heartbeatTimer = null;
    this.started = false;
    this.closed = false;
    this.pushing = null;
    this.heartbeating = null;
    this.activeWork = new Set();
    this.unsubscribe = null;
    if (this.env.selfUrl) {
      try { this.doc.selfUrl = normalizeClusterUrl(this.env.selfUrl, { allowPath: true }); } catch { /* keep the stored URL */ }
    }
    this.lastSyncAt = "";
    this.lastSyncError = "";
    this.authFailures = new Map();
    this.#syncSettings();
    if (typeof store.onCommit === "function") {
      this.unsubscribe = store.onCommit((meta) => this.#handleLocalCommit(meta));
    }
  }

  // -------------------------------------------------------------------------
  // Persistent cluster document
  // -------------------------------------------------------------------------

  #defaultDoc() {
    const hostname = globalThis.process?.env?.HOSTNAME || "";
    return {
      version: VERSION,
      enabled: false,
      nodeId: NODE_ID_PATTERN.test(this.env.nodeId) ? this.env.nodeId : `node_${crypto.randomBytes(6).toString("hex")}`,
      nodeName: validName(this.env.nodeName) ? this.env.nodeName : (hostname || "gateway-checkin"),
      selfUrl: "",
      heartbeatIntervalMs: boundedHeartbeatMs(this.env.heartbeatIntervalMs, DEFAULT_HEARTBEAT_MS),
      secret: "",
      coreNodeId: "",
      coreUpdatedAt: "",
      peers: [],
      peerTombstones: {},
    };
  }

  #read() {
    const defaults = this.#defaultDoc();
    if (!fs.existsSync(this.file)) {
      if (this.env.secret) defaults.secret = this.box.seal(this.env.secret);
      return defaults;
    }
    let document;
    try {
      document = JSON.parse(fs.readFileSync(this.file, "utf8"));
    } catch {
      throw new ClusterError(500, "CLUSTER_CONFIG_INVALID", "集群配置文件无法解析");
    }
    if (!isPlainObject(document)) {
      if (this.env.secret) defaults.secret = this.box.seal(this.env.secret);
      return defaults;
    }
    const nodeId = typeof document.nodeId === "string" && NODE_ID_PATTERN.test(document.nodeId)
      ? document.nodeId : defaults.nodeId;
    let secret = typeof document.secret === "string" && isSealed(document.secret) ? document.secret : "";
    if (!secret && this.env.secret) secret = this.box.seal(this.env.secret);
    const peers = (Array.isArray(document.peers) ? document.peers : [])
      .filter((peer) => isPlainObject(peer) && NODE_ID_PATTERN.test(String(peer.nodeId || "")) && typeof peer.url === "string")
      .map((peer) => ({
        nodeId: peer.nodeId,
        name: validName(peer.name) ? peer.name : String(peer.nodeId),
        url: peer.url,
        enabled: peer.enabled !== false,
        addedAt: typeof peer.addedAt === "string" ? peer.addedAt : "",
      }));
    return {
      version: VERSION,
      enabled: document.enabled === true,
      nodeId,
      nodeName: validName(document.nodeName) ? document.nodeName
        : (validName(this.env.nodeName) ? this.env.nodeName : defaults.nodeName),
      selfUrl: typeof document.selfUrl === "string" ? document.selfUrl : "",
      heartbeatIntervalMs: boundedHeartbeatMs(document.heartbeatIntervalMs,
        boundedHeartbeatMs(this.env.heartbeatIntervalMs, DEFAULT_HEARTBEAT_MS)),
      secret,
      coreNodeId: typeof document.coreNodeId === "string" ? document.coreNodeId : "",
      coreUpdatedAt: typeof document.coreUpdatedAt === "string" ? document.coreUpdatedAt : "",
      peers,
      peerTombstones: isPlainObject(document.peerTombstones) ? { ...document.peerTombstones } : {},
    };
  }

  #saveDoc() {
    fs.mkdirSync(this.store.dataDir, { recursive: true });
    const temp = `${this.file}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`;
    const payload = { ...this.doc, version: VERSION };
    const fd = fs.openSync(temp, "wx", 0o600);
    try {
      try {
        fs.writeFileSync(fd, `${JSON.stringify(payload, null, 2)}\n`);
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      fs.renameSync(temp, this.file);
    } catch (error) {
      try { fs.unlinkSync(temp); } catch { /* preserve the original error */ }
      throw error;
    }
  }

  /** Decrypted shared cluster secret; never leaves this process except in the join handshake. */
  secretValue() {
    if (!this.doc.secret) return "";
    try {
      return this.box.open(this.doc.secret) || "";
    } catch {
      return "";
    }
  }

  #hasSecret() {
    return Boolean(this.secretValue());
  }

  #syncSettings() {
    const meta = this.store.state.clusterMeta ||= {
      coreNodeId: "", coreUpdatedAt: "", peers: [], peerTombstones: {},
    };
    meta.coreNodeId = this.doc.coreNodeId || "";
    meta.coreUpdatedAt = this.doc.coreUpdatedAt || "";
    meta.peers = structuredClone(this.doc.peers);
    meta.peerTombstones = { ...this.doc.peerTombstones };
  }

  // -------------------------------------------------------------------------
  // Roles and views
  // -------------------------------------------------------------------------

  role() {
    if (!this.doc.enabled || !this.doc.peers.length || !this.#hasSecret()) return "standalone";
    if (!this.doc.coreNodeId || this.doc.coreNodeId === this.doc.nodeId) return "core";
    return "standby";
  }

  isCheckinCore() {
    return this.role() !== "standby";
  }

  #peerState(nodeId) {
    let state = this.peerState.get(nodeId);
    if (!state) {
      state = {
        status: "unknown", latencyMs: null, lastSeenAt: null, lastHeartbeatAt: null, lastSyncAt: null,
        synced: false, siteCount: 0, accountCount: 0, version: "", lastError: "",
      };
      this.peerState.set(nodeId, state);
    }
    return state;
  }

  #peerView(peer) {
    const state = this.#peerState(peer.nodeId);
    return {
      nodeId: peer.nodeId, name: peer.name, url: peer.url, enabled: peer.enabled, addedAt: peer.addedAt,
      isCore: peer.nodeId === this.doc.coreNodeId,
      status: state.status, latencyMs: state.latencyMs, lastSeenAt: state.lastSeenAt,
      lastHeartbeatAt: state.lastHeartbeatAt, lastSyncAt: state.lastSyncAt,
      synced: state.synced, siteCount: state.siteCount, accountCount: state.accountCount,
      version: state.version, lastError: state.lastError,
    };
  }

  view() {
    const peers = this.doc.peers.map((peer) => this.#peerView(peer));
    const corePeer = this.doc.coreNodeId && this.doc.coreNodeId !== this.doc.nodeId
      ? this.doc.peers.find((peer) => peer.nodeId === this.doc.coreNodeId) || null : null;
    return {
      enabled: this.doc.enabled,
      nodeId: this.doc.nodeId,
      nodeName: this.doc.nodeName,
      selfUrl: this.doc.selfUrl,
      heartbeatIntervalMs: this.doc.heartbeatIntervalMs,
      hasSecret: this.#hasSecret(),
      role: this.role(),
      isCheckinCore: this.isCheckinCore(),
      coreNodeId: this.doc.coreNodeId || "",
      coreNodeName: corePeer?.name || "",
      coreUpdatedAt: this.doc.coreUpdatedAt || "",
      peers,
      peerCount: peers.length,
      onlinePeerCount: peers.filter((peer) => peer.status === "online").length,
      stateDigest: this.digest(),
      lastSyncAt: this.lastSyncAt || null,
      lastSyncError: this.lastSyncError || "",
      siteCount: this.store.sites.length,
      accountCount: this.store.accounts.length,
    };
  }

  #recordSyncSuccess() {
    this.lastSyncAt = new Date().toISOString();
    this.lastSyncError = "";
  }

  #recordSyncFailure(error) {
    this.lastSyncError = error?.message || String(error || "");
  }

  /** Compact metadata; the router only attaches it for authenticated callers. */
  meta() {
    const view = this.view();
    return {
      enabled: view.enabled, nodeId: view.nodeId, nodeName: view.nodeName, role: view.role,
      coreNodeId: view.coreNodeId, coreNodeName: view.coreNodeName,
      peerCount: view.peerCount, onlinePeerCount: view.onlinePeerCount, canManageCluster: true,
    };
  }

  // -------------------------------------------------------------------------
  // Security: HMAC request signing + payload encryption
  // -------------------------------------------------------------------------

  syncKey() {
    const secret = this.secretValue();
    if (!secret) throw new ClusterError(403, "CLUSTER_SECRET_MISSING", "集群尚未设置共享密钥");
    return Buffer.from(crypto.hkdfSync("sha256", Buffer.from(secret, "utf8"), HKDF_SALT, HKDF_INFO, 32));
  }

  #signingPayload(method, pathname, timestampText, nonce, digest) {
    return `${method.toUpperCase()}\n${pathname}\n${timestampText}\n${nonce}\n${digest}`;
  }

  signHeaders(method, pathname, bodyText, timestamp = Date.now()) {
    const secret = this.secretValue();
    const timestampText = String(timestamp);
    const nonce = crypto.randomBytes(16).toString("hex");
    const digest = crypto.createHash("sha256").update(bodyText || "").digest("hex");
    const payload = this.#signingPayload(method, pathname, timestampText, nonce, digest);
    return {
      "X-Cluster-Node-Id": this.doc.nodeId,
      "X-Cluster-Timestamp": timestampText,
      "X-Cluster-Nonce": nonce,
      "X-Cluster-Signature": crypto.createHmac("sha256", secret).update(payload).digest("hex"),
    };
  }

  /** Verify an inbound node request. Browser cookies never grant access here. */
  verifySignature(headers, method, pathname, rawBody, { now = Date.now(), windowMs = MAX_CLOCK_SKEW_MS } = {}) {
    const read = (name) => {
      const value = headers[name] ?? headers[name.toLowerCase()];
      return Array.isArray(value) ? value[0] : String(value ?? "");
    };
    const nodeId = read("x-cluster-node-id");
    const timestampText = read("x-cluster-timestamp");
    const nonce = read("x-cluster-nonce");
    const signature = read("x-cluster-signature");
    if (!nodeId || !timestampText || !nonce || !signature) return { ok: false, nodeId, reason: "missing" };
    if (!NODE_ID_PATTERN.test(nodeId)) return { ok: false, nodeId, reason: "node" };
    if (!timestampText.length || !/^\d{10,16}$/.test(timestampText)) return { ok: false, nodeId, reason: "timestamp" };
    if (!NONCE_PATTERN.test(nonce)) return { ok: false, nodeId, reason: "nonce" };
    const timestamp = Number(timestampText);
    if (!Number.isFinite(timestamp) || Math.abs(now - timestamp) > windowMs) return { ok: false, nodeId, reason: "stale" };
    const secret = this.secretValue();
    if (!secret) return { ok: false, nodeId, reason: "disabled" };
    const digest = crypto.createHash("sha256").update(rawBody || Buffer.alloc(0)).digest("hex");
    const payload = this.#signingPayload(method, pathname, timestampText, nonce, digest);
    const expected = crypto.createHmac("sha256", secret).update(payload).digest("hex");
    if (!constantTimeEqual(expected, signature)) return { ok: false, nodeId, reason: "signature" };
    const seenKey = `${nodeId}\n${nonce}`;
    if (this.seen.has(seenKey) && now - this.seen.get(seenKey) < windowMs) {
      return { ok: false, nodeId, reason: "replay" };
    }
    this.seen.set(seenKey, now);
    if (this.seen.size > SEEN_LIMIT) {
      for (const [key, at] of this.seen) if (now - at >= windowMs) this.seen.delete(key);
    }
    return { ok: true, nodeId };
  }

  /**
   * Sliding-window limiter for failed internal authentication per source IP.
   * Failures stay recorded for the window so sustained brute force is slowed.
   */
  isRateLimited(ip, now = Date.now()) {
    const entry = this.authFailures.get(String(ip || "unknown"));
    if (!entry) return false;
    if (now - entry.firstAt >= RATE_LIMIT_WINDOW_MS) {
      this.authFailures.delete(String(ip || "unknown"));
      return false;
    }
    return entry.count > RATE_LIMIT_MAX_FAILURES;
  }

  async recordAuthFailure(ip, now = Date.now()) {
    const key = String(ip || "unknown");
    const entry = this.authFailures.get(key);
    if (!entry || now - entry.firstAt >= RATE_LIMIT_WINDOW_MS) {
      this.authFailures.set(key, { firstAt: now, count: 1 });
    } else {
      entry.count += 1;
    }
    if (this.authFailures.size > SEEN_LIMIT) {
      for (const [existing, record] of this.authFailures) {
        if (now - record.firstAt >= RATE_LIMIT_WINDOW_MS) this.authFailures.delete(existing);
      }
    }
    await new Promise((resolve) => setTimeout(resolve, RATE_LIMIT_BACKOFF_MS));
  }

  #aadFor(nodeId) {
    return Buffer.from(`${nodeId}:${HKDF_INFO}`, "utf8");
  }

  #encryptPayload(payload, senderNodeId) {
    const key = this.syncKey();
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
    cipher.setAAD(this.#aadFor(senderNodeId));
    const body = Buffer.concat([cipher.update(JSON.stringify(payload), "utf8"), cipher.final()]);
    return { v: 1, iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64"), data: body.toString("base64") };
  }

  #decryptPayload(envelope, expectedNodeId) {
    if (!isPlainObject(envelope) || envelope.v !== 1 || typeof envelope.iv !== "string"
      || typeof envelope.tag !== "string" || typeof envelope.data !== "string") {
      throw new ClusterError(400, "INVALID_SYNC_PAYLOAD", "同步载荷格式不正确");
    }
    const key = this.syncKey();
    try {
      const iv = Buffer.from(envelope.iv, "base64");
      const tag = Buffer.from(envelope.tag, "base64");
      const data = Buffer.from(envelope.data, "base64");
      if (iv.length !== 12 || tag.length !== 16) throw new Error("bad envelope");
      const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
      decipher.setAuthTag(tag);
      decipher.setAAD(this.#aadFor(expectedNodeId));
      return JSON.parse(Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8"));
    } catch (error) {
      if (error instanceof ClusterError) throw error;
      throw new ClusterError(400, "SYNC_DECRYPT_FAILED", "同步载荷无法解密");
    }
  }

  #openSecret(value) {
    if (!isSealed(value)) return "";
    try { return this.box.open(value) || ""; } catch { return ""; }
  }

  /** Decrypt this node's sealed state for transport, leaving the local Store untouched. */
  #plainForSync(state) {
    const snapshot = structuredClone(syncStateOf(state));
    snapshot.accounts = snapshot.accounts.map((account) => {
      if (!isPlainObject(account)) return account;
      const secrets = {};
      for (const field of SECRET_FIELDS) {
        const value = this.#openSecret(account.secrets?.[field]);
        if (value) secrets[field] = value;
      }
      return { ...account, secrets };
    });
    if (isPlainObject(snapshot.notifications.channels)) {
      for (const channel of Object.values(snapshot.notifications.channels)) {
        if (!isPlainObject(channel)) continue;
        for (const field of NOTIFICATION_SECRET_FIELDS) {
          if (isSealed(channel[field])) channel[field] = this.#openSecret(channel[field]);
        }
      }
    }
    return snapshot;
  }

  /** Re-seal a received plaintext snapshot with this node's own SecretBox. */
  #sealedFromSync(payload) {
    const snapshot = structuredClone(payload);
    snapshot.accounts = (Array.isArray(snapshot.accounts) ? snapshot.accounts : []).map((account) => {
      if (!isPlainObject(account)) return account;
      const plain = isPlainObject(account.secrets) ? account.secrets : {};
      const sealed = {};
      for (const field of SECRET_FIELDS) {
        const value = plain[field];
        if (typeof value === "string" && value && !isSealed(value)) sealed[field] = this.box.seal(value);
      }
      return { ...account, secrets: sealed };
    });
    if (isPlainObject(snapshot.notifications.channels)) {
      for (const channel of Object.values(snapshot.notifications.channels)) {
        if (!isPlainObject(channel)) continue;
        for (const field of NOTIFICATION_SECRET_FIELDS) {
          const value = channel[field];
          if (typeof value === "string" && value && !isSealed(value)) channel[field] = this.box.seal(value);
        }
      }
    }
    return snapshot;
  }

  /**
   * Outbound envelope. Transport plaintext carries decrypted secrets and is
   * sealed with the HKDF-derived cluster key; the returned digest is computed
   * over the *local* (sealed) state so both sides agree on a value that does
   * not depend on their different secret.key material.
   */
  #syncEnvelope() {
    const plain = this.#plainForSync(this.store.state);
    plain.clusterMeta = {
      coreNodeId: this.doc.coreNodeId || "",
      coreUpdatedAt: this.doc.coreUpdatedAt || "",
      peers: structuredClone(this.doc.peers),
      peerTombstones: { ...this.doc.peerTombstones },
    };
    return {
      nodeId: this.doc.nodeId,
      nodeName: this.doc.nodeName,
      role: this.role(),
      digest: this.digest(),
      state: this.#encryptPayload(plain, this.doc.nodeId),
    };
  }

  /** Decrypt an inbound envelope, binding AAD to the authenticated sender identity. */
  #openSyncEnvelope(envelope, senderNodeId) {
    return this.#sealedFromSync(this.#decryptPayload(envelope.state, senderNodeId));
  }

  /** Business digest of this node's live state, including current core-node config. */
  digest(state = null) {
    const source = state || this.store.state;
    return stateDigest({
      ...this.#plainForSync(source),
      clusterMeta: {
        coreNodeId: this.doc.coreNodeId || "",
        coreUpdatedAt: this.doc.coreUpdatedAt || "",
      },
    });
  }

  // -------------------------------------------------------------------------
  // Internal HTTP handlers (signature already verified by the router)
  // -------------------------------------------------------------------------

  requireEnabled() {
    if (!this.doc.enabled || !this.#hasSecret()) {
      throw new ClusterError(403, "CLUSTER_DISABLED", "集群未启用或未设置共享密钥");
    }
  }

  async handleJoin(body, nodeId) {
    this.requireEnabled();
    if (!NODE_ID_PATTERN.test(String(nodeId || "")) || nodeId === this.doc.nodeId) {
      throw new ClusterError(400, "INVALID_NODE", "节点身份不正确");
    }
    if (!isPlainObject(body) || !NODE_ID_PATTERN.test(String(body.nodeId || "")) || body.nodeId === this.doc.nodeId) {
      throw new ClusterError(400, "INVALID_NODE", "节点身份不正确");
    }
    if (body.nodeId !== nodeId) {
      throw new ClusterError(403, "NODE_IDENTITY_MISMATCH", "请求体节点身份与签名不一致");
    }
    const url = normalizeClusterUrl(body.url || "", { allowPath: true });
    const rawName = body.name ?? body.nodeName;
    if (rawName !== undefined && rawName !== null && !validName(rawName)) {
      throw new ClusterError(400, "INVALID_NODE", "节点名称不正确");
    }
    const incomingNodeId = body.nodeId;
    const existing = this.doc.peers.find((peer) => peer.nodeId === incomingNodeId);
    const peer = {
      nodeId: incomingNodeId,
      name: existing?.name || (validName(rawName) ? rawName.trim() : incomingNodeId),
      url,
      enabled: true,
      addedAt: existing?.addedAt || new Date().toISOString(),
    };
    delete this.doc.peerTombstones[incomingNodeId];
    this.doc.peers = [...this.doc.peers.filter((item) => item.nodeId !== incomingNodeId), peer];
    this.#saveDoc();
    this.#syncSettings();
    this.#peerState(peer.nodeId);
    let merged = false;
    try {
      if (isPlainObject(body.state)) {
        merged = await this.#mergeRemote(this.#openSyncEnvelope(body, incomingNodeId));
      }
      this.#recordSyncSuccess();
    } catch (error) {
      this.#recordSyncFailure(error);
      throw error;
    }
    return {
      nodeId: this.doc.nodeId, nodeName: this.doc.nodeName, role: this.role(),
      coreNodeId: this.doc.coreNodeId || "", coreUpdatedAt: this.doc.coreUpdatedAt || "",
      digest: this.digest(), merged, state: this.#syncEnvelope(),
    };
  }

  #requireBoundPeer(nodeId) {
    const peer = this.doc.peers.find((item) => item.nodeId === nodeId && item.enabled !== false);
    if (!peer) throw new ClusterError(403, "PEER_UNKNOWN", "节点尚未绑定或已停用");
    return peer;
  }

  handleHeartbeat(body, nodeId) {
    this.requireEnabled();
    const peer = this.#requireBoundPeer(nodeId);
    if (isPlainObject(body)) {
      if (body.nodeId !== undefined && body.nodeId !== nodeId) {
        throw new ClusterError(403, "NODE_IDENTITY_MISMATCH", "请求体节点身份与签名不一致");
      }
      const incomingName = body.name ?? body.nodeName;
      if (validName(incomingName) && incomingName.trim() !== peer.name) {
        peer.name = incomingName.trim();
        this.#saveDoc();
        this.#syncSettings();
      }
    }
    const state = this.#peerState(peer.nodeId);
    state.status = "online";
    state.lastSeenAt = new Date().toISOString();
    state.lastError = "";
    const view = this.view();
    return {
      nodeId: this.doc.nodeId, nodeName: this.doc.nodeName, role: view.role,
      coreNodeId: this.doc.coreNodeId || "", coreUpdatedAt: this.doc.coreUpdatedAt || "",
      digest: this.digest(), siteCount: this.store.sites.length,
      accountCount: this.store.accounts.length, version: this.config.version || "",
    };
  }

  handleSnapshot(nodeId) {
    this.requireEnabled();
    this.#requireBoundPeer(nodeId);
    return { nodeId: this.doc.nodeId, digest: this.digest(), state: this.#syncEnvelope() };
  }

  async handlePush(envelope, nodeId) {
    this.requireEnabled();
    this.#requireBoundPeer(nodeId);
    if (!isPlainObject(envelope)) throw new ClusterError(400, "INVALID_REQUEST", "同步载荷格式不正确");
    if (envelope.nodeId !== undefined && envelope.nodeId !== nodeId) {
      throw new ClusterError(403, "NODE_IDENTITY_MISMATCH", "请求体节点身份与签名不一致");
    }
    const remoteDigest = typeof envelope?.digest === "string" ? envelope.digest : "";
    let merged;
    try {
      merged = await this.#mergeRemote(this.#openSyncEnvelope(envelope, nodeId));
      this.#recordSyncSuccess();
    } catch (error) {
      this.#recordSyncFailure(error);
      throw error;
    }
    const digest = this.digest();
    return {
      nodeId: this.doc.nodeId, role: this.role(),
      coreNodeId: this.doc.coreNodeId || "", coreUpdatedAt: this.doc.coreUpdatedAt || "",
      digest, converged: digest === remoteDigest, merged,
    };
  }

  async handleExecuteCheckin(body, nodeId) {
    this.requireEnabled();
    this.#requireBoundPeer(nodeId);
    if (this.role() === "standby") throw new ClusterError(409, "NOT_CHECKIN_CORE", "当前节点不是签到核心机");
    if (!this.engine) throw new ClusterError(503, "ENGINE_UNAVAILABLE", "签到引擎不可用");
    if (!isPlainObject(body)) throw new ClusterError(400, "INVALID_REQUEST", "请求格式不正确");
    const kind = body.kind === "all" ? "all" : body.kind === "single" ? "single" : "";
    if (!kind) throw new ClusterError(400, "INVALID_REQUEST", "签到类型不正确");
    const turnstile = typeof body.turnstile === "string" ? body.turnstile : "";
    if (turnstile.length > 4096 || /[\u0000-\u001f\u007f]/.test(turnstile)) {
      throw new ClusterError(400, "INVALID_REQUEST", "人机验证结果格式不正确");
    }
    if (kind === "single") {
      const accountId = typeof body.accountId === "string" ? body.accountId : "";
      const account = accountId ? this.store.account(accountId) : null;
      if (!account) throw new ClusterError(404, "NOT_FOUND", "账号不存在");
      const updated = await this.engine.checkin(account.id, "manual", { turnstile });
      await this.store.save();
      return { account: this.engine.view(updated), serverNow: new Date().toISOString() };
    }
    const batch = this.engine.checkinAll();
    await this.store.save();
    return { batch, serverNow: new Date().toISOString() };
  }

  // -------------------------------------------------------------------------
  // State application (serialized through the Store write queue)
  // -------------------------------------------------------------------------

  async #mergeRemote(remoteSnapshot) {
    const current = this.store.state;
    const local = {
      ...syncStateOf(current),
      clusterMeta: {
        coreNodeId: this.doc.coreNodeId || "",
        coreUpdatedAt: this.doc.coreUpdatedAt || "",
        peers: structuredClone(this.doc.peers),
        peerTombstones: { ...this.doc.peerTombstones },
      },
    };
    const merged = mergeState(local, remoteSnapshot, { selfNodeId: this.doc.nodeId, now: Date.now() });
    this.#applyClusterMeta(merged.clusterMeta);
    const next = {
      ...current,
      settings: merged.settings,
      sites: merged.sites,
      accounts: merged.accounts,
      activity: merged.activity,
      notifications: merged.notifications,
      tombstones: merged.tombstones,
      syncMeta: {
        ...(current.syncMeta || {}),
        ...merged.syncMeta,
        updatedAt: merged.syncMeta.updatedAt || (current.syncMeta?.updatedAt || ""),
      },
      clusterMeta: {
        coreNodeId: this.doc.coreNodeId || "",
        coreUpdatedAt: this.doc.coreUpdatedAt || "",
        peers: structuredClone(this.doc.peers),
        peerTombstones: { ...this.doc.peerTombstones },
      },
    };
    if (deepEqual(syncStateOf(current), syncStateOf(next))) return false;
    await this.store.applySyncedState(next);
    return true;
  }

  #applyClusterMeta(meta) {
    let changed = false;
    if (epoch(meta.coreUpdatedAt) > epoch(this.doc.coreUpdatedAt)) {
      this.doc.coreNodeId = typeof meta.coreNodeId === "string" ? meta.coreNodeId : "";
      this.doc.coreUpdatedAt = typeof meta.coreUpdatedAt === "string" ? meta.coreUpdatedAt : "";
      changed = true;
    }
    // Merge removals first so a re-added peer can clear its own stale tombstone.
    const tombstones = mergeTimestampMaps(this.doc.peerTombstones, meta.peerTombstones);
    if (!deepEqual(tombstones, this.doc.peerTombstones)) {
      this.doc.peerTombstones = tombstones;
      changed = true;
    }
    for (const incoming of Array.isArray(meta.peers) ? meta.peers : []) {
      if (!isPlainObject(incoming) || !NODE_ID_PATTERN.test(String(incoming.nodeId || ""))) continue;
      if (incoming.nodeId === this.doc.nodeId) continue;
      const tomb = epoch(this.doc.peerTombstones[incoming.nodeId]);
      if (tomb && tomb >= epoch(incoming.addedAt)) continue;
      if (this.doc.peers.some((peer) => peer.nodeId === incoming.nodeId)) continue;
      let url;
      try { url = normalizeClusterUrl(incoming.url, { allowPath: true }); } catch { continue; }
      this.doc.peers.push({
        nodeId: incoming.nodeId,
        name: validName(incoming.name) ? incoming.name : incoming.nodeId,
        url, enabled: incoming.enabled !== false,
        addedAt: typeof incoming.addedAt === "string" ? incoming.addedAt : new Date().toISOString(),
      });
      this.#peerState(incoming.nodeId);
      changed = true;
    }
    // A tombstone older than the current binding no longer removes the peer.
    const kept = this.doc.peers.filter((peer) => {
      const tomb = epoch(this.doc.peerTombstones[peer.nodeId]);
      if (!tomb || tomb <= epoch(peer.addedAt)) return true;
      this.peerState.delete(peer.nodeId);
      changed = true;
      return false;
    });
    if (kept.length !== this.doc.peers.length) this.doc.peers = kept;
    if (changed) this.#saveDoc();
    this.#syncSettings();
  }

  // -------------------------------------------------------------------------
  // Outbound transport
  // -------------------------------------------------------------------------

  async #request(peer, method, pathname, body, { timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
    const url = `${peer.url}${pathname}`;
    const bodyText = body === undefined ? "" : JSON.stringify(body);
    const headers = { Accept: "application/json", ...(body === undefined ? {} : { "Content-Type": "application/json" }) };
    Object.assign(headers, this.signHeaders(method, pathname, bodyText));
    let response;
    try {
      response = await this.fetchImpl(url, {
        method, headers, body: body === undefined ? undefined : bodyText,
        redirect: "manual", signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      const timeout = error?.name === "TimeoutError" || error?.name === "AbortError";
      throw new ClusterError(503, timeout ? "PEER_TIMEOUT" : "PEER_UNREACHABLE", timeout ? "请求节点超时" : "无法连接节点");
    }
    const text = await response.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = null; }
    // Redirects leak signed headers to whatever the peer points at next.
    if (response.status >= 300 && response.status < 400) {
      throw new ClusterError(502, "PEER_REDIRECT_FORBIDDEN", "对端节点返回重定向，已拒绝跟随");
    }
    if (response.status === 401 || response.status === 403) {
      throw new ClusterError(502, "CLUSTER_AUTH_FAILED", data?.error?.message || "集群认证失败");
    }
    if (response.status < 200 || response.status >= 300) {
      throw new ClusterError(response.status, data?.error?.code || "PEER_ERROR", data?.error?.message || `节点返回 HTTP ${response.status}`);
    }
    return data;
  }

  // -------------------------------------------------------------------------
  // Push, heartbeat, reconciliation
  // -------------------------------------------------------------------------

  #handleLocalCommit(meta) {
    // A write that changed nothing must not wake the network.
    if (meta?.changed === false) return;
    if (!this.doc.enabled || !this.#hasSecret() || !this.doc.peers.some((peer) => peer.enabled)) return;
    this.schedulePush();
  }

  schedulePush(delayMs = PUSH_DEBOUNCE_MS) {
    if (this.closed || this.pushTimer) return;
    this.pushTimer = setTimeout(() => {
      this.timers.delete(this.pushTimer);
      this.pushTimer = null;
      void this.pushNow().catch((error) => this.log.warn?.(`[cluster] push: ${error.message}`));
    }, Math.max(0, delayMs));
    this.pushTimer.unref?.();
    this.timers.add(this.pushTimer);
  }

  #track(work) {
    const pending = Promise.resolve().then(work);
    this.activeWork.add(pending);
    pending.then(() => this.activeWork.delete(pending), () => this.activeWork.delete(pending));
    return pending;
  }

  pushNow() {
    if (!this.doc.enabled || !this.#hasSecret()) return Promise.resolve([]);
    if (this.pushing) return this.pushing;
    const run = this.#track(async () => {
      const envelope = this.#syncEnvelope();
      return Promise.all(this.doc.peers.filter((peer) => peer.enabled).map(async (peer) => {
        const state = this.#peerState(peer.nodeId);
        try {
          const reply = await this.#request(peer, "POST", "/api/cluster/internal/push", envelope, {
            timeoutMs: Math.max(DEFAULT_TIMEOUT_MS, this.doc.heartbeatIntervalMs * 2),
          });
          this.#absorbCore(reply);
          const now = new Date().toISOString();
          state.status = "online";
          state.lastSeenAt = now;
          state.lastSyncAt = now;
          state.lastError = "";
          state.siteCount = this.store.sites.length;
          state.accountCount = this.store.accounts.length;
          state.synced = typeof reply?.digest === "string" && reply.digest === this.digest();
          if (state.synced) this.#recordSyncSuccess();
          else {
            void this.#pullFrom(peer).catch((error) => {
              state.lastError = error.message;
              state.synced = false;
            });
          }
          return { nodeId: peer.nodeId, ok: true, synced: state.synced, digest: reply?.digest || "",
            converged: reply?.converged === true, role: reply?.role || "" };
        } catch (error) {
          state.status = "offline";
          state.synced = false;
          state.lastError = error.message;
          this.#recordSyncFailure(error);
          return { nodeId: peer.nodeId, ok: false, code: error.code || "PEER_ERROR", message: error.message };
        }
      }));
    });
    const tracked = run.finally(() => { if (this.pushing === tracked) this.pushing = null; });
    this.pushing = tracked;
    return tracked;
  }

  async #pullFrom(peer, { pushBack = true } = {}) {
    const state = this.#peerState(peer.nodeId);
    try {
      const reply = await this.#request(peer, "GET", "/api/cluster/internal/snapshot", undefined, {
        timeoutMs: Math.max(DEFAULT_TIMEOUT_MS, this.doc.heartbeatIntervalMs * 2),
      });
      if (!isPlainObject(reply) || !isPlainObject(reply.state)) {
        throw new ClusterError(502, "INVALID_SNAPSHOT", "节点快照格式不正确");
      }
      const merged = await this.#mergeRemote(this.#openSyncEnvelope(reply.state, peer.nodeId));
      const now = new Date().toISOString();
      const currentDigest = this.digest();
      state.status = "online";
      state.lastSeenAt = now;
      state.lastSyncAt = now;
      state.lastError = "";
      state.siteCount = this.store.sites.length;
      state.accountCount = this.store.accounts.length;
      state.synced = typeof reply.digest === "string" && reply.digest === currentDigest;
      if (state.synced) this.#recordSyncSuccess();
      if (pushBack && typeof reply.digest === "string" && reply.digest !== currentDigest) {
        try {
          const answer = await this.#request(peer, "POST", "/api/cluster/internal/push", this.#syncEnvelope(), {
            timeoutMs: Math.max(DEFAULT_TIMEOUT_MS, this.doc.heartbeatIntervalMs * 2),
          });
          this.#absorbCore(answer);
          state.synced = typeof answer?.digest === "string" && answer.digest === this.digest();
          if (state.synced) {
            state.lastSyncAt = new Date().toISOString();
            this.#recordSyncSuccess();
          }
        } catch (error) { this.#recordSyncFailure(error); /* the next heartbeat retries */ }
      }
      return { nodeId: peer.nodeId, ok: true, synced: state.synced, merged, digest: reply.digest || "" };
    } catch (error) {
      state.status = "offline";
      state.synced = false;
      state.lastError = error.message;
      this.#recordSyncFailure(error);
      throw error;
    }
  }

  #absorbCore(reply) {
    if (!isPlainObject(reply)) return;
    if (epoch(reply.coreUpdatedAt) > epoch(this.doc.coreUpdatedAt)) {
      this.doc.coreNodeId = typeof reply.coreNodeId === "string" ? reply.coreNodeId : "";
      this.doc.coreUpdatedAt = reply.coreUpdatedAt;
      this.#saveDoc();
      this.#syncSettings();
    }
  }

  heartbeat() {
    if (!this.doc.enabled || !this.#hasSecret()) return Promise.resolve([]);
    if (this.heartbeating) return this.heartbeating;
    const run = this.#track(async () => Promise.all(this.doc.peers.filter((peer) => peer.enabled).map(async (peer) => {
      const state = this.#peerState(peer.nodeId);
      const previous = state.status;
      const startedAt = Date.now();
      state.lastHeartbeatAt = new Date().toISOString();
      try {
        const reply = await this.#request(peer, "POST", "/api/cluster/internal/heartbeat", {
          nodeId: this.doc.nodeId, nodeName: this.doc.nodeName, url: this.doc.selfUrl,
        }, { timeoutMs: Math.max(2000, Math.min(DEFAULT_TIMEOUT_MS, this.doc.heartbeatIntervalMs)) });
        state.latencyMs = Date.now() - startedAt;
        state.status = "online";
        state.lastSeenAt = new Date().toISOString();
        state.lastError = "";
        state.siteCount = Number(reply?.siteCount) || 0;
        state.accountCount = Number(reply?.accountCount) || 0;
        state.version = typeof reply?.version === "string" ? reply.version : "";
        this.#absorbCore(reply);
        const remoteDigest = typeof reply?.digest === "string" ? reply.digest : "";
        state.synced = Boolean(remoteDigest) && remoteDigest === this.digest();
        if (state.synced) this.#recordSyncSuccess();
        if ((remoteDigest && remoteDigest !== this.digest()) || previous === "offline") {
          // Fetch anything missed while offline, merge, then push our own changes back.
          const pulled = await this.#pullFrom(peer, { pushBack: false }).catch((error) => {
            this.#recordSyncFailure(error);
            return null;
          });
          if (pulled) {
            const after = this.digest();
            const needsPush = previous === "offline" || remoteDigest !== after || pulled.digest !== after;
            if (needsPush) {
              const answer = await this.#request(peer, "POST", "/api/cluster/internal/push", this.#syncEnvelope(), {
                timeoutMs: Math.max(DEFAULT_TIMEOUT_MS, this.doc.heartbeatIntervalMs * 2),
              }).catch((error) => {
                this.#recordSyncFailure(error);
                return null;
              });
              if (answer) this.#absorbCore(answer);
              if (typeof answer?.digest === "string") {
                state.synced = answer.digest === this.digest();
                if (state.synced) {
                  state.lastSyncAt = new Date().toISOString();
                  this.#recordSyncSuccess();
                }
              } else {
                state.synced = false;
              }
            } else {
              state.synced = true;
              state.lastSyncAt = new Date().toISOString();
              this.#recordSyncSuccess();
            }
          }
        }
        return { nodeId: peer.nodeId, ok: true, status: state.status, latencyMs: state.latencyMs, synced: state.synced };
      } catch (error) {
        state.latencyMs = Date.now() - startedAt;
        state.status = "offline";
        state.synced = false;
        state.lastError = error.message;
        this.#recordSyncFailure(error);
        return { nodeId: peer.nodeId, ok: false, status: "offline", code: error.code || "PEER_ERROR", message: error.message };
      }
    })));
    const tracked = run.finally(() => { if (this.heartbeating === tracked) this.heartbeating = null; });
    this.heartbeating = tracked;
    return tracked;
  }

  /** Force a full bidirectional sync across every enabled peer. */
  async syncAll() {
    return Promise.all(this.doc.peers.filter((peer) => peer.enabled).map(async (peer) => {
      try {
        const pulled = await this.#pullFrom(peer, { pushBack: false });
        const state = this.#peerState(peer.nodeId);
        let answer = null;
        let failure = null;
        try {
          answer = await this.#request(peer, "POST", "/api/cluster/internal/push", this.#syncEnvelope(), {
            timeoutMs: Math.max(DEFAULT_TIMEOUT_MS, this.doc.heartbeatIntervalMs * 2),
          });
        } catch (error) {
          failure = error;
        }
        if (failure) {
          state.lastError = failure.message;
          this.#recordSyncFailure(failure);
          return { nodeId: peer.nodeId, ok: false, synced: false, merged: pulled.merged,
            code: failure.code || "PEER_ERROR", message: failure.message };
        }
        this.#absorbCore(answer);
        state.synced = typeof answer?.digest === "string" && answer.digest === this.digest();
        state.lastSyncAt = new Date().toISOString();
        state.status = "online";
        state.lastSeenAt = state.lastSyncAt;
        state.lastError = "";
        this.#recordSyncSuccess();
        return { nodeId: peer.nodeId, ok: true, synced: state.synced, merged: pulled.merged };
      } catch (error) {
        const state = this.#peerState(peer.nodeId);
        state.status = "offline";
        state.synced = false;
        state.lastError = error.message;
        this.#recordSyncFailure(error);
        return { nodeId: peer.nodeId, ok: false, code: error.code || "PEER_ERROR", message: error.message };
      }
    }));
  }

  // -------------------------------------------------------------------------
  // Lifecycle
  // -------------------------------------------------------------------------

  start() {
    if (this.started || this.closed) return;
    this.started = true;
    this.#armHeartbeat();
    if (this.doc.enabled && this.#hasSecret() && this.doc.peers.some((peer) => peer.enabled)) {
      this.schedulePush(0);
    }
  }

  #armHeartbeat() {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.timers.delete(this.heartbeatTimer);
    }
    this.heartbeatTimer = setInterval(() => {
      void this.heartbeat().catch((error) => this.log.warn?.(`[cluster] heartbeat: ${error.message}`));
    }, boundedHeartbeatMs(this.doc.heartbeatIntervalMs, DEFAULT_HEARTBEAT_MS));
    this.heartbeatTimer.unref?.();
    this.timers.add(this.heartbeatTimer);
  }

  async stop() {
    this.started = false;
    for (const timer of this.timers) { clearTimeout(timer); clearInterval(timer); }
    this.timers.clear();
    this.pushTimer = null;
    this.heartbeatTimer = null;
    if (this.pushing) await this.pushing.catch(() => {});
    if (this.heartbeating) await this.heartbeating.catch(() => {});
    await Promise.allSettled([...this.activeWork]);
  }

  async close() {
    if (this.closed) return;
    await this.stop();
    this.closed = true;
    if (this.unsubscribe) { this.unsubscribe(); this.unsubscribe = null; }
  }

  // -------------------------------------------------------------------------
  // Admin operations
  // -------------------------------------------------------------------------

  async update(patch) {
    if (!isPlainObject(patch)) throw new ClusterError(400, "BAD_REQUEST", "请求格式不正确");
    const next = { ...this.doc };
    let generatedSecret = "";
    if (patch.enabled !== undefined) {
      if (typeof patch.enabled !== "boolean") throw new ClusterError(400, "BAD_REQUEST", "启用状态格式不正确");
      next.enabled = patch.enabled;
    }
    if (patch.nodeName !== undefined) {
      if (!validName(patch.nodeName)) throw new ClusterError(400, "BAD_REQUEST", "节点名称格式不正确");
      next.nodeName = patch.nodeName.trim();
    }
    if (patch.selfUrl !== undefined) {
      if (typeof patch.selfUrl !== "string") throw new ClusterError(400, "BAD_REQUEST", "节点地址格式不正确");
      next.selfUrl = patch.selfUrl.trim() ? normalizeClusterUrl(patch.selfUrl, { allowPath: true }) : "";
    }
    if (patch.heartbeatIntervalMs !== undefined) {
      const value = Number(patch.heartbeatIntervalMs);
      if (!Number.isInteger(value) || value < MIN_HEARTBEAT_MS || value > MAX_HEARTBEAT_MS) {
        throw new ClusterError(400, "BAD_REQUEST", `心跳间隔需在 ${MIN_HEARTBEAT_MS}–${MAX_HEARTBEAT_MS} 毫秒之间`);
      }
      next.heartbeatIntervalMs = value;
    }
    if (patch.generateSecret === true) {
      generatedSecret = crypto.randomBytes(32).toString("base64url");
      next.secret = this.box.seal(generatedSecret);
    } else if (patch.clusterSecret !== undefined && patch.clusterSecret !== "") {
      if (!validClusterSecret(patch.clusterSecret)) {
        throw new ClusterError(400, "BAD_REQUEST", `集群密钥需为 ${MIN_CLUSTER_SECRET}–${MAX_CLUSTER_SECRET} 个非空白字符`);
      }
      next.secret = this.box.seal(patch.clusterSecret);
    }
    if (next.enabled && !next.secret) {
      throw new ClusterError(400, "CLUSTER_SECRET_REQUIRED", "启用集群前请先设置或生成共享密钥");
    }
    this.doc = { ...this.doc, ...next };
    this.#saveDoc();
    this.#syncSettings();
    if (this.started) this.#armHeartbeat();
    if (this.doc.enabled && this.#hasSecret() && this.doc.peers.some((peer) => peer.enabled)) this.schedulePush(0);
    return { cluster: this.view(), generatedSecret };
  }

  async addPeer(body) {
    if (!isPlainObject(body)) throw new ClusterError(400, "BAD_REQUEST", "请求格式不正确");
    const url = normalizeClusterUrl(body.url, { allowPath: true });
    const fallbackName = new URL(url).hostname.slice(0, 40);
    if (body.name !== undefined && body.name !== null && body.name !== "" && !validName(body.name)) {
      throw new ClusterError(400, "BAD_REQUEST", "节点名称格式不正确");
    }
    if (body.clusterSecret !== undefined && body.clusterSecret !== "") {
      if (!validClusterSecret(body.clusterSecret)) {
        throw new ClusterError(400, "BAD_REQUEST", `集群密钥需为 ${MIN_CLUSTER_SECRET}–${MAX_CLUSTER_SECRET} 个非空白字符`);
      }
      const current = this.secretValue();
      if (current && !constantTimeEqual(current, body.clusterSecret)) {
        throw new ClusterError(400, "CLUSTER_SECRET_MISMATCH", "该节点已有不同的集群密钥");
      }
      if (!current) this.doc.secret = this.box.seal(body.clusterSecret);
    }
    const secret = this.secretValue();
    if (!secret) throw new ClusterError(400, "CLUSTER_SECRET_REQUIRED", "请先设置集群共享密钥");
    if (!this.doc.enabled) {
      this.doc.enabled = true;
      this.#saveDoc();
      this.#syncSettings();
    }
    if (this.doc.selfUrl && normalizeClusterUrl(this.doc.selfUrl) === url) {
      throw new ClusterError(400, "INVALID_URL", "不能绑定本节点自己的地址");
    }
    const envelope = this.#syncEnvelope();
    let reply;
    try {
      // The shared secret authenticates the handshake through the HMAC headers;
      // it is never placed in the request body in plaintext.
      reply = await this.#request({ nodeId: "handshake", url }, "POST", "/api/cluster/internal/join", {
        nodeId: this.doc.nodeId, nodeName: this.doc.nodeName, url: this.doc.selfUrl,
        state: envelope.state, digest: envelope.digest,
      }, { timeoutMs: DEFAULT_TIMEOUT_MS });
    } catch (error) {
      if (error.code === "CLUSTER_AUTH_FAILED" || error.code === "PEER_ERROR" || error.code === "BAD_REQUEST"
        || error.code === "PEER_REDIRECT_FORBIDDEN") {
        throw new ClusterError(502, "CLUSTER_HANDSHAKE_FAILED", error.message);
      }
      throw error;
    }
    if (!isPlainObject(reply) || !NODE_ID_PATTERN.test(String(reply.nodeId || "")) || reply.nodeId === this.doc.nodeId) {
      throw new ClusterError(502, "CLUSTER_HANDSHAKE_FAILED", "对端节点握手响应无效");
    }
    const peer = {
      nodeId: reply.nodeId,
      name: validName(reply.nodeName) ? reply.nodeName : (validName(body.name) ? body.name.trim() : fallbackName),
      url,
      enabled: true,
      addedAt: new Date().toISOString(),
    };
    delete this.doc.peerTombstones[peer.nodeId];
    this.doc.peers = [...this.doc.peers.filter((item) => item.nodeId !== peer.nodeId), peer];
    this.#peerState(peer.nodeId);
    if (isPlainObject(reply.state)) {
      if (reply.state.nodeId !== reply.nodeId) {
        throw new ClusterError(502, "CLUSTER_HANDSHAKE_FAILED", "对端节点身份不一致");
      }
      reply.state.nodeId = reply.nodeId;
      await this.#mergeRemote(this.#openSyncEnvelope(reply.state, reply.nodeId));
    }
    this.#saveDoc();
    this.#syncSettings();
    this.#absorbCore(reply);
    await this.heartbeat();
    await this.pushNow().catch(() => {});
    const state = this.#peerState(peer.nodeId);
    return { cluster: this.view(), peer: this.#peerView(peer), synced: state.synced && state.status === "online" };
  }

  async removePeer(nodeId) {
    if (typeof nodeId !== "string" || !NODE_ID_PATTERN.test(nodeId)) throw new ClusterError(400, "BAD_REQUEST", "节点 ID 不正确");
    const existed = this.doc.peers.some((peer) => peer.nodeId === nodeId);
    this.doc.peers = this.doc.peers.filter((peer) => peer.nodeId !== nodeId);
    this.doc.peerTombstones[nodeId] = new Date().toISOString();
    if (this.doc.coreNodeId === nodeId) {
      this.doc.coreNodeId = "";
      this.doc.coreUpdatedAt = new Date().toISOString();
    }
    this.#saveDoc();
    this.#syncSettings();
    this.peerState.delete(nodeId);
    if (existed && this.doc.enabled && this.#hasSecret()) await this.pushNow().catch(() => {});
    return { cluster: this.view() };
  }

  async setCore(coreNodeId) {
    if (typeof coreNodeId !== "string" && coreNodeId !== null && coreNodeId !== undefined) {
      throw new ClusterError(400, "BAD_REQUEST", "签到核心机 ID 不正确");
    }
    const target = typeof coreNodeId === "string" ? coreNodeId.trim() : "";
    if (target && target !== this.doc.nodeId && !this.doc.peers.some((peer) => peer.nodeId === target)) {
      throw new ClusterError(400, "INVALID_CORE", "只能选择已绑定的节点作为签到核心机");
    }
    this.doc.coreNodeId = target;
    this.doc.coreUpdatedAt = new Date().toISOString();
    this.#saveDoc();
    this.#syncSettings();
    if (this.doc.enabled && this.#hasSecret()) await this.pushNow().catch(() => {});
    return { cluster: this.view() };
  }

  /** Execute a check-in on the check-in core, forwarding from standby nodes. */
  async forwardCheckin({ kind, accountId, turnstile } = {}) {
    if (!["single", "all"].includes(kind)) throw new ClusterError(400, "BAD_REQUEST", "签到类型不正确");
    if (kind === "single") {
      if (typeof accountId !== "string" || !accountId) throw new ClusterError(400, "BAD_REQUEST", "账号不存在");
      if (!this.store.account(accountId)) throw new ClusterError(404, "NOT_FOUND", "账号不存在");
    }
    if (this.isCheckinCore()) return null;
    const corePeer = this.#findCorePeer();
    if (!corePeer) {
      throw new ClusterError(503, "CORE_OFFLINE", "签到核心机当前离线，请检查核心机状态或在集群设置中切换签到核心机");
    }
    let reply;
    try {
      reply = await this.#request(corePeer, "POST", "/api/cluster/internal/execute-checkin", {
        kind, accountId: accountId || "", turnstile: typeof turnstile === "string" ? turnstile : "",
      }, { timeoutMs: Math.max(20000, this.doc.heartbeatIntervalMs * 4) });
    } catch (error) {
      if (error.code === "NOT_FOUND") throw new ClusterError(404, "NOT_FOUND", error.message);
      if (error.code === "BAD_REQUEST" || error.code === "INVALID_REQUEST") throw new ClusterError(400, "BAD_REQUEST", error.message);
      const state = this.#peerState(corePeer.nodeId);
      state.status = "offline";
      state.synced = false;
      state.lastError = error.message;
      throw new ClusterError(503, "CORE_OFFLINE", "签到核心机当前离线，请检查核心机状态或在集群设置中切换签到核心机");
    }
    // Pull whatever the core committed, then give the core our merged state.
    await this.#pullFrom(corePeer).catch(() => {});
    const state = this.#peerState(corePeer.nodeId);
    state.status = "online";
    state.lastSeenAt = new Date().toISOString();
    return reply;
  }

  #findCorePeer() {
    const coreId = this.doc.coreNodeId;
    if (!coreId || coreId === this.doc.nodeId) return null;
    const peer = this.doc.peers.find((item) => item.nodeId === coreId && item.enabled);
    if (!peer) return null;
    if (this.#peerState(peer.nodeId).status === "offline") return null;
    return peer;
  }
}

export {
  VERSION as CLUSTER_VERSION, FILE_NAME as CLUSTER_FILE, DEFAULT_HEARTBEAT_MS, MIN_HEARTBEAT_MS,
  MAX_HEARTBEAT_MS, MAX_BODY as CLUSTER_MAX_BODY, TOMBSTONE_TTL_MS, MAX_CLOCK_SKEW_MS,
};
