import { CookieJar } from "./http.js";
import { GatewayError } from "./gateways/common.js";
import { sub2api } from "./gateways/sub2api.js";
import { newapi } from "./gateways/newapi.js";
import { dayKey } from "./scheduler.js";

export const GATEWAYS = { sub2api, newapi };

const CHECKIN_WINDOW_DAYS = 30;

const RESULT_TEXT = {
  success: "签到成功",
  already: "今天已签到",
  unavailable: "当前不可签到",
  failed: "签到失败",
  attention: "需要处理",
};

/**
 * Account operations: credential renewal, status, check-in, batch.
 * Every operation on one account is serialized so rotating refresh tokens are
 * never used twice concurrently, and the resulting session is persisted at once.
 */
export class Engine {
  constructor({ store, config, fetchImpl = globalThis.fetch, log = console }) {
    this.store = store;
    this.config = config;
    this.fetchImpl = fetchImpl;
    this.log = log;
    this.locks = new Map();
    this.pending = new Map();
    this.batch = { running: false, total: 0, done: 0, startedAt: null, finishedAt: null, results: [] };
    this.scheduler = null;
  }

  adapter(site) {
    const adapter = GATEWAYS[site?.gateway];
    if (!adapter) throw new GatewayError("attention", "站点网关类型未知");
    return adapter;
  }

  aheadMs() {
    return this.config.renewAheadMinutes * 60000;
  }

  /**
   * How long before expiry to renew. Short-lived tokens (e.g. 15-minute access
   * tokens) renew in their last quarter instead of on every call.
   */
  aheadFor(expiresAt, issuedAt) {
    const configured = this.aheadMs();
    if (!expiresAt || !issuedAt || expiresAt <= issuedAt) return configured;
    return Math.min(configured, Math.max(60000, (expiresAt - issuedAt) / 4));
  }

  /** Serialize work per account. */
  async exclusive(accountId, work) {
    const previous = this.locks.get(accountId) || Promise.resolve();
    let release;
    const current = new Promise((resolve) => { release = resolve; });
    const chained = previous.then(() => current);
    this.locks.set(accountId, chained);
    await previous;
    try {
      return await work();
    } finally {
      release();
      if (this.locks.get(accountId) === chained) this.locks.delete(accountId);
    }
  }

  isBusy(accountId) {
    return this.locks.has(accountId);
  }

  context(account, { ephemeral = false } = {}) {
    const site = this.store.site(account.siteId);
    if (!site) throw new GatewayError("attention", "账号所属站点已被删除");
    const secrets = this.store.secrets(account);
    const notes = [];
    const remembered = new Set();
    const rememberSecrets = (...values) => {
      for (const value of values.flat(Infinity)) {
        if (typeof value === "string" && value) remembered.add(value);
      }
    };
    rememberSecrets(account.username, secrets.password, secrets.totp, secrets.accessToken, secrets.refreshToken,
      secrets.sessionId, secrets.cookies);
    let self;
    const safeMessage = (value) => {
      if (typeof value !== "string") return value;
      rememberSecrets(self?.session?.accessToken, self?.session?.refreshToken, self?.session?.sessionId,
        self?.session?.cookies?.toJSON());
      return [...remembered].sort((a, b) => b.length - a.length)
        .reduce((message, secret) => message.split(secret).join("[已隐藏]"), value);
    };
    // A one-off account is not in the store, so it must not share the pending map
    // with saved accounts: a stashed 2FA challenge would outlive the request and
    // be keyed by an id no user can ever see again.
    const pending = ephemeral ? new Map() : this.pending;
    self = {
      site,
      timezone: this.store.settings.timezone,
      timeoutMs: this.config.requestTimeoutMs,
      fetch: this.fetchImpl,
      creds: {
        authMode: account.authMode,
        username: account.username || "",
        password: secrets.password,
        totp: secrets.totp,
        userId: account.userId || "",
        // One-shot Turnstile answer for this call only; never persisted, never
        // logged, and cleared by the owning route after the operation settles.
        turnstile: "",
      },
      session: {
        accessToken: secrets.accessToken,
        refreshToken: secrets.refreshToken,
        cookies: new CookieJar(secrets.cookies),
        expiresAt: account.session?.expiresAt ? Date.parse(account.session.expiresAt) : 0,
        issuedAt: account.session?.issuedAt ? Date.parse(account.session.issuedAt) : 0,
        sessionId: secrets.sessionId || account.session?.sessionId || "",
        userId: account.identity?.userId || account.userId || "",
        email: account.identity?.email || "",
        username: account.identity?.username || "",
      },
      notes,
      ephemeral,
      rememberSecrets,
      safeMessage,
      note: (kind, ok, message) => notes.push({ kind, ok, message: safeMessage(message) }),
      setPending: (value) => {
        rememberSecrets(value);
        pending.set(account.id, value);
      },
      hasPending: () => {
        const value = pending.get(account.id);
        if (!value || value.expiresAt <= Date.now()) {
          pending.delete(account.id);
          return false;
        }
        return true;
      },
      clearPending: () => pending.delete(account.id),
      // Read without consuming: an invalid code must leave an unexpired flow
      // available for the next request.
      takePending: () => {
        const value = pending.get(account.id);
        if (!value || value.expiresAt <= Date.now()) {
          pending.delete(account.id);
          return null;
        }
        return value;
      },
    };
    return self;
  }

