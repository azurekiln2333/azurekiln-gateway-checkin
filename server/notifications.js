import { createHash } from "node:crypto";
import { requestJson } from "./http.js";
import { dayKey, parseClock, zonedParts } from "./scheduler.js";

const SIX_HOURS = 6 * 60 * 60 * 1000;
const CHANNELS = ["webhook", "telegram", "bark"];
const SECRET_FIELDS = { webhook: ["url", "headers"], telegram: ["botToken", "chatId"], bark: ["deviceKey"] };
const DEFAULT_EVENTS = { failure: true, attention: true, dailySummary: false, summaryTime: "20:00" };
// Only the built-in missing-code hints share a reason. Rejected codes and
// combined Turnstile requirements keep their own safe message/receipt.
const TWO_FACTOR_PROMPTS = [
  "该账号开启了两步验证：填写 2FA 密钥可全自动登录，或输入一次验证码",
  "该账号开启了两步验证：请输入一次验证码",
  "该账号开启了两步验证：请输入验证码",
];

function defaults() {
  return {
    channels: {
      webhook: { enabled: false, url: "", headers: "" },
      telegram: { enabled: false, botToken: "", chatId: "" },
      bark: { enabled: false, serverUrl: "", deviceKey: "" },
    },
    events: { ...DEFAULT_EVENTS }, dedup: {}, daily: {}, sent: {},
  };
}

function stringValue(value, label, { max = 8192, allowEmpty = false } = {}) {
  if (typeof value !== "string") throw new TypeError(`${label}格式不正确`);
  const result = value.trim();
  if (!allowEmpty && !result) throw new TypeError(`请填写${label}`);
  if (result.length > max || /[\u0000-\u001f\u007f]/.test(value)) throw new TypeError(`${label}格式不正确`);
  return result;
}

function validateUrl(value, label, { allowQuery = false } = {}) {
  const raw = stringValue(value, label);
  let url;
  try { url = new URL(raw); } catch { throw new TypeError(`${label}格式不正确`); }
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) {
    throw new TypeError(`${label}必须使用 HTTPS（本机调试地址可用 HTTP）`);
  }
  if (url.username || url.password || url.hash || (!allowQuery && url.search)) throw new TypeError(`${label}格式不正确`);
  return url.toString();
}

function open(box, value, fallback = "") {
  if (!value) return fallback;
  try {
    const text = box.open(value);
    return typeof fallback === "object" ? JSON.parse(text) : text;
  } catch { return fallback; }
}

function transportMessage(error) {
  if (error?.code === "REDIRECT") return "通知目标返回了重定向，已拒绝跟随";
  if (error?.code === "TIMEOUT") return "通知发送超时";
  if (error?.code === "TLS") return "通知目标 HTTPS 证书校验失败";
  if (error?.code === "NETWORK") return "无法连接通知目标";
  return "通知发送失败";
}

/** Owns the encrypted configuration and private delivery receipts, not settings. */
export class NotificationService {
  constructor({ store, config, fetchImpl = globalThis.fetch, now = Date.now, log = console }) {
    this.store = store;
    this.config = config;
    this.fetchImpl = fetchImpl;
    this.now = now;
    this.log = log;
    this.queue = Promise.resolve();
    this.configQueue = Promise.resolve();
    const base = defaults();
    const current = store.state.notifications || {};
    this.state = store.state.notifications = {
      channels: Object.fromEntries(CHANNELS.map((name) => [name, { ...base.channels[name], ...current.channels?.[name] }])),
      events: { ...base.events, ...current.events },
      dedup: current.dedup || {}, daily: current.daily || {}, sent: current.sent || {},
    };
  }

  view() {
    const { webhook, telegram, bark } = this.state.channels;
    return {
      channels: {
        webhook: { enabled: webhook.enabled, hasUrl: Boolean(webhook.url), hasHeaders: Boolean(webhook.headers) },
        telegram: { enabled: telegram.enabled, hasBotToken: Boolean(telegram.botToken), hasChatId: Boolean(telegram.chatId) },
        bark: { enabled: bark.enabled, serverUrl: bark.serverUrl, hasDeviceKey: Boolean(bark.deviceKey) },
      },
      events: { ...this.state.events },
    };
  }

