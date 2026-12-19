import { CookieJar, protectFetch, SecretScope } from "./http.js";
import { GatewayError } from "./gateways/common.js";
import { sub2api } from "./gateways/sub2api.js";
import { newapi } from "./gateways/newapi.js";
import { dayKey } from "./scheduler.js";
import { telegramSecrets } from "./telegram-auth.js";

export const GATEWAYS = { sub2api, newapi };
export const hasGateway = (id) => typeof id === "string" && Object.hasOwn(GATEWAYS, id);

const CHECKIN_WINDOW_DAYS = 30;
const BATCH_DELAY_MS = 3000;
const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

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
  constructor({ store, config, fetchImpl = globalThis.fetch, log = console, sleep = defaultSleep }) {
    this.store = store;
    this.config = config;
    this.fetchImpl = fetchImpl;
    this.log = log;
    this.sleep = sleep;
    this.locks = new Map();
    this.pending = new Map();
    this.batch = { running: false, total: 0, done: 0, startedAt: null, finishedAt: null, results: [] };
    this.scheduler = null;
    this.notifications = null;
  }

  adapter(site) {
    if (!hasGateway(site?.gateway)) throw new GatewayError("attention", "站点网关类型未知");
    return GATEWAYS[site.gateway];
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

  livePending(accountId) {
    const pending = this.pending.get(accountId);
    if (pending && pending.expiresAt > Date.now()) return pending;
    this.pending.delete(accountId);
    return null;
  }

  context(account, { ephemeral = false } = {}) {
    const liveSite = this.store.site(account.siteId);
    if (!liveSite) throw new GatewayError("attention", "账号所属站点已被删除");
    const site = ephemeral ? structuredClone(liveSite) : liveSite;
    const pending = ephemeral ? new Map() : this.pending;
    const livePending = () => {
      const value = pending.get(account.id);
      if (value && value.expiresAt > Date.now()) return value;
      pending.delete(account.id);
      return null;
    };
    const secrets = this.store.secrets(account);
    const notes = [];
    const scope = new SecretScope();
    const ctx = {
      ephemeral,
      site,
      timezone: this.store.settings.timezone,
      timeoutMs: this.config.requestTimeoutMs,
      creds: {
        authMode: account.authMode,
        username: account.username || "",
        password: secrets.password,
        totp: secrets.totp,
        userId: account.userId || "",
        turnstile: "",
        telegram: null,
      },
      session: {
        accessToken: secrets.accessToken,
        refreshToken: secrets.refreshToken,
        cookies: new CookieJar(secrets.cookies),
        expiresAt: account.session?.expiresAt ? Date.parse(account.session.expiresAt) : 0,
        issuedAt: account.session?.issuedAt ? Date.parse(account.session.issuedAt) : 0,
        sessionId: secrets.sessionId || account.session?.sessionId || "",
        source: account.session?.source || "",
        userId: account.identity?.userId || account.userId || "",
        email: account.identity?.email || "",
        username: account.identity?.username || "",
      },
      mark: { ...(account.mark || {}) },
      notes,
      note: (kind, ok, message) => notes.push({ kind, ok, message }),
      setPending: (value) => {
        scope.remember(value?.type === "legacy" ? "" : value?.token);
        return pending.set(account.id, value);
      },
      hasPending: () => Boolean(livePending()),
      clearPending: () => pending.delete(account.id),
      takePending: () => {
        const value = livePending();
        scope.remember(value?.type === "legacy" ? "" : value?.token);
        return value;
      },
    };
    const collect = () => {
      scope.remember(secrets, ctx.creds.password, ctx.creds.totp, ctx.creds.turnstile,
        ctx.creds.telegram?.hash || "",
        ctx.session.accessToken, ctx.session.refreshToken, ctx.session.sessionId, ctx.session.cookies.toJSON());
      const value = pending.get(account.id);
      if (value?.type !== "legacy") scope.remember(value?.token);
      return scope;
    };
    ctx.fetch = protectFetch(this.fetchImpl, collect);
    ctx.rememberSecrets = (...values) => scope.remember(...values);
    ctx.safeMessage = (message) => collect().safeMessage(message);
    ctx.safeValue = (value) => collect().safeValue(value);
    ctx.safeError = (error) => collect().safeError(error);
    let unprotect = ephemeral ? null : this.store.protect?.(account, collect());
    ctx.clearSecrets = () => {
      ctx.scrub?.();
      unprotect?.();
      unprotect = null;
      scope.clear();
    };
    ctx.scrub = () => { if (!ephemeral) this.store.scrub?.(account, collect()); };
    ctx.checkpoint = async () => {
      // Preview/one-shot contexts must never write durable state or activity.
      if (ephemeral || this.store.account(account.id) !== account) return;
      this.persist(account, ctx);
      await this.store.save();
    };
    return ctx;
  }

  persist(account, ctx) {
    if (ctx.ephemeral || this.store.account(account.id) !== account) return;
    const s = ctx.session;
    this.store.setSecrets(account, {
      accessToken: s.accessToken || null,
      refreshToken: s.refreshToken || null,
      cookies: s.cookies.size ? s.cookies.toJSON() : null,
      sessionId: s.sessionId || null,
    });
    const now = new Date().toISOString();
    account.session = {
      ...(account.session || {}),
      expiresAt: s.expiresAt ? new Date(s.expiresAt).toISOString() : null,
      issuedAt: s.issuedAt ? new Date(s.issuedAt).toISOString() : null,
    };
    if (s.source) account.session.source = s.source;
    else delete account.session.source;
    delete account.session.sessionId;
    for (const note of ctx.notes) {
      if (note.ok && note.kind === "refresh") account.session.lastRefreshAt = now;
      if (note.ok && note.kind === "login") account.session.lastLoginAt = now;
      this.store.record(account, note.kind, note.ok, ctx.safeMessage(note.message));
    }
    ctx.notes.length = 0;
    if (s.userId || s.email || s.username) {
      account.identity = ctx.safeValue({ userId: s.userId || "", email: s.email || "", username: s.username || "" });
    }
    if (Object.keys(ctx.mark).length) {
      const { siteInfo, ...mark } = ctx.mark;
      if (Object.keys(mark).length) account.mark = mark;
    }
    // Keep the mark inside the checkpoint's scrub-and-save boundary.
    ctx.mark.siteInfo = false;
    ctx.scrub();
  }

  async finish(account, ctx) {
    try {
      if (ctx) {
        ctx.creds.turnstile = "";
        ctx.creds.telegram = null;
        this.persist(account, ctx);
      }
      await this.store.save();
    } finally {
      ctx?.clearSecrets();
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
    if (ctx.hasPending()) {
      if (!code && !ctx.creds.totp) throw new GatewayError("attention", "该账号开启了两步验证：请输入验证码", { needCode: true });
      await adapter.login(ctx, { code: String(code).trim() });
      await ctx.checkpoint();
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
        await ctx.checkpoint();
        return;
      } catch (error) {
        if (error.code === "STORE_WRITE_FAILED") throw error;
        lastError = error;
        if (error.kind !== "auth") {
          if (has && !expired && !force) return;
          throw error;
        }
      }
    }
    if (adapter.canLogin(ctx)) {
      await adapter.login(ctx, { code: String(code).trim() });
      await ctx.checkpoint();
      return;
    }
    if (has && !expired && !force) return;
    if (lastError?.kind === "transient") throw lastError;
    throw new GatewayError("attention", ctx.session.source === "telegram"
      ? "Telegram 授权已失效且无法续期：请编辑账号重新进行 Telegram 授权"
      : ctx.creds.authMode === "token"
        ? "令牌已失效且无法续期：请重新填写令牌，或改用账号密码方式"
        : "登录已失效：请填写密码以便自动重新登录");
  }

  /** Renew and retry an authenticated read once; one-shot callbacks opt out. */
  async authed(ctx, adapter, call, { code = "", retryAuth = true } = {}) {
    await this.ensure(ctx, adapter, { code });
    try {
      return await call();
    } catch (error) {
      if (error.kind !== "auth" || !retryAuth) throw error;
      adapter.clearAccess(ctx);
      await this.ensure(ctx, adapter, { force: true });
      return call();
    }
  }

  captureNotification(account, result, source, ctx, message, scheduleRunDate) {
    try {
      return this.notifications?.captureResult(account, result, source, {
        message, scheduleRunDate,
        safeMessage: ctx?.safeMessage ? (value) => ctx.safeMessage(value) : undefined,
      });
    } catch {
      this.log.warn?.("[notifications] 通知处理失败");
      return null;
    }
  }

  /** Only detached outcomes cross the operation's secret-scope lifetime. */
  notifyResult(account, result, source, outcome) {
    if (!outcome) return;
    try {
      this.notifications?.enqueueResult(account, result, source, { outcome });
    } catch {
      this.log.warn?.("[notifications] 通知处理失败");
    }
  }

  setAttention(account, error, ctx = null) {
    const attention = error.kind === "attention";
    account.attention = attention ? (ctx?.safeMessage ? ctx.safeMessage(error.message) : error.message) : null;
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

  completePeriod(account, confirmedAt = "") {
    account.status ||= {};
    if (!account.status.periodKey) account.status.periodKey = null;
    if (!account.status.checkedInAt && confirmedAt) account.status.checkedInAt = confirmedAt;
  }

  confirmCheckin(account, at, rewardText) {
    // The POST confirmed the result even if the immediate read failed or lagged.
    // A later explicit read replaces both this status and the background cache.
    account.statusAt = at;
    account.status.checkedIn = true;
    account.status.canCheckin = false;
    if (rewardText) account.status.todayRewardText = rewardText;
    this.rememberCheckin(account, account.status, at);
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
    account.status = ctx.safeValue(status);
    account.statusAt = new Date().toISOString();
    // persist() publishes this session identity after the read. Bind the same
    // projection now so a fresh confirmation survives that publication, while
    // a later renewal into another identity cannot reuse its cached check-in.
    const identity = ctx.safeValue({ userId: ctx.session.userId || "", email: ctx.session.email || "", username: ctx.session.username || "" });
    this.rememberCheckin(account, account.status, account.statusAt, identity);
    return account.status;
  }

  checkinBinding(account, identity = account.identity) {
    const site = this.store.site(account.siteId);
    if (!site) return null;
    return JSON.stringify([account.siteId, site.gateway, site.baseUrl, Boolean(site.info?.loginCheckin),
      account.authMode, account.username || "", account.userId || "",
      identity?.userId || "", identity?.email || "", identity?.username || ""]);
  }

  rememberCheckin(account, status, at, identity = account.identity) {
    account.checkinCache = { at, checkedIn: status.checkedIn === true,
      nextResetAt: status.nextResetAt || null, rewardText: status.todayRewardText || null,
      binding: this.checkinBinding(account, identity) };
  }

  currentStatus(account, now = Date.now()) {
    const cached = account.checkinCache;
    const readAt = Date.parse(account.statusAt || "");
    if (!account.status || !Number.isFinite(readAt) || readAt > now) return null;
    if (cached && (!cached.binding || cached.binding !== this.checkinBinding(account))) return null;
    const resetAt = Date.parse(account.status.nextResetAt || "");
    const valid = Number.isFinite(resetAt) ? now < resetAt
      : dayKey(readAt, this.store.settings.timezone) === dayKey(now, this.store.settings.timezone);
    return valid ? account.status : null;
  }

  /** Background suppression follows the configured scheduling day, not an inferred site clock. */
  checkedInForBackground(account, now = Date.now()) {
    // Existing installations already have confirmed status/statusAt. Bind that
    // saved fact once instead of issuing a migration-time upstream query.
    const cached = account.checkinCache || (account.status?.checkedIn === true ? {
      at: account.statusAt, checkedIn: true, nextResetAt: account.status.nextResetAt,
      rewardText: account.status.todayRewardText || null, binding: this.checkinBinding(account),
    } : null);
    const readAt = Date.parse(cached?.at || "");
    if (!cached?.checkedIn || !account.status || !Number.isFinite(readAt) || readAt > now
      || !cached.binding || cached.binding !== this.checkinBinding(account)) return false;
    const resetAt = Date.parse(cached.nextResetAt || "");
    if (cached.nextResetAt && !Number.isFinite(resetAt)) return false;
    const valid = Number.isFinite(resetAt) ? readAt < resetAt && now < resetAt
      : dayKey(readAt, this.store.settings.timezone) === dayKey(now, this.store.settings.timezone);
    if (valid && !account.checkinCache) account.checkinCache = cached;
    return valid;
  }

  async status(accountId, { daily = false } = {}) {
    return this.exclusive(accountId, async () => {
      const account = this.require(accountId);
      if (daily) {
        if (account.enabled === false || account.attention || account.needCode || account.needTurnstile
          || this.livePending(account.id) || this.currentStatus(account) || this.checkedInForBackground(account)) return account;
        if (!this.store.hasSecret(account, "accessToken") && !this.store.hasSecret(account, "cookies")) return account;
        const day = dayKey(Date.now(), this.store.settings.timezone);
        const binding = this.checkinBinding(account);
        const resetAt = Date.parse(account.status?.nextResetAt || "");
        const previous = account.dailyAttempt;
        // Only a reset after the last attempt can reopen the same scheduling day.
        const crossedReset = resetAt > Date.parse(account.statusAt || "") && resetAt <= Date.now()
          && resetAt > (previous?.at ?? 0);
        if (previous?.day === day && previous.binding === binding && !crossedReset) return account;
        account.dailyAttempt = { day, binding, at: Date.now() };
      }
      const ctx = this.context(account);
      const adapter = this.adapter(ctx.site);
      try {
        await this.readStatus(account, ctx, adapter);
        this.clearAttention(account);
      } catch (error) {
        ctx.safeError(error);
        this.setAttention(account, error, ctx);
        this.store.record(account, "status", false, error.message);
        throw error;
      } finally {
        if (daily) account.dailyAttempt.binding = this.checkinBinding(account, ctx.session);
        const outcome = account.attention ? this.captureNotification(account, "attention", "status", ctx, account.attention) : null;
        await this.finish(account, ctx);
        this.notifyResult(account, "attention", "status", outcome);
      }
      return account;
    });
  }

  /** Query, check in only when eligible, then confirm. Never repeats an uncertain POST. */
  async checkin(accountId, source = "manual", { turnstile = "", beforeAttempt } = {}) {
    // A reschedule while waiting on the lock must not relabel this occurrence.
    const scheduleRunDate = source === "schedule" ? this.store.account(accountId)?.scheduleRunDate ?? null : null;
    return this.exclusive(accountId, async () => {
      const account = this.require(accountId);
      let at = new Date().toISOString();
      let result = "failed";
      let message = "";
      let rewardText = null;
      let ctx = null;
      let confirmedAt = "";
      try {
        try {
          if (this.checkedInForBackground(account)) {
            result = "already";
            rewardText = account.checkinCache.rewardText;
            message = "今天已签到，已跳过上游请求";
          } else {
            await beforeAttempt?.();
            at = new Date().toISOString();
            ctx = this.context(account);
            ctx.creds.turnstile = turnstile;
            ctx.rememberSecrets(turnstile);
            const adapter = this.adapter(ctx.site);
            const cached = this.currentStatus(account);
            const before = cached?.canCheckin && !cached.checkedIn ? cached : await this.readStatus(account, ctx, adapter);
            if (before.checkedIn) {
              result = "already";
              rewardText = before.todayRewardText;
              message = rewardText ? `今天已签到（${rewardText}）` : "今天已签到";
            } else if (!before.canCheckin) {
              result = "unavailable";
              message = before.message || "当前不可签到";
            } else {
              try {
                const done = await this.authed(ctx, adapter, () => adapter.checkin(ctx), { retryAuth: false });
                result = "success";
                if (done.periodKey) account.status.periodKey = ctx.safeMessage(done.periodKey);
                rewardText = ctx.safeMessage(done.rewardText);
                message = rewardText ? `签到成功 ${rewardText}` : "签到成功";
                confirmedAt = new Date().toISOString();
              } catch (error) {
                if (error.kind === "already") {
                  result = "already";
                  message = "今天已签到";
                  confirmedAt = new Date().toISOString();
                } else if (error.kind === "transient") {
                  // Outcome unknown: confirm by reading status instead of posting again.
                  const after = await this.confirmStatus(account, ctx, adapter);
                  if (after?.checkedIn) {
                    result = "success";
                    rewardText = after.todayRewardText;
                    message = "签到请求超时，但状态确认已签到";
                    confirmedAt = new Date().toISOString();
                  } else {
                    throw error;
                  }
                } else {
                  throw error;
                }
              }
            }
            this.clearAttention(account);
          }
        } catch (error) {
          ctx?.safeError(error);
          if (error.code === "STORE_WRITE_FAILED") throw error;
          result = error.kind === "attention" ? "attention" : error.kind === "disabled" ? "unavailable" : "failed";
          message = error.message;
          this.setAttention(account, error, ctx);
        } finally {
          if (ctx) {
            ctx.creds.turnstile = "";
            this.persist(account, ctx);
          }
        }
        if (account.status) this.completePeriod(account, confirmedAt);
        if (confirmedAt) this.confirmCheckin(account, confirmedAt, rewardText);
        account.lastRun = { at, result, message: ctx?.safeMessage(message || RESULT_TEXT[result]) ?? (message || RESULT_TEXT[result]), rewardText, source };
        const sourceText = source === "schedule" ? "定时" : source === "batch" ? "批量" : "手动";
        this.store.record(account, "checkin", result === "success" || result === "already",
          `${sourceText}：${message || RESULT_TEXT[result]}`);
        const outcome = this.captureNotification(account, result, source, ctx, account.lastRun.message, scheduleRunDate);
        await this.store.save({ notificationDaily: outcome?.daily });
        this.notifyResult(account, result, source, outcome);
        return account;
      } finally {
        ctx?.clearSecrets();
      }
    });
  }

  async confirmStatus(account, ctx, adapter) {
    try {
      return await this.readStatus(account, ctx, adapter);
    } catch (error) {
      if (error.code === "STORE_WRITE_FAILED") throw error;
      return null;
    }
  }

  /** Force a fresh login (optionally completing a pending 2FA with a one-time code). */
  async login(accountId, { code = "", turnstile = "" } = {}) {
    return this.exclusive(accountId, async () => {
      const account = this.require(accountId);
      const ctx = this.context(account);
      ctx.rememberSecrets(ctx.creds.turnstile, turnstile, String(code).trim());
      ctx.creds.turnstile = turnstile;
      const adapter = this.adapter(ctx.site);
      try {
        if (code || adapter.canLogin(ctx)) {
          await adapter.login(ctx, { code: String(code).trim() });
          await ctx.checkpoint();
        } else {
          await this.ensure(ctx, adapter, { force: true });
        }
        await this.readStatus(account, ctx, adapter).catch((error) => {
          if (error.code === "STORE_WRITE_FAILED" || error.kind === "attention" || error.kind === "auth") throw error;
        });
        this.clearAttention(account);
      } catch (error) {
        ctx.safeError(error);
        this.setAttention(account, error, ctx);
        if (!ctx.notes.length) this.store.record(account, "login", false, error.message);
        throw error;
      } finally {
        if (account.status) this.completePeriod(account);
        const outcome = account.attention ? this.captureNotification(account, "attention", "login", ctx, account.attention) : null;
        await this.finish(account, ctx);
        this.notifyResult(account, "attention", "login", outcome);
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
      ctx.rememberSecrets(turnstile);
      const adapter = this.adapter(ctx.site);
      try {
        await this.ensure(ctx, adapter, { force: true });
        this.clearAttention(account);
      } catch (error) {
        ctx.safeError(error);
        this.setAttention(account, error, ctx);
        if (!ctx.notes.length) this.store.record(account, "refresh", false, error.message);
        throw error;
      } finally {
        const outcome = account.attention ? this.captureNotification(account, "attention", "renew", ctx, account.attention) : null;
        await this.finish(account, ctx);
        this.notifyResult(account, "attention", "renew", outcome);
      }
      return account;
    });
  }

  /** After saving: log in / validate, read identity and status. Returns { ok, message }. */
  async verify(accountId, options = {}) {
    return this.exclusive(accountId, () => this.verifyUnlocked(accountId, options));
  }

  /** Caller already owns this account's exclusive lock (e.g. an atomic edit). */
  async verifyUnlocked(accountId, { turnstile = "", code = "", telegramAuth = null, telegramRaw = "" } = {}) {
    const account = this.require(accountId);
    const previousBinding = account.checkinCache?.binding || this.checkinBinding(account);
    let ctx = null;
    try {
      ctx = this.context(account);
      ctx.creds.turnstile = turnstile;
      ctx.rememberSecrets(turnstile, code);
      if (telegramAuth) {
        ctx.creds.telegram = telegramAuth;
        ctx.rememberSecrets(...telegramSecrets(telegramRaw, telegramAuth));
      }
      const adapter = this.adapter(ctx.site);
      if (!ctx.hasPending() && adapter.canLogin(ctx) && !adapter.hasSession(ctx)) {
        await adapter.login(ctx, { code: String(code).trim() });
        await ctx.checkpoint();
      }
      await this.authed(ctx, adapter, () => adapter.identify(ctx), { code });
      await this.readStatus(account, ctx, adapter).catch((error) => {
        if (error.code === "STORE_WRITE_FAILED" || error.kind === "auth" || error.kind === "attention") throw error;
        const identity = { userId: ctx.session.userId, email: ctx.session.email, username: ctx.session.username };
        if (previousBinding !== this.checkinBinding(account, identity)) {
          account.status = null;
          account.statusAt = null;
          delete account.checkinCache;
        }
      });
      this.clearAttention(account);
      const who = ctx.session.email || ctx.session.username || (ctx.session.userId ? `ID ${ctx.session.userId}` : "");
      return { ok: true, message: ctx.safeMessage(who ? `验证通过：${who}` : "验证通过") };
    } catch (error) {
      ctx?.safeError(error);
      this.setAttention(account, error, ctx);
      this.store.record(account, "login", false, error.message);
      return { ok: false, message: error.message, needCode: Boolean(account.needCode),
        needTurnstile: Boolean(account.needTurnstile), turnstileKind: account.turnstileKind || null };
    } finally {
      if (ctx) ctx.creds.telegram = null;
      if (account.status) this.completePeriod(account);
      const outcome = account.attention ? this.captureNotification(account, "attention", "verify", ctx, account.attention) : null;
      await this.finish(account, ctx);
      this.notifyResult(account, "attention", "verify", outcome);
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
    // Recheck eligibility under the account lock, including after a manual action.
    for (const account of [...this.store.accounts]) {
      if (account.enabled === false || this.isBusy(account.id) || !this.store.site(account.siteId)) continue;
      try {
        await this.status(account.id, { daily: true });
      } catch (error) {
        if (error.code === "STORE_WRITE_FAILED") throw error;
        this.log.warn?.(`[daily-status] ${account.id}: ${error.message}`);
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
      let attempted = false;
      for (let index = 0; index < targets.length; index += 1) {
        const account = targets[index];
        let updated = null;
        try {
          updated = await this.checkin(account.id, "batch", { beforeAttempt: async () => {
            if (attempted) await this.sleep(BATCH_DELAY_MS);
            attempted = true;
          } });
        } catch (error) {
          this.log.error(`[batch] ${account.id}: ${error.message}`);
        }
        const site = this.store.site(account.siteId);
        this.batch.results.push({
          accountId: account.id,
          siteId: account.siteId,
          label: account.label || account.identity?.email || account.identity?.username || account.username || `ID ${account.userId || account.id}`,
          siteName: site?.name || "",
          gateway: site?.gateway || "",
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
    this.store.scrub?.(account);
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
    // Older saves could retain a pre-submit status beside a verified confirmation.
    // Reuse it only for this account and period, without rewriting stored history.
    let status = account.status || null;
    let statusAt = account.statusAt || null;
    if (status && !status.checkedIn && account.checkinCache?.checkedIn && this.checkedInForBackground(account, now)) {
      const { at, rewardText } = account.checkinCache;
      status = { ...status, checkedIn: true, canCheckin: false, checkedInAt: status.checkedInAt || at,
        todayRewardText: rewardText ?? status.todayRewardText };
      statusAt = at;
    }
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
        issuedAt: account.session?.issuedAt || null,
        autoRenew,
        source: account.session?.source || null,
        lastRefreshAt: account.session?.lastRefreshAt || null,
        lastLoginAt: account.session?.lastLoginAt || null,
      },
      schedule: account.schedule || { enabled: false, time: "08:00", jitter: 0 },
      nextRunAt: account.nextRunAt || null,
      identity: account.identity || null,
      status,
      statusAt,
      lastRun: account.lastRun || null,
      attention: account.attention || null,
      needCode: Boolean(account.needCode) && Boolean(this.livePending(account.id)),
      needTurnstile: Boolean(account.needTurnstile),
      turnstileKind: account.needTurnstile ? (account.turnstileKind || null) : null,
      busy: this.isBusy(account.id),
      history: account.history || [],
      checkins: this.recentCheckins(account),
      lastCheckedInAt: account.lastCheckedInAt || null,
    };
  }

  recentCheckins(account) {
    const timezone = this.store.settings.timezone;
    const since = Date.now() - CHECKIN_WINDOW_DAYS * 86400000;
    return (account.checkins || []).filter((entry) => entry && entry.ok !== false && Date.parse(entry.at) >= since)
      .map((entry) => ({ at: entry.at, day: dayKey(Date.parse(entry.at), timezone), periodKey: entry.periodKey || "", rewardText: entry.rewardText || null }));
  }
}