  persist(account, ctx) {
    // A concurrent replace must never checkpoint credentials into a detached
    // object. The import path holds the same account lock before swapping it.
    if (this.store.account(account.id) !== account) return;
    const s = ctx.session;
    this.store.setSecrets(account, {
      accessToken: s.accessToken || null,
      refreshToken: s.refreshToken || null,
      cookies: s.cookies.size ? s.cookies.toJSON() : null,
      sessionId: s.sessionId || null,
    });
    const now = new Date().toISOString();
    const sessionMeta = { ...(account.session || {}) };
    delete sessionMeta.sessionId;
    account.session = {
      ...sessionMeta,
      expiresAt: s.expiresAt ? new Date(s.expiresAt).toISOString() : null,
      issuedAt: s.issuedAt ? new Date(s.issuedAt).toISOString() : null,
    };
    for (const note of ctx.notes) {
      if (note.ok && note.kind === "refresh") account.session.lastRefreshAt = now;
      if (note.ok && note.kind === "login") account.session.lastLoginAt = now;
      this.store.record(account, note.kind, note.ok, note.message);
    }
    ctx.notes.length = 0;
    if (s.userId || s.email || s.username) {
      account.identity = { userId: s.userId || "", email: s.email || "", username: s.username || "" };
    }
  }

  /**
   * Make sure the account holds a usable session: renew ahead of expiry with the
   * refresh credential, fall back to a password login, keep a still-valid token
   * when renewal is only temporarily unavailable.
   */
  async ensure(ctx, adapter, { force = false, code = "" } = {}) {
    const s = ctx.session;
    const now = Date.now();
    if (ctx.hasPending?.()) {
      if (!code && !ctx.creds.totp) throw new GatewayError("attention", "该账号开启了两步验证：请输入验证码", { needCode: true });
      // The adapter owns pending-code/TOTP completion and clears its challenge
      // only after authentication succeeds. A Turnstile rejection keeps it live.
      await adapter.login(ctx, { code: String(code).trim() });
      return;
    }
    const has = adapter.hasSession(ctx);
    const expired = Boolean(s.expiresAt) && s.expiresAt <= now;
    const expiring = Boolean(s.expiresAt) && s.expiresAt - now < this.aheadFor(s.expiresAt, s.issuedAt);
    if (has && !expiring && !force) return;
    let lastError = null;
    if (adapter.canRefresh(ctx)) {
      try {
        await adapter.refresh(ctx);
        return;
      } catch (error) {
        lastError = error;
        if (error.kind !== "auth") {
          if (has && !expired && !force) return;
          throw error;
        }
      }
    }
    if (adapter.canLogin(ctx)) {
      await adapter.login(ctx, { code: String(code).trim() });
      return;
    }
    if (has && !expired && !force) return;
    if (lastError?.kind === "transient") throw lastError;
    throw new GatewayError("attention", ctx.creds.authMode === "token"
      ? "令牌已失效且无法续期：请重新填写令牌，或改用账号密码方式"
      : "登录已失效：请填写密码以便自动重新登录");
  }

