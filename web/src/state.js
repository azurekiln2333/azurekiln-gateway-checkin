import { reactive } from "vue";
import { api, onUnauthorized } from "./api.js";
import { dayKey } from "./format.js";

export const state = reactive({
  ready: false,
  loadError: "",
  meta: null,
  settings: { timezone: "Asia/Shanghai" },
  sites: [],
  accounts: [],
  activity: [],
  batch: null,
  busy: {},
  toasts: [],
});

let pollTimer = null;
let toastSeq = 0;
let lastBatchRunning = false;
let batchListener = null;

export function onBatchFinished(listener) {
  batchListener = listener;
}

export function toast(message, kind = "info", timeout = 4200) {
  const id = ++toastSeq;
  state.toasts.push({ id, message, kind });
  if (timeout) setTimeout(() => dismissToast(id), timeout);
}

export function dismissToast(id) {
  const index = state.toasts.findIndex((item) => item.id === id);
  if (index >= 0) state.toasts.splice(index, 1);
}

export async function refresh() {
  try {
    const data = await api("/api/state");
    state.meta = data.meta;
    if (data.settings) state.settings = data.settings;
    if (data.sites) state.sites = data.sites;
    if (data.accounts) state.accounts = data.accounts;
    if (data.activity) state.activity = data.activity;
    const wasRunning = lastBatchRunning || Boolean(state.batch?.running);
    state.batch = data.batch || null;
    state.loadError = "";
    const running = Boolean(state.batch?.running);
    if (wasRunning && !running) batchListener?.(state.batch);
    lastBatchRunning = running;
  } catch (error) {
    state.loadError = error.message;
  } finally {
    state.ready = true;
  }
}

export function startPolling() {
  stopPolling();
  const loop = async () => {
    await refresh();
    const fast = state.batch?.running || Object.keys(state.busy).length;
    pollTimer = setTimeout(loop, fast ? 2000 : 15000);
  };
  pollTimer = setTimeout(loop, 15000);
}

export function stopPolling() {
  clearTimeout(pollTimer);
  pollTimer = null;
}

export function pollSoon() {
  stopPolling();
  pollTimer = setTimeout(async () => {
    await refresh();
    startPolling();
  }, 1200);
}

export function replaceAccount(account) {
  if (!account) return;
  const index = state.accounts.findIndex((item) => item.id === account.id);
  if (index >= 0) state.accounts.splice(index, 1, account);
  else state.accounts.push(account);
}

export async function act(accountId, action, work) {
  if (state.busy[accountId]) return undefined;
  state.busy[accountId] = action;
  try {
    return await work();
  } finally {
    delete state.busy[accountId];
  }
}

export function siteOf(account) {
  return state.sites.find((site) => site.id === account.siteId) || null;
}

/**
 * Status is stale once its reset time passed. Without an upstream reset time the
 * upstream's own calendar decides freshness: `lastCheckinDate` / `periodKey` are
 * the site's day keys, so a panel time zone ahead of or behind the site cannot
 * keep a stale “already checked in” alive until local midnight.
 */
export function freshStatus(account) {
  const status = account.status;
  if (!status || !account.statusAt) return null;
  const tz = state.settings.timezone;
  if (status.nextResetAt) return Date.now() >= Date.parse(status.nextResetAt) ? null : status;
  const upstreamDay = status.lastCheckinDate || status.periodKey || "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(upstreamDay)) {
    // The site keys its own day; a status that never had a check-in in that day
    // is only fresh while the panel still sees the same local day.
    const readDay = dayKey(Date.parse(account.statusAt), tz);
    const today = dayKey(Date.now(), tz);
    if (readDay !== today) return null;
    return status.checkedIn && upstreamDay === readDay ? status : null;
  }
  return dayKey(Date.parse(account.statusAt), tz) === dayKey(Date.now(), tz) ? status : null;
}

export function checkedToday(account) {
  const status = freshStatus(account);
  if (status) return Boolean(status.checkedIn);
  // Without a fresh status the local clock alone must not claim a done check-in:
  // the site no longer confirms it, so the card offers the action again.
  return false;
}

onUnauthorized(() => {
  if (state.meta) state.meta = { ...state.meta, authed: false };
});
