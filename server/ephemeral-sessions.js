import { createHmac, randomBytes } from "node:crypto";

function sessionError(code, message) {
  return Object.assign(new Error(message), { code });
}

/** Process-local continuation for operations on unsaved credentials. */
export class EphemeralSessions {
  #entries = new Map();
  #key = randomBytes(32);
  #closed = false;
  #ttlMs;
  #maxEntries;
  #now;
  #dispose;

  constructor({ ttlMs = 300000, maxEntries = 64, now = Date.now, dispose = () => {} } = {}) {
    if (!Number.isInteger(ttlMs) || ttlMs <= 0 || ttlMs > 2147483647) {
      throw new RangeError("Invalid ephemeral session lifetime");
    }
    if (!Number.isSafeInteger(maxEntries) || maxEntries <= 0) {
      throw new RangeError("Invalid ephemeral session capacity");
    }
    if (typeof now !== "function" || typeof dispose !== "function") throw new TypeError("Clock and disposer must be functions");
    this.#dispose = dispose;
    this.#ttlMs = ttlMs;
    this.#maxEntries = maxEntries;
    this.#now = now;
  }

  /**
   * The caller builds the binding from its identity, site and credentials. Keep
   * per-request code and Turnstile input out of the binding and retained value.
   * `create` is synchronous. `work` owns the value until it settles and may call
   * `discard()` to make the next operation start a new session.
   */
  async run(binding, create, work) {
    this.#assertOpen();
    if (typeof binding !== "string" || !binding) throw new TypeError("Binding must be a nonempty string");
    if (typeof create !== "function" || typeof work !== "function") {
      throw new TypeError("Create and work must be functions");
    }
    const key = createHmac("sha256", this.#key).update(binding).digest("base64url");
    let entry = this.#entries.get(key);
    if (!entry) {
      if (this.#entries.size >= this.#maxEntries) this.#clearExpiredIdle();
      if (this.#entries.size >= this.#maxEntries) {
        throw sessionError("EPHEMERAL_CAPACITY", "临时会话已满，请稍后重试");
      }
      entry = { pending: 0, active: false, tail: Promise.resolve(), value: undefined, expiresAt: 0, timer: null };
      this.#entries.set(key, entry);
    }

    entry.pending += 1;
    const operation = entry.tail.then(async () => {
      let discarded = false;
      try {
        this.#assertOpen();
        const now = this.#now();
        if (entry.expiresAt <= now) this.#clear(key, entry);
        if (entry.value === undefined) {
          entry.value = create();
          entry.expiresAt = now + this.#ttlMs;
          entry.timer = setTimeout(() => this.#clear(key, entry), this.#ttlMs);
          entry.timer.unref();
        }
        entry.active = true;
        return await work(entry.value, { discard: () => { discarded = true; } });
      } finally {
        entry.active = false;
        entry.pending -= 1;
        if (this.#closed || discarded || entry.value === undefined || entry.expiresAt <= this.#now()) {
          this.#clear(key, entry);
        }
      }
    });
    // A failure belongs to that caller and does not block later requests.
    entry.tail = operation.then(() => {}, () => {});
    return operation;
  }

  close() {
    this.#closed = true;
    for (const [key, entry] of this.#entries) this.#clear(key, entry);
    this.#entries.clear();
    this.#key.fill(0);
  }

  #assertOpen() {
    if (this.#closed) throw sessionError("EPHEMERAL_CLOSED", "临时会话服务已关闭");
  }

  #clearExpiredIdle() {
    const now = this.#now();
    for (const [key, entry] of this.#entries) {
      if (!entry.pending && entry.expiresAt <= now) this.#clear(key, entry);
    }
  }

  #clear(key, entry) {
    clearTimeout(entry.timer);
    entry.timer = null;
    entry.expiresAt = 0;
    // Active work still owns its secret accumulator. Expiry/close makes it
    // unavailable to the next request, but disposal waits for this owner to exit.
    if (!entry.active && entry.value !== undefined) {
      const value = entry.value;
      entry.value = undefined;
      this.#dispose(value);
    }
    if (!entry.pending) this.#entries.delete(key);
  }
}