  /** Run an authenticated call; on 401 renew once and repeat (a 401 means it never ran). */
  async authed(ctx, adapter, call, { code = "" } = {}) {
    await this.ensure(ctx, adapter, { code });
    try {
      return await call();
    } catch (error) {
      if (error.kind !== "auth") throw error;
      adapter.clearAccess(ctx);
      await this.ensure(ctx, adapter, { force: true });
      return call();
    }
  }

  setAttention(account, error, ctx = null) {
    const attention = error.kind === "attention";
    const message = ctx?.safeMessage ? ctx.safeMessage(error.message) : error.message;
    account.attention = attention ? message : null;
    account.attentionAt = attention ? new Date().toISOString() : null;
    account.needCode = Boolean(error.needCode || (ctx?.hasPending?.() && !ctx.creds.totp));
    account.needTurnstile = Boolean(error.needTurnstile);
    account.turnstileKind = account.needTurnstile && typeof error.turnstileKind === "string" ? error.turnstileKind : null;
  }

  clearAttention(account) {
    account.attention = null;
    account.attentionAt = null;
    account.needCode = false;
    account.needTurnstile = false;
    account.turnstileKind = null;
  }

  /** Fill the period facts a site does not publish from local knowledge. */
  completePeriod(account, confirmedAt = "") {
    account.status ||= {};
    if (!account.status.periodKey) account.status.periodKey = null;
    if (!account.status.checkedInAt && confirmedAt) account.status.checkedInAt = confirmedAt;
    // Do not infer the upstream cycle or reset from the dashboard timezone.
  }

  /** Append one confirmed check-in, at most once per local day. */
  confirmCheckin(account, at, rewardText) {
    const timezone = this.store.settings.timezone;
    const day = dayKey(Date.parse(at) || Date.now(), timezone);
    const newest = account.checkins?.[0];
    if (newest && dayKey(Date.parse(newest.at) || 0, timezone) === day) {
      newest.at = at;
      newest.periodKey = account.status?.periodKey || newest.periodKey || "";
      newest.rewardText = rewardText ?? newest.rewardText ?? null;
      account.lastCheckedInAt = at;
      return;
    }
    this.store.markCheckin(account, { at, periodKey: account.status?.periodKey || "", rewardText });
  }

  async readStatus(account, ctx, adapter, { code = "" } = {}) {
    const status = await this.authed(ctx, adapter, () => adapter.status(ctx), { code });
    account.status = status;
    account.statusAt = new Date().toISOString();
    return status;
  }

  async status(accountId) {
    return this.exclusive(accountId, async () => {
      const account = this.require(accountId);
      const ctx = this.context(account);
      const adapter = this.adapter(ctx.site);
      try {
        await this.readStatus(account, ctx, adapter);
        this.clearAttention(account);
      } catch (error) {
        this.setAttention(account, error, ctx);
        this.store.record(account, "status", false, ctx.safeMessage(error.message));
        throw error;
      } finally {
        ctx.creds.turnstile = "";
        this.persist(account, ctx);
        await this.store.save();
      }
      return account;
    });
  }