  update(patch) {
    const input = structuredClone(patch);
    const commit = this.configQueue.then(async () => {
      const next = JSON.parse(JSON.stringify({ channels: this.state.channels, events: this.state.events }));
      this.applyPatch(next, input);
      await this.store.save({ notificationConfig: next });
      return this.view();
    });
    this.configQueue = commit.catch(() => {});
    return commit;
  }

  applyPatch(next, patch) {
    this.checkObject(patch, ["channels", "events"], "通知设置");
    if (patch.channels !== undefined) {
      this.checkObject(patch.channels, CHANNELS, "通知渠道");
      for (const [channel, value] of Object.entries(patch.channels)) this.applyChannel(next.channels[channel], value, channel);
    }
    if (patch.events !== undefined) {
      this.checkObject(patch.events, Object.keys(DEFAULT_EVENTS), "通知事件");
      for (const [key, value] of Object.entries(patch.events)) {
        if (key === "summaryTime") {
          if (typeof value !== "string" || !parseClock(value)) throw new TypeError("汇总时间格式应为 HH:MM");
        } else if (typeof value !== "boolean") throw new TypeError("通知开关格式不正确");
        next.events[key] = value;
      }
    }
  }

  checkObject(value, keys, label) {
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new TypeError(`${label}格式不正确`);
    if (Object.keys(value).some((key) => !keys.includes(key))) throw new TypeError(`${label}包含未知字段`);
  }

  applyChannel(target, patch, channel) {
    this.checkObject(patch, ["enabled", ...SECRET_FIELDS[channel], ...(channel === "bark" ? ["serverUrl"] : [])], "通知渠道");
    if (patch.enabled !== undefined) {
      if (typeof patch.enabled !== "boolean") throw new TypeError("通知开关格式不正确");
      target.enabled = patch.enabled;
    }
    for (const field of SECRET_FIELDS[channel]) {
      const value = patch[field];
      if (value === undefined || value === "") continue;
      if (value === null) { target[field] = ""; continue; }
      let parsed;
      if (field === "headers") {
        this.checkObject(value, Object.keys(value || {}), "自定义 Header");
        if (!Object.keys(value).length) continue;
        parsed = JSON.stringify(this.validateHeaders(value));
      } else if (field === "url") parsed = validateUrl(value, "Webhook 地址", { allowQuery: true });
      else if (field === "botToken") {
        parsed = stringValue(value, "Bot Token", { max: 1024 });
        if (!/^\d{1,32}:[A-Za-z0-9_-]{1,512}$/.test(parsed)) throw new TypeError("Bot Token 格式不正确");
      } else if (field === "chatId") {
        parsed = stringValue(value, "Chat ID", { max: 128 });
        if (!/^(?:-?\d+|@[A-Za-z0-9_]+)$/.test(parsed)) throw new TypeError("Chat ID 格式不正确");
      } else parsed = stringValue(value, "Device Key", { max: 1024 });
      target[field] = this.store.box.seal(parsed);
    }
    if (channel === "bark" && patch.serverUrl !== undefined && patch.serverUrl !== "") {
      target.serverUrl = patch.serverUrl === null ? "" : validateUrl(patch.serverUrl, "Bark 服务器地址").replace(/\/+$/, "");
    }
  }

