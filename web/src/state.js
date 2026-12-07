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

/** Status is stale once its reset time passed or it was read on an earlier day. */
export function freshStatus(account) {
  const status = account.status;
  if (!status || !account.statusAt) return null;
  const tz = state.settings.timezone;
  if (status.nextResetAt && Date.now() >= Date.parse(status.nextResetAt)) return null;
  if (!status.nextResetAt && dayKey(Date.parse(account.statusAt), tz) !== dayKey(Date.now(), tz)) return null;
  return status;
}

export function checkedToday(account) {
  const status = freshStatus(account);
  if (status?.checkedIn) return true;
  const run = account.lastRun;
  if (!run || !["success", "already"].includes(run.result)) return false;
  const tz = state.settings.timezone;
  return dayKey(Date.parse(run.at), tz) === dayKey(Date.now(), tz) && !status;
}

onUnauthorized(() => {
  if (state.meta) state.meta = { ...state.meta, authed: false };
});