  /** Query, check in only when eligible, then confirm. Never repeats an uncertain POST. */
  async checkin(accountId, source = "manual", { turnstile = "" } = {}) {
    return this.exclusive(accountId, async () => {
      const account = this.require(accountId);
      const at = new Date().toISOString();
      let result = "failed";
      let message = "";
      let rewardText = null;
      let ctx = null;
      let confirmedAt = "";
      try {
        ctx = this.context(account);
        ctx.creds.turnstile = turnstile;
        ctx.rememberSecrets(turnstile);
        const adapter = this.adapter(ctx.site);
        const before = await this.readStatus(account, ctx, adapter);
        if (before.checkedIn) {
          result = "already";
          rewardText = before.todayRewardText;
          message = rewardText ? `今天已签到（${rewardText}）` : "今天已签到";
        } else if (!before.canCheckin) {
          result = "unavailable";
          message = before.message || "当前不可签到";
        } else {
          try {
            const done = await this.authed(ctx, adapter, () => adapter.checkin(ctx));
            result = "success";
            rewardText = done.rewardText;
            message = rewardText ? `签到成功 ${rewardText}` : "签到成功";
            confirmedAt = at;
          } catch (error) {
            if (error.kind === "already") {
              result = "already";
              message = "今天已签到";
              confirmedAt = at;
            } else if (error.kind === "transient") {
              // Outcome unknown: confirm by reading status instead of posting again.
              const after = await this.readStatus(account, ctx, adapter).catch(() => null);
              if (after?.checkedIn) {
                result = "success";
                rewardText = after.todayRewardText;
                message = "签到请求超时，但状态确认已签到";
                confirmedAt = at;
              } else {
                throw error;
              }
            } else {
              throw error;
            }
          }
          if (result === "success") {
            const after = await this.readStatus(account, ctx, adapter).catch(() => null);
            if (after?.todayRewardText && !rewardText) rewardText = after.todayRewardText;
          }
        }
        this.clearAttention(account);
      } catch (error) {
        result = error.kind === "attention" ? "attention" : error.kind === "disabled" ? "unavailable" : "failed";
        message = ctx?.safeMessage ? ctx.safeMessage(error.message) : error.message;
        this.setAttention(account, error, ctx);
      } finally {
        if (ctx) {
          ctx.creds.turnstile = "";
          this.persist(account, ctx);
        }
      }
      if (account.status) this.completePeriod(account, confirmedAt);
      if (confirmedAt) this.confirmCheckin(account, confirmedAt, rewardText);
      account.lastRun = { at, result, message: message || RESULT_TEXT[result], rewardText, source };
      const sourceText = source === "schedule" ? "定时" : source === "batch" ? "批量" : "手动";
      this.store.record(account, "checkin", result === "success" || result === "already",
        `${sourceText}：${message || RESULT_TEXT[result]}`);
      await this.store.save();
      return account;
    });
  }

  /** Force a fresh login (optionally completing a pending 2FA with a one-time code). */
  async login(accountId, { code = "", turnstile = "" } = {}) {
    return this.exclusive(accountId, async () => {
      const account = this.require(accountId);
      const ctx = this.context(account);
      ctx.creds.turnstile = turnstile;
      ctx.rememberSecrets?.(turnstile, code);
      const adapter = this.adapter(ctx.site);
      try {
        if (code || adapter.canLogin(ctx)) {
          await adapter.login(ctx, { code: String(code).trim() });
        } else {
          await this.ensure(ctx, adapter, { force: true });
        }
        await this.readStatus(account, ctx, adapter).catch((error) => {
          if (error.kind === "attention" || error.kind === "auth") throw error;
        });
        this.clearAttention(account);
      } catch (error) {
        this.setAttention(account, error, ctx);
        if (!ctx.notes.length) this.store.record(account, "login", false, ctx.safeMessage(error.message));
        throw error;
      } finally {
        ctx.creds.turnstile = "";
        this.persist(account, ctx);
        if (account.status) this.completePeriod(account);
        await this.store.save();
      }
      return account;
    });
  }

