import fs from "node:fs";
import path from "node:path";

const SECRET_FIELDS = ["password", "totp", "accessToken", "refreshToken", "cookies"];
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
  }

  #read(timezone) {
    if (!fs.existsSync(this.file)) return emptyState(timezone);
    const parsed = JSON.parse(fs.readFileSync(this.file, "utf8"));
    const state = { ...emptyState(timezone), ...parsed };
    state.settings = { timezone, ...(parsed.settings || {}) };
    return state;
  }

  /** Serialize writes; each one snapshots the whole state. */
  save() {
    const snapshot = JSON.stringify(this.state, null, 2);
    this.writing = this.writing.then(() => {
      const temp = `${this.file}.${process.pid}.tmp`;
      fs.writeFileSync(temp, snapshot, { mode: 0o600 });
      fs.renameSync(temp, this.file);
    }).catch((error) => {
      console.error(`[store] write failed: ${error.message}`);
    });
    return this.writing;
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
