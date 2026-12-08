import fs from "node:fs";
import path from "node:path";
import { SecretScope } from "./http.js";

const SECRET_FIELDS = ["password", "totp", "accessToken", "refreshToken", "cookies", "sessionId"];
const MAX_ACTIVITY = 200;
const MAX_HISTORY = 30;
const MAX_CHECKINS = 60;

function emptyState(timezone) {
  return { version: 1, settings: { timezone }, sites: [], accounts: [], activity: [] };
}

/**
 * JSON file store under DATA_DIR. Secrets are sealed with SecretBox before they
 * reach disk; writes go to a temp file and are renamed into place atomically.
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
  }

  #read(timezone) {
    if (!fs.existsSync(this.file)) return emptyState(timezone);
    const parsed = JSON.parse(fs.readFileSync(this.file, "utf8"));
    const state = { ...emptyState(timezone), ...parsed };
    state.settings = { timezone, ...(parsed.settings || {}) };
    for (const account of state.accounts) this.migrateSessionId(account);
    return state;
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

  /** Serialize writes; snapshot current state when the queue reaches this write. */
  save({ notificationConfig, notificationReceipt, notificationDaily } = {}) {
    const candidate = notificationConfig === undefined ? null : structuredClone({
      channels: notificationConfig.channels, events: notificationConfig.events,
    });
    const receipt = notificationReceipt === undefined ? null : { ...notificationReceipt };
    const daily = notificationDaily ? structuredClone(notificationDaily) : null;
    const write = this.writing.then(() => {
      const notifications = this.state.notifications;
      const nextState = candidate || receipt || daily ? {
        ...this.state,
        notifications: {
          ...notifications, ...candidate,
          ...(receipt ? { [receipt.kind]: { ...notifications[receipt.kind], [receipt.key]: receipt.at } } : {}),
          ...(daily ? { daily: { ...notifications.daily, [daily.date]: {
            ...notifications.daily?.[daily.date], [daily.accountId]: daily.record,
          } } } : {}),
        },
      } : this.state;
      this.#writeSnapshot(this.#snapshotState(nextState, this.state));
      // Keep the service's live object; publish only the supplied fields.
      if (candidate) Object.assign(this.state.notifications, candidate);
      if (receipt) this.state.notifications[receipt.kind][receipt.key] = receipt.at;
      if (daily) {
        this.state.notifications.daily[daily.date] ||= {};
        this.state.notifications.daily[daily.date][daily.accountId] = daily.record;
      }
    });
    this.writing = write.catch(() => {});
    return write;
  }

  /** Atomically persist site/account candidates, publishing only after rename succeeds. */
  commitAccounts({ sites, accounts }) {
    const sitePlan = this.#captureCandidate(sites, this.sites);
    const accountPlan = this.#captureCandidate(accounts, this.accounts);
    const write = this.writing.then(() => {
      const nextSites = this.#materializeCandidate(sitePlan, this.sites);
      const nextAccounts = this.#materializeCandidate(accountPlan, this.accounts);
      const nextState = structuredClone(this.state);
      nextState.sites = nextSites;
      nextState.accounts = nextAccounts;
      this.#writeSnapshot(this.#snapshotState(nextState, this.state));
      this.#publishCollection("sites", nextSites);
      this.#publishCollection("accounts", nextAccounts);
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

export { SECRET_FIELDS };