  /** Renew now: refresh credential first, password login second. */
  async renew(accountId, { turnstile = "" } = {}) {
    return this.exclusive(accountId, async () => {
      const account = this.require(accountId);
      const ctx = this.context(account);
      ctx.creds.turnstile = turnstile;
      ctx.rememberSecrets?.(turnstile);
      const adapter = this.adapter(ctx.site);
      try {
        await this.ensure(ctx, adapter, { force: true });
        this.clearAttention(account);
      } catch (error) {
        this.setAttention(account, error, ctx);
        if (!ctx.notes.length) this.store.record(account, "refresh", false, ctx.safeMessage(error.message));
        throw error;
      } finally {
        ctx.creds.turnstile = "";
        this.persist(account, ctx);
        await this.store.save();
      }
      return account;
    });
  }

  /** After saving: log in / validate, read identity and status. Returns { ok, message }. */
  async verify(accountId, options = {}) {
    return this.exclusive(accountId, () => this.verifyUnlocked(accountId, options));
  }

  /** The save route already owns exclusive(accountId); do not acquire it twice. */
  async verifyUnlocked(accountId, { turnstile = "", code = "" } = {}) {
    const account = this.require(accountId);
    let ctx = null;
    try {
      ctx = this.context(account);
      ctx.creds.turnstile = turnstile;
      ctx.rememberSecrets?.(turnstile, code);
      const adapter = this.adapter(ctx.site);
      await this.authed(ctx, adapter, () => adapter.identify(ctx), { code });
      await this.readStatus(account, ctx, adapter).catch((error) => {
        if (error.kind === "auth" || error.kind === "attention") throw error;
        account.status = null;
      });
      this.clearAttention(account);
      const who = ctx.session.email || ctx.session.username || (ctx.session.userId ? `ID ${ctx.session.userId}` : "");
      return { ok: true, message: who ? `验证通过：${who}` : "验证通过" };
    } catch (error) {
      this.setAttention(account, error, ctx);
      const message = ctx?.safeMessage ? ctx.safeMessage(error.message) : error.message;
      this.store.record(account, "login", false, message);
      return {
        ok: false, message, needCode: Boolean(account.needCode),
        needTurnstile: Boolean(error.needTurnstile), turnstileKind: account.turnstileKind || null,
      };
    } finally {
      if (ctx) {
        ctx.creds.turnstile = "";
        this.persist(account, ctx);
      }
      if (account.status) this.completePeriod(account);
      await this.store.save();
    }
  }

  /** Background renewal: keep every enabled account's session fresh. */
  async sweep() {
    for (const account of this.store.accounts) {
      if (account.enabled === false || this.isBusy(account.id)) continue;
      const site = this.store.site(account.siteId);
      if (!site) continue;
      const expiresAt = account.session?.expiresAt ? Date.parse(account.session.expiresAt) : 0;
      const issuedAt = account.session?.issuedAt ? Date.parse(account.session.issuedAt) : 0;
      const hasSession = this.store.hasSecret(account, "accessToken") || this.store.hasSecret(account, "cookies");
      const canLogin = Boolean(account.username) && this.store.hasSecret(account, "password");
      const expiring = expiresAt && expiresAt - Date.now() < this.aheadFor(expiresAt, issuedAt);
      const missing = !hasSession && canLogin;
      if (!expiring && !missing) continue;
      // Do not hammer a site while a human has to fix the account.
      if (account.attention && Date.now() - Date.parse(account.attentionAt || 0) < 6 * 3600000) continue;
      try {
        await this.renew(account.id);
      } catch (error) {
        this.log.warn?.(`[renew] ${account.id}: ${error.message}`);
      }
    }
    await this.store.save();
  }