  validateHeaders(headers) {
    const out = {};
    const forbidden = new Set(["connection", "content-length", "cookie", "host", "proxy-authorization", "transfer-encoding", "upgrade", "trailer", "te"]);
    const names = Object.keys(headers);
    const seen = new Set();
    if (names.length > 32) throw new TypeError("自定义 Header 数量过多");
    for (const name of names) {
      const lower = name.toLowerCase();
      if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name) || forbidden.has(lower) || seen.has(lower)) throw new TypeError("自定义 Header 名称不允许使用");
      seen.add(lower);
      Object.defineProperty(out, name, { value: stringValue(headers[name], "自定义 Header", { max: 2048, allowEmpty: true }), enumerable: true });
    }
    return out;
  }

  decryptConfig() {
    return Object.fromEntries(CHANNELS.map((name) => {
      const channel = { ...this.state.channels[name] };
      for (const field of SECRET_FIELDS[name]) channel[field] = open(this.store.box, channel[field], field === "headers" ? {} : "");
      return [name, channel];
    }));
  }

  /** Consume operation-safe messages; also mask notification credentials in text. */
  safeText(value, operationSafe = (text) => text) {
    let text = operationSafe(String(value || ""));
    const config = this.decryptConfig();
    const secrets = [config.webhook.url, ...Object.values(config.webhook.headers), config.telegram.botToken, config.telegram.chatId, config.bark.deviceKey];
    for (const secret of secrets.filter(Boolean).sort((a, b) => b.length - a.length)) text = text.split(secret).join("[已隐藏]");
    return text;
  }

  prepareChannel(channel, { force = false } = {}) {
    const config = this.decryptConfig()[channel];
    if (!force && !config.enabled) return null;
    if (channel === "webhook" && !config.url) return null;
    if (channel === "telegram" && (!config.botToken || !config.chatId)) return null;
    if (channel === "bark" && (!config.serverUrl || !config.deviceKey)) return null;
    return config;
  }

  async test(channel) {
    if (!CHANNELS.includes(channel)) throw new TypeError("通知渠道不受支持");
    const result = await this.sendChannel(channel, {
      event: "test", title: "网关签到 · 测试通知", message: "这是一条测试通知", at: new Date(this.now()).toISOString(),
    }, { force: true });
    return { ok: result.ok, channel, message: result.ok ? "测试通知已发送" : result.message };
  }

  captureResult(account, result, source = "manual", { message, safeMessage, scheduleRunDate = account.scheduleRunDate } = {}) {
    const at = this.now();
    const safe = (value) => this.safeText(value, safeMessage);
    const reason = safe(message || (result === "attention" ? account.attention : account.lastRun?.message) || "签到失败");
    const site = this.store.site(account.siteId);
    const accountInfo = { id: account.id, label: safe(account.label), siteId: account.siteId, siteName: safe(site?.name), gateway: site?.gateway || "" };
    const date = source === "schedule" && /^\d{4}-\d{2}-\d{2}$/.test(scheduleRunDate || "")
      ? scheduleRunDate : dayKey(at, this.store.settings.timezone);
    const event = result === "attention" ? "attention" : result === "failed" ? "failure" : null;
    const payload = { event, title: event === "attention" ? "网关签到 · 需要处理" : "网关签到 · 签到失败", message: reason,
      at: new Date(at).toISOString(), account: accountInfo };
    const daily = source === "schedule" ? { date, accountId: account.id, record: {
      result: ["success", "already"].includes(result) ? result : "failed",
      reason: ["success", "already"].includes(result) ? "" : reason, label: accountInfo.label, at,
    } } : null;
    // The exact built-in missing-code hints share a semantic reason; all other
    // diagnostics keep message-based keys. No mutable account crosses the queue.
    const prompts = TWO_FACTOR_PROMPTS.map(safe);
    const missingCode = event === "attention" && account.needCode && prompts.includes(reason);
    const dedupReason = missingCode ? ["attention", "two-factor-code-required"] : reason;
    return { at, event, payload, daily, dedupReason, legacyReasons: missingCode ? prompts : [] };
  }

  enqueueResult(account, result, source = "manual", options = {}) {
    const outcome = options.outcome || this.captureResult(account, result, source, options);
    const { at, event, payload, dedupReason, legacyReasons = [] } = outcome;
    const daily = options.outcome ? null : outcome.daily;
    return this.enqueue(async () => {
      // Engine-provided outcomes are already committed with the account save.
      if (daily) await this.store.save({ notificationDaily: daily });
      if (event && this.state.events[event]) {
        for (const channel of CHANNELS) {
          const prepared = this.prepareChannel(channel);
          if (!prepared) continue;
          const keys = [dedupReason ?? payload.message, ...legacyReasons].map((reason) =>
            createHash("sha256").update(JSON.stringify([channel, payload.account.id, reason])).digest("hex"));
          const [key] = keys;
          if (keys.some((item) => this.state.dedup[item] !== undefined && at - this.state.dedup[item] < SIX_HOURS)) continue;
          // Persist before sending: an uncertain delivery must not be repeated.
          await this.store.save({ notificationReceipt: { kind: "dedup", key, at } });
          await this.sendChannel(channel, payload, { prepared });
        }
      }
      this.prune(at);
      await this.store.save();
    });
  }

  enqueue(work) {
    this.queue = this.queue.then(work).catch(() => this.log.warn?.("[notifications] 通知处理失败"));
    return this.queue;
  }

  async flush() { await this.queue; }

  async sendChannel(channel, payload, { force = false, prepared = null } = {}) {
    try {
      const config = prepared || this.prepareChannel(channel, { force });
      if (!config) {
        const label = channel === "webhook" ? "Webhook" : channel === "telegram" ? "Telegram" : "Bark";
        return { ok: false, message: !force && !this.state.channels[channel].enabled ? "通知渠道未启用" : `${label} 未配置` };
      }
      let url;
      let body;
      let headers = {};
      if (channel === "webhook") { url = config.url; body = payload; headers = config.headers; }
      else if (channel === "telegram") {
        url = `https://api.telegram.org/bot${config.botToken}/sendMessage`;
        body = { chat_id: config.chatId, text: `${payload.title}\n${payload.message}` };
      } else {
        url = `${config.serverUrl.replace(/\/+$/, "")}/push`;
        body = { device_key: config.deviceKey, title: payload.title, body: payload.message };
      }
      const response = await requestJson(url, { method: "POST", headers, body, timeoutMs: this.config.requestTimeoutMs, fetchImpl: this.fetchImpl });
      if (response.status < 200 || response.status >= 300 || (channel === "telegram" && response.data?.ok !== true)
        || (channel === "bark" && response.data?.code !== undefined && Number(response.data.code) !== 200)) {
        return { ok: false, message: "通知目标拒绝了请求" };
      }
      return { ok: true, message: "" };
    } catch (error) { return { ok: false, message: transportMessage(error) }; }
  }

  tick(now = this.now()) {
    return this.enqueue(async () => {
      const time = parseClock(this.state.events.summaryTime);
      if (!this.state.events.dailySummary || !time) return;
      const today = dayKey(now, this.store.settings.timezone);
      const parts = zonedParts(now, this.store.settings.timezone);
      const dates = [...new Set([...Object.keys(this.state.daily), today])].filter((date) => date <= today).sort();
      for (const date of dates) {
        if ((date === today && parts.hour * 60 + parts.minute < time.hour * 60 + time.minute) || !this.ready(date, now)) continue;
        const records = Object.entries(this.state.daily[date] || {});
        const summary = { date, success: 0, already: 0, failed: 0, failures: [] };
        for (const [accountId, item] of records) {
          summary[item.result] += 1;
          if (item.result === "failed") summary.failures.push({ accountId, label: item.label, reason: item.reason });
        }
        const message = `每日签到汇总（${date}）：成功 ${summary.success}，已签 ${summary.already}，失败 ${summary.failed}`
          + (summary.failures.length ? `。失败原因：${summary.failures.map((item) => `${item.label || item.accountId}：${item.reason}`).join("；")}` : "。");
        const payload = { event: "dailySummary", title: "网关签到 · 每日汇总", message, at: new Date(now).toISOString(), summary };
        for (const channel of CHANNELS) {
          const prepared = this.prepareChannel(channel);
          if (!prepared || this.state.sent[`${channel}:${date}`] !== undefined) continue;
          await this.store.save({ notificationReceipt: { kind: "sent", key: `${channel}:${date}`, at: now } });
          await this.sendChannel(channel, payload, { prepared });
        }
      }
      this.prune(now);
      await this.store.save();
    });
  }

  ready(date, now) {
    for (const account of this.store.accounts) {
      const activeDate = this.scheduler?.runningDates.get(account.id);
      if (this.scheduler?.runningDates.has(account.id) && (!activeDate || activeDate <= date)) return false;
      if (account.enabled === false || !account.schedule?.enabled) continue;
      const next = account.nextRunAt ? Date.parse(account.nextRunAt) : 0;
      const runDate = account.scheduleRunDate || (next ? dayKey(next, this.store.settings.timezone) : null);
      // Today's unrelated work must not hold a completed prior-day summary.
      if (runDate && runDate > date) continue;
      if (this.scheduler?.running.has(account.id) || this.scheduler?.engine.isBusy(account.id)
          || account.busy || (account.retry || 0) > 0) return false;
      if (next && (next <= now || runDate === date)) return false;
    }
    return true;
  }

  prune(now) {
    for (const [key, at] of Object.entries(this.state.dedup)) if (at < now - SIX_HOURS) delete this.state.dedup[key];
    const dates = [...new Set([...Object.keys(this.state.daily), ...Object.keys(this.state.sent).map((key) => key.split(":")[1])])].sort().slice(-8);
    this.state.daily = Object.fromEntries(Object.entries(this.state.daily).filter(([date]) => dates.includes(date)));
    this.state.sent = Object.fromEntries(Object.entries(this.state.sent).filter(([key]) => dates.includes(key.split(":")[1])));
  }
}
