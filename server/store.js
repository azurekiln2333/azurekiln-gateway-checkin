import fs from "node:fs";
import path from "node:path";
import { SecretScope } from "./http.js";

const SECRET_FIELDS = ["password", "totp", "accessToken", "refreshToken", "cookies", "sessionId"];
const MAX_ACTIVITY = 200;
const MAX_HISTORY = 30;
const MAX_CHECKINS = 60;
const TOMBSTONE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

function emptyTombstones() {
  return { sites: {}, accounts: {} };
}

function emptySyncMeta(now = new Date().toISOString()) {
  return {
    updatedAt: now,
    settingsUpdatedAt: now,
    notificationsUpdatedAt: "",
    notificationFieldStamps: {},
  };
}

function emptyState(timezone) {
  const now = new Date().toISOString();
  return {
    version: 1,
    settings: { timezone },
    sites: [],
    accounts: [],
    activity: [],
    syncMeta: emptySyncMeta(now),
    tombstones: emptyTombstones(),
  };
}

/** Monotonic ISO timestamp: strictly later than `previous`, even for same-millisecond writes. */
function stampAfter(previous, now = Date.now()) {
  const previousMs = Date.parse(previous || "") || 0;
  return new Date(Math.max(now, previousMs + 1)).toISOString();
}

/** Content identity of an entity, ignoring sync bookkeeping fields. */
function contentKey(value) {
  const { updatedAt, fieldStamps, ...rest } = value;
  void updatedAt;
  void fieldStamps;
  return JSON.stringify(rest);
}

/** Flatten the notification channel/event leaves so each field can be stamped. */
function flattenLeaves(value, prefix = "", out = new Map()) {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    for (const key of Object.keys(value)) flattenLeaves(value[key], prefix ? `${prefix}.${key}` : key, out);
  } else if (prefix) {
    out.set(prefix, JSON.stringify(value ?? null));
  }
  return out;
}

function notificationLeaves(notifications) {
  if (!notifications || typeof notifications !== "object" || Array.isArray(notifications)) return new Map();
  return flattenLeaves({ channels: notifications.channels || {}, events: notifications.events || {} });
}

