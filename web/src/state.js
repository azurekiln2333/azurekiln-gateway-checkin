import { reactive } from "vue";
import { dayKey } from "./format.js";
import { api, post, onUnauthorized, invalidateRequests } from "./api.js";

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
  contextVersion: 0,
  workspaceChanging: false,
});

let pollTimer = null;
let pollGeneration = 0;
let toastSeq = 0;
let lastBatchRunning = false;
let batchListener = null;
let refreshSequence = 0;
const clock = reactive({ offset: 0 });

// Account timestamps and the panel day belong to the server clock.
export function panelNow() {
  return Date.now() + clock.offset;
}

/** Clear before a boundary request; no previous workspace survives a slow response. */
export function clearWorkspace() {
  invalidateRequests();
  refreshSequence += 1;
  clock.offset = 0;
  state.contextVersion += 1;
  state.settings = { timezone: "Asia/Shanghai" };
  state.sites = [];
  state.accounts = [];
  state.activity = [];
  state.batch = null;
  state.busy = {};
  state.toasts = [];
  state.loadError = "";
  state.ready = false;
  lastBatchRunning = false;
}

export async function selectWorkspace(workspaceId) {
  if (state.workspaceChanging) return;
  state.workspaceChanging = true;
  stopPolling();
  clearWorkspace();
  try {
    const { workspace } = await post("/api/auth/workspace", { workspaceId });
    state.meta = { ...state.meta, workspace };
    await refresh();
  } catch (error) {
    await refresh();
    throw error;
  } finally {
    state.workspaceChanging = false;
    startPolling();
  }
}

export async function logout() {
  stopPolling();
  clearWorkspace();
  if (state.meta) state.meta = { ...state.meta, authed: false, currentUser: null, workspace: null, canSelectWorkspace: false };
  try { await post("/api/auth/logout"); }
  finally { await refresh(); startPolling(); }
}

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
  const sequence = ++refreshSequence;
  try {
    const started = Date.now();
    const data = await api("/api/state");
    if (sequence !== refreshSequence) return;
    const oldWorkspace = state.meta?.workspace?.id;
    if ((oldWorkspace && oldWorkspace !== data.meta?.workspace?.id)
      || (data.meta?.authRequired && !data.meta?.authed && state.meta?.authed)) clearWorkspace();
    const serverTime = Date.parse(data.meta?.now || "");
    const received = Date.now();
    clock.offset = Number.isFinite(serverTime) ? Math.round(serverTime - (started + received) / 2) : 0;
    state.meta = data.meta;
    if (data.meta?.authRequired && !data.meta?.authed) {
      state.loadError = "";
      state.ready = true;
      return;
    }
    if (data.settings) state.settings = data.settings;
    if (data.sites) state.sites = data.sites;
    if (data.accounts) state.accounts = data.accounts;
    if (data.activity) state.activity = data.activity;
    const wasRunning = lastBatchRunning || Boolean(state.batch?.running);
    state.batch = data.batch || null;
    state.loadError = "";
    const running = Boolean(state.batch?.running);
    if (wasRunning && !running && state.batch) batchListener?.(state.batch);
    lastBatchRunning = running;
    state.ready = true;
  } catch (error) {
    if (sequence !== refreshSequence || error.code === "CANCELLED") return;
    state.loadError = error.message;
  } finally {
    if (sequence === refreshSequence) state.ready = true;
  }
}

export function startPolling() {
  stopPolling();
  if (state.workspaceChanging) return;
  const generation = pollGeneration;
  const loop = async () => {
    await refresh();
    if (generation !== pollGeneration) return;
    const fast = state.batch?.running || Object.keys(state.busy).length;
    pollTimer = setTimeout(loop, fast ? 2000 : 15000);
  };
  pollTimer = setTimeout(loop, 15000);
}

export function stopPolling() {
  pollGeneration += 1;
  clearTimeout(pollTimer);
  pollTimer = null;
}

export function pollSoon() {
  stopPolling();
  const generation = pollGeneration;
  pollTimer = setTimeout(async () => {
    await refresh();
    if (generation !== pollGeneration) return;
    startPolling();
  }, 1200);
}

export function replaceAccount(account, serverNow) {
  if (!account) return;
  // A snapshot's midpoint estimate can lag behind a just-completed action.
  // Advance only from the server's response time, never an account's statusAt.
  const sentAt = Date.parse(serverNow || "");
  if (Number.isFinite(sentAt)) clock.offset = Math.max(clock.offset, sentAt - Date.now());
  // A snapshot requested before this action can no longer replace its result.
  refreshSequence += 1;
  const index = state.accounts.findIndex((item) => item.id === account.id);
  if (index >= 0) state.accounts.splice(index, 1, account);
  else state.accounts.push(account);
}

export async function act(accountId, action, work) {
  if (state.busy[accountId]) return undefined;
  const contextVersion = state.contextVersion;
  state.busy[accountId] = action;
  try {
    return await work();
  } finally {
    if (contextVersion === state.contextVersion) delete state.busy[accountId];
  }
}

export function siteOf(account) {
  return state.sites.find((site) => site.id === account.siteId) || null;
}

/** A real upstream reset is authoritative; unknown site clocks use a short cache. */
export function freshStatus(account, now = panelNow()) {
  const status = account.status;
  const readAt = Date.parse(account.statusAt || "");
  if (!status || !Number.isFinite(readAt) || now < readAt) return null;
  const resetAt = Date.parse(status.nextResetAt || "");
  if (Number.isFinite(resetAt)) return now < resetAt ? status : null;
  // Day keys are history, not timezone declarations. Comparing them to panel
  // midnight either extends stale check-ins or invalidates a fresh site result.
  return now - readAt < 60000 ? status : null;
}

/** Keep the latest observation visible for the same period used by scheduled check-ins. */
export function displayStatus(account, now = panelNow()) {
  const { status, statusAt } = account;
  const readAt = Date.parse(statusAt || "");
  if (!status || !Number.isFinite(readAt) || !Number.isFinite(now) || now < readAt) return null;
  const resetAt = Date.parse(status.nextResetAt || "");
  if (Number.isFinite(resetAt)) return now < resetAt ? status : null;
  const timezone = state.settings.timezone;
  return dayKey(readAt, timezone) === dayKey(now, timezone) ? status : null;
}

export function checkedToday(account, now = panelNow()) {
  return displayStatus(account, now)?.checkedIn === true;
}

onUnauthorized(() => {
  clearWorkspace();
  if (state.meta) state.meta = { ...state.meta, authed: false, currentUser: null, workspace: null, canSelectWorkspace: false };
  state.ready = true;
});