  checkinAll() {
    if (this.batch.running) return this.batch;
    const targets = this.store.accounts.filter((account) => account.enabled !== false);
    this.batch = {
      running: true, total: targets.length, done: 0,
      startedAt: new Date().toISOString(), finishedAt: null, results: [],
    };
    void (async () => {
      for (const account of targets) {
        let updated = null;
        try {
          updated = await this.checkin(account.id, "batch");
        } catch (error) {
          this.log.error(`[batch] ${account.id}: ${error.message}`);
        }
        const site = this.store.site(account.siteId);
        this.batch.results.push({
          accountId: account.id,
          siteId: account.siteId,
          label: account.label || account.identity?.email || account.identity?.username
            || account.username || `ID ${account.userId || account.id}`,
          siteName: site?.name || "",
          gateway: site?.gateway || "",
          // Live status, so a result list rendered later still names the account.
          currentLabel: account.label || "",
          result: updated?.lastRun?.result || "failed",
          message: updated?.lastRun?.message || "签到失败",
          rewardText: updated?.lastRun?.rewardText || null,
          at: new Date().toISOString(),
        });
        this.batch.done += 1;
      }
      this.batch.running = false;
      this.batch.finishedAt = new Date().toISOString();
    })();
    return this.batch;
  }

  require(accountId) {
    const account = this.store.account(accountId);
    if (!account) throw new GatewayError("missing", "账号不存在");
    return account;
  }

  /** Public view: never includes secrets. */
  view(account) {
    const site = this.store.site(account.siteId);
    const has = {
      password: this.store.hasSecret(account, "password"),
      totp: this.store.hasSecret(account, "totp"),
      accessToken: this.store.hasSecret(account, "accessToken"),
      refreshToken: this.store.hasSecret(account, "refreshToken"),
      cookies: this.store.hasSecret(account, "cookies"),
    };
    const expiresAt = account.session?.expiresAt || null;
    const expiresMs = expiresAt ? Date.parse(expiresAt) : 0;
    const issuedMs = account.session?.issuedAt ? Date.parse(account.session.issuedAt) : 0;
    const now = Date.now();
    const hasSession = has.accessToken || has.cookies;
    const state = !hasSession ? "none"
      : expiresMs && expiresMs <= now ? "expired"
        : expiresMs && expiresMs - now < this.aheadFor(expiresMs, issuedMs) ? "expiring" : "valid";
    const canLogin = Boolean(account.username) && has.password;
    let autoRenew = null;
    if (site?.gateway === "sub2api" && has.refreshToken) autoRenew = canLogin ? "refresh+password" : "refresh";
    else if (site?.gateway === "newapi" && has.cookies
      && (this.store.hasSecret(account, "sessionId") || account.session?.sessionId)) autoRenew = canLogin ? "refresh+password" : "refresh";
    else if (canLogin) autoRenew = "password";
    return {
      id: account.id,
      siteId: account.siteId,
      label: account.label || "",
      enabled: account.enabled !== false,
      createdAt: account.createdAt,
      authMode: account.authMode,
      username: account.username || "",
      userId: account.userId || "",
      has,
      session: {
        state,
        expiresAt,
        autoRenew,
        lastRefreshAt: account.session?.lastRefreshAt || null,
        lastLoginAt: account.session?.lastLoginAt || null,
      },
      schedule: account.schedule || { enabled: false, time: "08:00", jitter: 0 },
      nextRunAt: account.nextRunAt || null,
      identity: account.identity || null,
      status: account.status || null,
      statusAt: account.statusAt || null,
      lastRun: account.lastRun || null,
      attention: account.attention || null,
      needCode: Boolean(account.needCode) && this.pending.has(account.id),
      needTurnstile: Boolean(account.needTurnstile),
      turnstileKind: account.needTurnstile ? (account.turnstileKind || null) : null,
      busy: this.isBusy(account.id),
      history: account.history || [],
      checkins: this.recentCheckins(account),
      lastCheckedInAt: account.lastCheckedInAt || null,
    };
  }

  /** Confirmed check-ins inside the 30-day window the drawer draws. */
  recentCheckins(account) {
    const timezone = this.store.settings.timezone;
    const since = Date.now() - CHECKIN_WINDOW_DAYS * 86400000;
    return (account.checkins || [])
      .filter((entry) => entry && entry.ok !== false && Date.parse(entry.at) >= since)
      .map((entry) => ({
        at: entry.at,
        day: dayKey(Date.parse(entry.at), timezone),
        periodKey: entry.periodKey || "",
        rewardText: entry.rewardText || null,
      }));
  }
}
