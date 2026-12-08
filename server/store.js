import fs from "node:fs";
import path from "node:path";

const SECRET_FIELDS = ["password", "totp", "accessToken", "refreshToken", "cookies"];
const MAX_ACTIVITY = 200;
const MAX_HISTORY = 30;

function emptyState(timezone) {
  return { version: 1, settings: { timezone }, sites: [], accounts: [], activity: [], notifications: {} };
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
  }

  #read(timezone) {
    if (!fs.existsSync(this.file)) return emptyState(timezone);
    const parsed = JSON.parse(fs.readFileSync(this.file, "utf8"));
    const state = { ...emptyState(timezone), ...parsed };
    state.settings = { timezone, ...(parsed.settings || {}) };
    return state;
  }

  /** Snapshot at execution so an older queued save cannot overwrite a commit. */
  save({ notificationConfig, notificationReceipt, notificationDaily } = {}) {
    const candidate = notificationConfig === undefined ? null : JSON.parse(JSON.stringify({
      channels: notificationConfig.channels, events: notificationConfig.events,
    }));
    const receipt = notificationReceipt === undefined ? null : { ...notificationReceipt };
    const daily = notificationDaily ? structuredClone(notificationDaily) : null;
    const write = this.writing.then(() => {
      const notifications = this.state.notifications;
      const state = candidate || receipt || daily ? {
        ...this.state,
        notifications: {
          ...notifications, ...candidate,
          ...(receipt ? { [receipt.kind]: { ...notifications[receipt.kind], [receipt.key]: receipt.at } } : {}),
          ...(daily ? { daily: { ...notifications.daily, [daily.date]: {
            ...notifications.daily?.[daily.date], [daily.accountId]: daily.record,
          } } } : {}),
        },
      } : this.state;
      const snapshot = JSON.stringify(state, null, 2);
      const temp = `${this.file}.${process.pid}.tmp`;
      try {
        fs.writeFileSync(temp, snapshot, { mode: 0o600 });
        fs.renameSync(temp, this.file);
      } catch (cause) {
        const error = new Error(`保存状态失败（${cause.code || "IO_ERROR"}）`);
        error.code = "STORE_WRITE_FAILED";
        throw error;
      }
      // Only the explicitly committed fields publish after atomic replacement.
      // Keep the live notification object and its receipts/aggregates connected.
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

  record(account, kind, ok, message) {
    const at = new Date().toISOString();
    account.history = [{ at, kind, ok, message }, ...(account.history || [])].slice(0, MAX_HISTORY);
    this.state.activity = [
      { id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, at, accountId: account.id, siteId: account.siteId, kind, ok, message },
      ...this.state.activity,
    ].slice(0, MAX_ACTIVITY);
  }
}

export { SECRET_FIELDS };