function isPlainRecord(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/**
 * JSON file store under DATA_DIR. Secrets are sealed with SecretBox before they
 * reach disk; writes go to a temp file and are renamed into place atomically.
 *
 * Cross-node sync metadata is maintained here: entities carry a monotonic
 * `updatedAt`, removals leave tombstones (pruned after 30 days), and local
 * commits notify `onCommit` listeners so a cluster service can push at once.
 * `fromSync: true` writes keep merged timestamps and never fire listeners.
 */
export class Store {
  constructor(dataDir, box, { timezone = "Asia/Shanghai" } = {}) {
    this.dataDir = dataDir;
    this.file = path.join(dataDir, "state.json");
    this.box = box;
    fs.mkdirSync(dataDir, { recursive: true });
    this.state = this.#read(timezone);
    this.writing = Promise.resolve();
    this.secretScopes = new WeakMap();
    this.listeners = new Set();
    this.baselines = null;
    this.#primeBaselines();
  }

  #read(timezone) {
    const base = emptyState(timezone);
    if (!fs.existsSync(this.file)) return base;
    const parsed = JSON.parse(fs.readFileSync(this.file, "utf8"));
    const state = { ...base, ...parsed };
    const rawSettings = isPlainRecord(parsed.settings) ? parsed.settings : {};
    const { updatedAt: legacySettingsAt, ...cleanSettings } = rawSettings;
    state.settings = {
      ...cleanSettings,
      timezone: typeof cleanSettings.timezone === "string" && cleanSettings.timezone ? cleanSettings.timezone : timezone,
    };
    let legacyNotifAt = "";
    let legacyNotifStamps = {};
    if (isPlainRecord(parsed.notifications)) {
      const { updatedAt, fieldStamps, ...cleanNotifications } = parsed.notifications;
      if (typeof updatedAt === "string") legacyNotifAt = updatedAt;
      if (isPlainRecord(fieldStamps)) legacyNotifStamps = { ...fieldStamps };
      state.notifications = cleanNotifications;
    }
    const rawSync = isPlainRecord(parsed.syncMeta) ? parsed.syncMeta : {};
    state.sites = Array.isArray(parsed.sites) ? parsed.sites : [];
    state.accounts = Array.isArray(parsed.accounts) ? parsed.accounts : [];
    state.activity = Array.isArray(parsed.activity) ? parsed.activity : [];
    state.syncMeta = {
      updatedAt: typeof rawSync.updatedAt === "string" ? rawSync.updatedAt : base.syncMeta.updatedAt,
      settingsUpdatedAt: typeof rawSync.settingsUpdatedAt === "string"
        ? rawSync.settingsUpdatedAt
        : (typeof legacySettingsAt === "string" ? legacySettingsAt : base.syncMeta.settingsUpdatedAt),
      notificationsUpdatedAt: typeof rawSync.notificationsUpdatedAt === "string"
        ? rawSync.notificationsUpdatedAt
        : legacyNotifAt,
      notificationFieldStamps: isPlainRecord(rawSync.notificationFieldStamps)
        ? { ...rawSync.notificationFieldStamps }
        : legacyNotifStamps,
    };
    state.tombstones = {
      sites: { ...(parsed.tombstones?.sites || {}) },
      accounts: { ...(parsed.tombstones?.accounts || {}) },
    };
    for (const site of state.sites) if (typeof site.updatedAt !== "string") site.updatedAt = "";
    for (const account of state.accounts) {
      if (typeof account.updatedAt !== "string") account.updatedAt = "";
      this.migrateSessionId(account);
    }
    return state;
  }

  #primeBaselines() {
    const notifications = this.state.notifications;
    const channels = isPlainRecord(notifications?.channels) ? notifications.channels : {};
    const events = isPlainRecord(notifications?.events) ? notifications.events : {};
    const baselines = {
      settings: contentKey({ ...this.state.settings }),
      sites: new Map(),
      accounts: new Map(),
      notificationLeaves: notificationLeaves(notifications),
      notificationLegacy: { channels: contentKey(channels), events: contentKey(events) },
    };
    for (const name of ["sites", "accounts"]) {
      for (const item of this.state[name] || []) {
        if (item && typeof item.id === "string") baselines[name].set(item.id, contentKey(item));
      }
    }
    this.baselines = baselines;
  }

  /** Register a post-commit listener for local (non-sync) writes; returns an unsubscribe function. */
  onCommit(listener) {
    if (typeof listener !== "function") throw new TypeError("commit listener must be a function");
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  #notifyCommit(meta) {
    for (const listener of [...this.listeners]) {
      try { listener(meta); } catch { /* a listener must never break a commit */ }
    }
  }

  migrateSessionId(account) {
    if (!account.session || !Object.hasOwn(account.session, "sessionId")) return;
    if (account.session.sessionId && !account.secrets?.sessionId) {
      account.secrets ||= {};
      account.secrets.sessionId = this.box.seal(account.session.sessionId);
    }
    delete account.session.sessionId;
  }

  #snapshotState(state, sourceState = state) {
    const snapshot = structuredClone(state);
    const sourceAccounts = sourceState.accounts || [];
    const scopes = new Map();
    for (const account of snapshot.accounts || []) {
      const source = sourceAccounts.find((item) => item.id === account.id);
      let scope = source ? this.secretScopes.get(source) : null;
      if (!scope) scope = new SecretScope();
      if (source) scope.remember(this.secrets(source));
      this.migrateSessionId(account);
      scope.remember(this.secrets(account));
      for (const key of ["attention", "status", "lastRun", "history", "identity", "mark"]) {
        if (account[key] !== undefined) account[key] = scope.safeValue(account[key]);
      }
      scopes.set(account.id, scope);
    }
    snapshot.activity = (snapshot.activity || []).map((item) => {
      const scope = scopes.get(item.accountId) || new SecretScope();
      return { ...item, message: scope.safeMessage(item.message) };
    });
    return snapshot;
  }

  #writeSnapshot(snapshot) {
    const text = JSON.stringify(snapshot, null, 2);
    const temp = `${this.file}.${process.pid}.tmp`;
    try {
      fs.writeFileSync(temp, text, { mode: 0o600 });
      fs.renameSync(temp, this.file);
    } catch (cause) {
      const error = new Error(`保存状态失败（${cause.code || "IO_ERROR"}）`);
      error.code = "STORE_WRITE_FAILED";
      throw error;
    }
  }

  #captureCandidate(items, current) {
    if (!Array.isArray(items)) throw new TypeError("candidate collections must be arrays");
    const currentById = new Map(current.map((item) => [item.id, item]));
    const seen = new Set();
    return items.map((item) => {
      if (!item || typeof item !== "object" || typeof item.id !== "string" || !item.id) {
        throw new TypeError("candidate items must have a non-empty id");
      }
      if (seen.has(item.id)) throw new TypeError(`duplicate candidate id: ${item.id}`);
      seen.add(item.id);
      const live = currentById.get(item.id);
      return live === item
        ? { id: item.id, live: true, value: null }
        : { id: item.id, live: false, value: structuredClone(item) };
    });
  }

  #materializeCandidate(plan, current) {
    const currentById = new Map(current.map((item) => [item.id, item]));
    return plan.map(({ id, live, value }) => {
      if (live) {
        const currentItem = currentById.get(id);
        if (!currentItem) throw Object.assign(new Error(`candidate conflict: ${id}`), { code: "STORE_CANDIDATE_CONFLICT" });
        return currentItem;
      }
      return structuredClone(value);
    });
  }

  #publishCollection(name, nextItems) {
    const current = this.state[name];
    const currentById = new Map(current.map((item) => [item.id, item]));
    this.state[name] = nextItems.map((item) => {
      const live = currentById.get(item.id);
      if (!live || live === item) return item;
      for (const key of Object.keys(live)) delete live[key];
      Object.assign(live, item);
      return live;
    });
  }

  #assignInPlace(target, source) {
    if (!target || typeof target !== "object" || Array.isArray(target)) return source;
    for (const key of Object.keys(target)) if (!Object.hasOwn(source, key)) delete target[key];
    Object.assign(target, source);
    return target;
  }

  /**
   * Plan local change stamps without touching live objects. Sync bookkeeping
   * for settings and notifications lives strictly in `syncMeta` so callers
   * observing `store.settings` or `store.state.notifications` never see extra
   * properties.
   */
  #planLocalChanges({ notificationsChanged = false, projectedNotifications = null } = {}) {
    const stamped = { sites: [], accounts: [], settingsAt: "", notificationsAt: "", fieldStamps: [], any: false };
    let at = this.state.syncMeta?.updatedAt || "";
    const nextAt = () => (at = stampAfter(at));
    if (contentKey({ ...this.state.settings }) !== this.baselines.settings) {
      stamped.settingsAt = nextAt();
      stamped.any = true;
    }
    for (const name of ["sites", "accounts"]) {
      const baseline = this.baselines[name];
      for (const item of this.state[name] || []) {
        if (!item || typeof item.id !== "string") continue;
        const key = contentKey(item);
        if (baseline.get(item.id) === key) continue;
        // A newly introduced entity keeps an explicit timestamp (e.g. from a merge).
        const value = baseline.has(item.id) || !item.updatedAt ? nextAt() : item.updatedAt;
        stamped[name].push({ item, updatedAt: value });
        stamped.any = true;
      }
    }
    // A pending notification commit is planned against the projected next value.
    const notifications = projectedNotifications || this.state.notifications;
    if (isPlainRecord(notifications)) {
      const leaves = notificationLeaves(notifications);
      const paths = [...new Set([...leaves.keys(), ...this.baselines.notificationLeaves.keys()])]
        .filter((leafPath) => leaves.get(leafPath) !== this.baselines.notificationLeaves.get(leafPath));
      const channelsChanged = contentKey(isPlainRecord(notifications.channels) ? notifications.channels : {})
        !== this.baselines.notificationLegacy.channels;
      const eventsChanged = contentKey(isPlainRecord(notifications.events) ? notifications.events : {})
        !== this.baselines.notificationLegacy.events;
      if (notificationsChanged || channelsChanged || eventsChanged) {
        stamped.notificationsAt = nextAt();
        stamped.any = true;
      }
      for (const leafPath of paths.sort()) {
        stamped.fieldStamps.push([leafPath, nextAt()]);
        stamped.any = true;
      }
    }
    stamped.nextUpdatedAt = stamped.any ? nextAt() : (this.state.syncMeta?.updatedAt || "");
    const nextSyncMeta = {
      updatedAt: stamped.nextUpdatedAt,
      settingsUpdatedAt: stamped.settingsAt || this.state.syncMeta?.settingsUpdatedAt || "",
      notificationsUpdatedAt: stamped.notificationsAt || this.state.syncMeta?.notificationsUpdatedAt || "",
      notificationFieldStamps: { ...(this.state.syncMeta?.notificationFieldStamps || {}) },
    };
    for (const [leafPath, stamp] of stamped.fieldStamps) nextSyncMeta.notificationFieldStamps[leafPath] = stamp;
    stamped.nextSyncMeta = nextSyncMeta;
    return stamped;
  }

  /** Apply a planned change set to the live objects and refresh baselines. */
  #applyLocalPlan(plan) {
    for (const name of ["sites", "accounts"]) {
      for (const { item, updatedAt } of plan[name]) item.updatedAt = updatedAt;
    }
    if (plan.any) this.state.syncMeta = plan.nextSyncMeta;
    this.#primeBaselines();
  }

  /** Stamp a clone for persistence without mutating the live object. */
  #stampForWrite(state, plan, name) {
    const stamps = new Map(plan[name].map(({ item, updatedAt }) => [item.id, updatedAt]));
    const list = (state[name] || []).map((item) => {
      if (!item || typeof item.id !== "string") return item;
      const updatedAt = stamps.get(item.id);
      return updatedAt ? { ...item, updatedAt } : item;
    });
    return list;
  }

  /**
   * Serialize writes; snapshot current state when the queue reaches this write.
   * `fromSync` marks a state applied by the cluster service: no re-broadcast.
   */
  save({ notificationConfig, notificationReceipt, notificationDaily, fromSync = false } = {}) {
    const candidate = notificationConfig === undefined ? null : structuredClone({
      channels: notificationConfig.channels, events: notificationConfig.events,
    });
    const receipt = notificationReceipt === undefined ? null : { ...notificationReceipt };
    const daily = notificationDaily ? structuredClone(notificationDaily) : null;
    const write = this.writing.then(() => {
      const notifications = this.state.notifications;
      const noticesChanged = Boolean(candidate || receipt || daily);
      const nextNotifications = noticesChanged ? {
        ...notifications, ...candidate,
        ...(receipt ? { [receipt.kind]: { ...notifications[receipt.kind], [receipt.key]: receipt.at } } : {}),
        ...(daily ? { daily: { ...notifications.daily, [daily.date]: {
          ...notifications.daily?.[daily.date], [daily.accountId]: daily.record,
        } } } : {}),
      } : null;
      // Plan against the value this write will publish, not the pre-commit state.
      const plan = fromSync ? null
        : this.#planLocalChanges({ notificationsChanged: noticesChanged, projectedNotifications: nextNotifications });
      let nextState = noticesChanged ? { ...this.state, notifications: nextNotifications } : this.state;
      if (plan?.any) {
        nextState = {
          ...nextState,
          sites: this.#stampForWrite(nextState, plan, "sites"),
          accounts: this.#stampForWrite(nextState, plan, "accounts"),
          syncMeta: plan.nextSyncMeta,
        };
      }
      this.#writeSnapshot(this.#snapshotState(nextState, this.state));
      // Keep the service's live objects and publish only the planned changes.
      if (plan?.any) this.#applyLocalPlan(plan);
      if (candidate) Object.assign(this.state.notifications, candidate);
      if (receipt) this.state.notifications[receipt.kind][receipt.key] = receipt.at;
      if (daily) {
        this.state.notifications.daily[daily.date] ||= {};
        this.state.notifications.daily[daily.date][daily.accountId] = daily.record;
      }
      if (plan?.any || noticesChanged) this.#primeBaselines();
      return { fromSync, changed: Boolean(plan?.any || noticesChanged), at: this.state.syncMeta?.updatedAt || "" };
    });
    this.writing = write.catch(() => {});
    return write.then((result) => {
      if (!fromSync) this.#notifyCommit({ ...result, kind: "save" });
      return result;
    });
  }

  /** Atomically persist site/account candidates, publishing only after rename succeeds. */
  commitAccounts({ sites, accounts, fromSync = false }) {
    const sitePlan = this.#captureCandidate(sites, this.sites);
    const accountPlan = this.#captureCandidate(accounts, this.accounts);
    const write = this.writing.then(() => {
      const nextSites = this.#materializeCandidate(sitePlan, this.sites);
      const nextAccounts = this.#materializeCandidate(accountPlan, this.accounts);
      let changes = { sites: nextSites, accounts: nextAccounts, tombstones: this.state.tombstones, syncMeta: this.state.syncMeta, changed: false };
      if (!fromSync) changes = this.#computeStructuralChanges(nextSites, nextAccounts);
      const nextState = structuredClone({
        ...this.state,
        sites: changes.sites,
        accounts: changes.accounts,
        tombstones: changes.tombstones,
        syncMeta: changes.syncMeta,
      });
      this.#writeSnapshot(this.#snapshotState(nextState, this.state));
      this.#publishCollection("sites", changes.sites);
      this.#publishCollection("accounts", changes.accounts);
      if (changes.changed) {
        this.state.tombstones = changes.tombstones;
        this.state.syncMeta = changes.syncMeta;
      }
      this.#primeBaselines();
      return { fromSync, changed: changes.changed, at: this.state.syncMeta?.updatedAt || "" };
    });
    this.writing = write.catch(() => {});
    return write.then((result) => {
      if (!fromSync) this.#notifyCommit({ ...result, kind: "commitAccounts" });
      return result;
    });
  }

  /**
   * Compute stamped entity lists, tombstones and a monotonic clock value for a
   * structural commit. Live objects are only mutated by the later publish.
   */
  #computeStructuralChanges(nextSites, nextAccounts) {
    let any = false;
    let at = this.state.syncMeta?.updatedAt || "";
    const nextAt = () => (at = stampAfter(at));
    const stampList = (name, list) => list.map((item) => {
      const copy = structuredClone(item);
      const key = contentKey(copy);
      const before = this.baselines[name].get(copy.id);
      if (before !== key) {
        copy.updatedAt = before === undefined && copy.updatedAt ? copy.updatedAt : nextAt();
        any = true;
      } else if (typeof copy.updatedAt !== "string") {
        copy.updatedAt = "";
      }
      return copy;
    });
    const sites = stampList("sites", nextSites);
    const accounts = stampList("accounts", nextAccounts);
    const tombstones = structuredClone({
      sites: { ...(this.state.tombstones?.sites || {}) },
      accounts: { ...(this.state.tombstones?.accounts || {}) },
    });
    const siteIds = new Set(sites.map((item) => item.id));
    const accountIds = new Set(accounts.map((item) => item.id));
    for (const site of this.state.sites || []) {
      if (!siteIds.has(site.id)) { tombstones.sites[site.id] = nextAt(); any = true; }
    }
    for (const account of this.state.accounts || []) {
      if (!accountIds.has(account.id)) { tombstones.accounts[account.id] = nextAt(); any = true; }
    }
    for (const id of siteIds) if (tombstones.sites[id]) delete tombstones.sites[id];
    for (const id of accountIds) if (tombstones.accounts[id]) delete tombstones.accounts[id];
    const now = Date.now();
    for (const kind of ["sites", "accounts"]) {
      for (const [id, stamp] of Object.entries(tombstones[kind])) {
        if (stamp && (Date.parse(stamp) || 0) < now - TOMBSTONE_TTL_MS) delete tombstones[kind][id];
      }
    }
    const syncMeta = any ? { ...(this.state.syncMeta || {}), updatedAt: at } : this.state.syncMeta;
    return { sites, accounts, tombstones, syncMeta, changed: any };
  }

  /**
   * Apply a merged cross-node state atomically. Live objects keep their
   * references (`NotificationService` holds `state.notifications`), and the
   * write is queued behind any pending save so ordering stays deterministic.
   */
  applySyncedState(mergedState) {
    const write = this.writing.then(() => {
      const incomingSettings = isPlainRecord(mergedState.settings) ? mergedState.settings : {};
      const { updatedAt: legacySettingsAt, ...cleanIncomingSettings } = incomingSettings;
      const incomingNotifications = mergedState.notifications;
      let cleanIncomingNotifications = this.state.notifications;
      let legacyNotifAt = "";
      let legacyNotifStamps = null;
      if (isPlainRecord(incomingNotifications)) {
        const { updatedAt, fieldStamps, ...rest } = incomingNotifications;
        if (typeof updatedAt === "string") legacyNotifAt = updatedAt;
        if (isPlainRecord(fieldStamps)) legacyNotifStamps = { ...fieldStamps };
        cleanIncomingNotifications = rest;
      } else if (incomingNotifications !== undefined) {
        cleanIncomingNotifications = incomingNotifications;
      }
      const incomingSync = isPlainRecord(mergedState.syncMeta) ? mergedState.syncMeta : {};
      const currentSync = isPlainRecord(this.state.syncMeta) ? this.state.syncMeta : emptySyncMeta("");
      const nextSyncMeta = {
        updatedAt: typeof incomingSync.updatedAt === "string" ? incomingSync.updatedAt : (currentSync.updatedAt || ""),
        settingsUpdatedAt: typeof incomingSync.settingsUpdatedAt === "string"
          ? incomingSync.settingsUpdatedAt
          : (typeof legacySettingsAt === "string" ? legacySettingsAt : (currentSync.settingsUpdatedAt || "")),
        notificationsUpdatedAt: typeof incomingSync.notificationsUpdatedAt === "string"
          ? incomingSync.notificationsUpdatedAt
          : (legacyNotifAt || currentSync.notificationsUpdatedAt || ""),
        notificationFieldStamps: isPlainRecord(incomingSync.notificationFieldStamps)
          ? { ...incomingSync.notificationFieldStamps }
          : (legacyNotifStamps || { ...(currentSync.notificationFieldStamps || {}) }),
      };
      const next = structuredClone({
        ...this.state,
        ...mergedState,
        settings: { ...this.state.settings, ...cleanIncomingSettings },
        syncMeta: nextSyncMeta,
        tombstones: { sites: {}, accounts: {}, ...(mergedState.tombstones || {}) },
        activity: Array.isArray(mergedState.activity) ? mergedState.activity : this.state.activity,
        notifications: cleanIncomingNotifications,
      });
      delete next.settings.updatedAt;
      this.#writeSnapshot(this.#snapshotState(next, this.state));
      this.#assignInPlace(this.state.settings, next.settings);
      this.state.syncMeta = next.syncMeta;
      this.state.tombstones = next.tombstones;
      this.state.activity = next.activity;
      this.#publishCollection("sites", next.sites || []);
      this.#publishCollection("accounts", next.accounts || []);
      if (isPlainRecord(next.notifications) && isPlainRecord(this.state.notifications)) {
        this.#assignInPlace(this.state.notifications, next.notifications);
      } else {
        this.state.notifications = next.notifications;
      }
      if (mergedState.clusterMeta !== undefined) this.state.clusterMeta = next.clusterMeta;
      this.#primeBaselines();
      return { fromSync: true, changed: true, at: this.state.syncMeta.updatedAt };
    });
    this.writing = write.catch(() => {});
    return write;
  }

  get settings() {
    return this.state.settings;
  }

  get sites() {
    return this.state.sites;
  }

  get accounts() {
    return this.state.accounts;
  }

  site(id) {
    return this.state.sites.find((item) => item.id === id) || null;
  }

  account(id) {
    return this.state.accounts.find((item) => item.id === id) || null;
  }

  /** Decrypt one account's secrets for an adapter call. */
  secrets(account) {
    const out = {};
    for (const field of SECRET_FIELDS) {
      const sealed = account.secrets?.[field];
      let value = "";
      try {
        value = sealed ? this.box.open(sealed) : "";
      } catch {
        value = "";
      }
      out[field] = field === "cookies" ? (value ? JSON.parse(value) : {}) : value;
    }
    return out;
  }

  /** Seal and store a partial secrets object. `null` clears a field. */
  setSecrets(account, patch) {
    this.secretScopes?.get(account)?.remember(this.secrets(account));
    account.secrets ||= {};
    for (const field of SECRET_FIELDS) {
      if (!(field in patch)) continue;
      const value = patch[field];
      if (value === null || value === "" || (field === "cookies" && (!value || !Object.keys(value).length))) {
        delete account.secrets[field];
      } else {
        account.secrets[field] = this.box.seal(field === "cookies" ? JSON.stringify(value) : value);
      }
    }
  }

  hasSecret(account, field) {
    return Boolean(account.secrets?.[field]);
  }

  /** An operation may know old/one-time values no longer in the current Store. */
  protect(account, scope) {
    this.secretScopes.set(account, scope);
    return () => {
      if (this.secretScopes.get(account) === scope) this.secretScopes.delete(account);
    };
  }

  scrub(account, scope = this.secretScopes.get(account)) {
    const active = scope || new SecretScope();
    active.remember(this.secrets(account));
    for (const key of ["attention", "status", "lastRun", "history", "identity", "mark"]) {
      if (account[key] !== undefined) account[key] = active.safeValue(account[key]);
    }
    this.state.activity = this.state.activity.map((item) => item.accountId === account.id ? {
      ...item, message: active.safeMessage(item.message),
    } : item);
    if (!scope) active.clear();
  }

  record(account, kind, ok, message) {
    const scope = this.secretScopes.get(account) || new SecretScope();
    scope.remember(this.secrets(account));
    message = scope.safeMessage(message);
    const at = new Date().toISOString();
    account.history = [{ at, kind, ok, message }, ...(account.history || [])].slice(0, MAX_HISTORY);
    this.state.activity = [
      { id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, at, accountId: account.id, siteId: account.siteId, kind, ok, message },
      ...this.state.activity,
    ].slice(0, MAX_ACTIVITY);
  }

  /**
   * Confirmed check-in timeline, independent of the rolling history buffer.
   * Only successes are appended, so the drawer can draw a calendar from it.
   */
  markCheckin(account, { at, periodKey = "", rewardText = null }) {
    account.checkins = [
      { at, ok: true, periodKey: String(periodKey || "").slice(0, 32), rewardText },
      ...(account.checkins || []),
    ].slice(0, MAX_CHECKINS);
    account.lastCheckedInAt = at;
  }
}

export { SECRET_FIELDS, TOMBSTONE_TTL_MS };
