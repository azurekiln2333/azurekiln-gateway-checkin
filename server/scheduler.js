/**
 * Time-zone aware daily scheduling without external libraries.
 */

const formatters = new Map();

function formatter(timeZone) {
  if (!formatters.has(timeZone)) {
    formatters.set(timeZone, new Intl.DateTimeFormat("en-US", {
      timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit",
    }));
  }
  return formatters.get(timeZone);
}

export function isValidTimeZone(timeZone) {
  try {
    formatter(String(timeZone));
    return true;
  } catch {
    return false;
  }
}

export function zonedParts(ms, timeZone) {
  const parts = {};
  for (const { type, value } of formatter(timeZone).formatToParts(new Date(ms))) {
    if (type !== "literal") parts[type] = Number(value);
  }
  return parts;
}

function offsetAt(ms, timeZone) {
  const p = zonedParts(ms, timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(ms / 1000) * 1000;
}

/** Convert a wall-clock time in `timeZone` to a UTC epoch (ms). */
export function zonedToUtc({ year, month, day, hour = 0, minute = 0 }, timeZone) {
  const guess = Date.UTC(year, month - 1, day, hour, minute);
  const initialOffset = offsetAt(guess, timeZone);
  const first = guess - initialOffset;
  const second = guess - offsetAt(first, timeZone);
  // Preserve the base R15 gap rule without moving valid or repeated times.
  if (first !== second && offsetAt(second, timeZone) === initialOffset) {
    return Math.max(first, second);
  }
  return second;
}

export function dayKey(ms, timeZone) {
  const p = zonedParts(ms, timeZone);
  return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}

export function parseClock(value) {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(value || ""));
  return match ? { hour: Number(match[1]), minute: Number(match[2]) } : null;
}

/**
 * Next run strictly after `now`: today's HH:MM (plus a random delay of
 * 0..jitter minutes) if still ahead, otherwise tomorrow's. Keep the public
 * number/null return value; the scheduler also retains the nominal local date.
 */
export function nextRunAt(clock, timeZone, now = Date.now(), jitterMinutes = 0, random = Math.random, options = {}) {
  return nextRunPlan(clock, timeZone, now, jitterMinutes, random, options)?.at ?? null;
}

function nextRunPlan(clock, timeZone, now, jitterMinutes, random, { previousRunAt = -Infinity } = {}) {
  const time = parseClock(clock);
  if (!time) return null;
  const jitterMs = Math.floor(random() * (Math.max(0, jitterMinutes) + 1)) * 60000;
  const today = zonedParts(now, timeZone);
  for (let add = 0; add < 3; add += 1) {
    const date = new Date(Date.UTC(today.year, today.month - 1, today.day + add));
    const scheduledAt = zonedToUtc({
      year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate(), ...time,
    }, timeZone);
    // R14 skips already-consumed nominal times, not the next local day's plan.
    if (scheduledAt <= previousRunAt) continue;
    const at = scheduledAt + jitterMs;
    if (at > now) return { at, date: date.toISOString().slice(0, 10) };
  }
  return null;
}

const RETRY_DELAYS_MIN = [5, 15, 45];

export class Scheduler {
  constructor({ engine, store, config, log = console, cluster = null }) {
    this.engine = engine;
    this.store = store;
    this.config = config;
    this.log = log;
    this.cluster = cluster;
    this.timers = [];
    this.running = new Set();
    this.runningDates = new Map();
    this.lastSweep = 0;
  }

  start() {
    for (const account of this.store.accounts) {
      if (account.schedule?.enabled && !account.nextRunAt) this.reschedule(account, { save: false });
    }
    this.store.save().catch((error) => this.log.error(`[scheduler] ${error.message}`));
    const tick = () => void this.tick().catch((error) => this.log.error(`[scheduler] ${error.message}`));
    this.timers.push(setInterval(tick, 20000));
    // First tick shortly after start: catches up on runs missed while stopped.
    this.timers.push(setTimeout(tick, 3000));
    for (const timer of this.timers) timer.unref?.();
  }

  stop() {
    for (const timer of this.timers) {
      clearInterval(timer);
      clearTimeout(timer);
    }
    this.timers = [];
  }

  reschedule(account, { save = true, after = Date.now(), previousRunAt } = {}) {
    const plan = account.schedule?.enabled && account.enabled !== false
      ? nextRunPlan(account.schedule.time, this.store.settings.timezone, after,
        account.schedule.jitter || 0, Math.random, { previousRunAt }) : null;
    account.nextRunAt = plan ? new Date(plan.at).toISOString() : null;
    account.scheduleRunDate = plan?.date ?? null;
    account.retry = 0;
    if (save) return this.store.save();
  }

  rescheduleAll({ save = true } = {}) {
    for (const account of this.store.accounts) this.reschedule(account, { save: false });
    if (save) return this.store.save();
  }

  async tick() {
    // Standby nodes only replicate data: they never run check-ins, renewals or daily summaries.
    if (this.cluster && !this.cluster.isCheckinCore()) {
      this.lastSweep = Date.now();
      return;
    }
    const now = Date.now();
    for (const account of [...this.store.accounts]) {
      // R14 rechecks due time after awaiting an earlier account in this tick.
      const previousRunAt = Date.parse(account.nextRunAt);
      if (account.enabled === false || !account.schedule?.enabled
          || !(previousRunAt <= now) || this.running.has(account.id)) continue;
      this.running.add(account.id);
      // A timezone/plan edit may replace the live date while this run awaits.
      this.runningDates.set(account.id, account.scheduleRunDate || null);
      try {
        const updated = await this.engine.checkin(account.id, "schedule");
        const result = updated?.lastRun?.result;
        const retry = account.retry || 0;
        if (result === "failed" && retry < RETRY_DELAYS_MIN.length) {
          account.nextRunAt = new Date(Date.now() + RETRY_DELAYS_MIN[retry] * 60000).toISOString();
          account.retry = retry + 1;
          await this.store.save();
        } else {
          await this.reschedule(account, { previousRunAt });
        }
      } catch (error) {
        this.log.error(`[scheduler] ${account.id}: ${error.message}`);
        if (error.code === "STORE_WRITE_FAILED") throw error;
        await this.reschedule(account, { previousRunAt });
      } finally {
        this.running.delete(account.id);
        this.runningDates.delete(account.id);
      }
    }
    const sweepEvery = this.config.renewIntervalMinutes * 60000;
    if (now - this.lastSweep >= sweepEvery) {
      this.lastSweep = now;
      await this.engine.sweep().catch((error) => this.log.error(`[renew] ${error.message}`));
    }
    await this.engine.notifications?.tick(now);
  }
}
