"use strict";

const ui = Object.fromEntries([
  "tokenForm", "providerSelect", "chatflowsFields", "newapiFields",
  "chatflowsEmail", "chatflowsPassword", "chatflowsTotp", "chatflowsLoginButton",
  "token", "refreshToken", "refreshTokenButton", "site", "username", "password",
  "twoFactorCode", "turnstileToken", "queryButton", "checkinButton", "statusCard", "statusBadge",
  "reward", "account", "balance", "period", "checkedAt", "nextReset", "timezoneNote", "message",
  "accountSelect", "accountName", "saveAccountButton", "deleteAccountButton",
  "batchButton", "batchResults", "batchSummary", "batchList",
  "exportButton", "importFile", "importPolicy", "importButton",
  "accountList", "accountEmpty", "accountCount", "addAccountButton", "transferButton",
  "currentAvatar", "currentName", "currentMeta", "editAccountButton",
  "credentialDialog", "dialogTitle", "dialogSubtitle", "closeDialogButton", "dialogMessage",
  "dialogQueryButton", "transferDialog", "closeTransferButton", "transferMessage",
].map((id) => [id, document.getElementById(id)]));
const TOKEN_PATTERN = /^[A-Za-z0-9._~-]{1,8192}$/;
const ID_PATTERN = /^[1-9][0-9]{0,19}$/;
const CHATFLOWS_SITE = "https://ai.chatflowsai.com";
const REQUEST_TIMEOUT = 30000;
const DEFAULT_TIMEZONE = "Asia/Shanghai";
const SESSION_LOST = "登录会话已失效，请重新查询状态；本次未提交签到。";
const REQUEST_TOO_LARGE = "请求体过大，本站点单次验证数据超出本机服务限制，未向站点提交请求。";
const PASSKEY_MESSAGE = "站点只接受 Passkey 验证，必须在站点原始域名完成；本地页面不会显示已登录状态。";
const RESULT_LABELS = {
  success: "签到成功", checked: "本轮已签到", unavailable: "不可签到",
  failure: "签到失败", manual: "需要人工验证",
};
const CREDENTIAL_IDS = [
  "chatflowsEmail", "chatflowsPassword", "chatflowsTotp",
  "token", "refreshToken", "site", "username", "password", "twoFactorCode", "turnstileToken", "accountName",
];
let savedAccounts = [];
let currentAccount = null;
let currentStatus = null;
let currentVerification = null;
let pendingTwoFactor = null;
let pendingPasskey = null;
// A ChatflowsAI two-factor challenge kept only in memory, never persisted.
let pendingChatflowsLogin = null;
let batchResults = [];
let busy = false;
let activeAction = "";
let accountsModule = null;
// Visible account-list buttons, rebuilt by renderAccounts.
let accountButtons = [];

function tokenValue() {
  return ui.token.value.trim().replace(/^(?:Authorization:\s*)?Bearer\s+/i, "").trim();
}

// The page line plus in-dialog mirrors, because an open modal covers the page.
function notify(text, kind = "") {
  for (const node of [ui.message, ui.dialogMessage, ui.transferMessage]) {
    node.textContent = text;
    node.className = `message ${kind}`.trim();
  }
  ui.dialogMessage.hidden = false;
  ui.transferMessage.hidden = false;
}

function provider() {
  return ui.providerSelect.value === "newapi" ? "newapi" : "chatflows";
}

function providerName(value) {
  return value === "newapi" ? "New API" : value === "chatflows" ? "Token" : "—";
}

function syncProvider() {
  const value = provider();
  ui.chatflowsFields.hidden = value !== "chatflows";
  ui.newapiFields.hidden = value !== "newapi";
}

function syncControls() {
  for (const id of CREDENTIAL_IDS) ui[id].disabled = busy;
  ui.providerSelect.disabled = busy;
  ui.accountSelect.disabled = busy;
  ui.saveAccountButton.disabled = busy;
  ui.deleteAccountButton.disabled = busy || !ui.accountSelect.value;
  ui.queryButton.disabled = busy;
  ui.dialogQueryButton.disabled = busy;
  ui.addAccountButton.disabled = busy;
  ui.refreshTokenButton.disabled = busy || provider() !== "chatflows";
  ui.chatflowsLoginButton.disabled = busy || provider() !== "chatflows";
  ui.checkinButton.disabled = busy || !currentStatus?.can_checkin || currentStatus?.checked_in === true;
  ui.statusCard.setAttribute("aria-busy", String(busy));
  const hasAccounts = savedAccounts.length > 0;
  ui.batchButton.disabled = busy || !hasAccounts;
  ui.exportButton.disabled = busy || !hasAccounts;
  ui.importFile.disabled = busy;
  ui.importPolicy.disabled = busy;
  ui.importButton.disabled = busy || !ui.importFile.value;
  ui.saveAccountButton.textContent = activeAction === "save" ? "验证并保存中…" : "保存账号";
  ui.queryButton.textContent = activeAction === "query" ? "查询中…" : "查询状态";
  ui.dialogQueryButton.textContent = ui.queryButton.textContent;
  ui.refreshTokenButton.textContent = activeAction === "refresh" ? "续期中…" : "续期 Token";
  ui.chatflowsLoginButton.textContent = activeAction === "login" ? "登录中…"
    : pendingChatflowsLogin ? "提交两步验证码" : "邮箱密码登录";
  ui.checkinButton.textContent = activeAction === "checkin" ? "签到中…"
    : !currentStatus ? "请先查询状态"
    : currentStatus.checked_in ? "本轮已签到"
    : currentStatus.can_checkin ? "立即签到" : "当前不可签到";
  ui.batchButton.textContent = activeAction === "batch" ? "批量签到中…" : "全部一键签到";
  ui.exportButton.textContent = activeAction === "export" ? "导出中…" : "导出账号";
  ui.importButton.textContent = activeAction === "import" ? "导入中…" : "导入账号";
  syncAccountList();
  renderCurrent();
}

function number(value) {
  if (value === null || value === undefined || value === "") return "—";
  const parsed = Number(value);
  return Number.isFinite(parsed)
    ? new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 8 }).format(parsed) : "—";
}

function time(value, timezone) {
  if (!value) return "—";
  try {
    return new Intl.DateTimeFormat("zh-CN", {
      timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
    }).format(new Date(value));
  } catch {
    return String(value);
  }
}

function knownTimezone(status) {
  return typeof status?.timezone === "string" && status.timezone ? status.timezone : "";
}

function rewardText(status) {
  if (!status) return "—";
  const min = status.reward_min;
  const max = status.reward_max;
  const ranged = min !== null && min !== undefined && max !== null && max !== undefined && Number(min) !== Number(max);
  if (status.amount === null || status.amount === undefined) {
    return ranged ? `${number(min)} – ${number(max)}` : number(max ?? min);
  }
  return ranged ? `${number(status.amount)}（${number(min)} – ${number(max)}）` : number(status.amount);
}

function renderStatus(status, verification = null) {
  currentStatus = status;
  currentVerification = verification;
  const declared = knownTimezone(status);
  const timezone = declared || DEFAULT_TIMEZONE;
  const reward = status ? rewardText(status) : "—";
  ui.reward.textContent = reward === "—" ? "—" : `+${reward}`;
  ui.account.textContent = status ? `${status.email || "账户"} · ID ${status.user_id}` : "—";
  ui.balance.textContent = number(status?.balance);
  ui.period.textContent = status?.period_key || "—";
  ui.checkedAt.textContent = time(status?.checked_in_at, timezone);
  ui.nextReset.textContent = time(status?.next_reset_at, timezone);
  ui.timezoneNote.textContent = declared
    ? `时间按 ${declared} 显示`
    : status ? "站点未提供时区信息，未提供的重置时间显示为破折号" : `时间按 ${DEFAULT_TIMEZONE} 显示`;
  ui.statusBadge.textContent = !status ? "待查询"
    : status.checked_in ? "已签到" : status.can_checkin ? "可签到" : "不可签到";
  ui.statusBadge.className = `badge ${status?.checked_in ? "done" : status?.can_checkin ? "ready" : ""}`.trim();
  syncControls();
}

class ApiError extends Error {
  constructor(message, code, data = null) {
    super(message);
    this.code = code;
    this.data = data;
  }
}

function accountsApi() {
  if (!accountsModule) {
    const value = globalThis.GatewayAccounts;
    if (value && typeof value.read === "function" && typeof value.write === "function") accountsModule = value;
  }
  if (!accountsModule) throw new Error("账号模块未加载，账号保存、导入和导出不可用；仍可手动查询和签到。");
  return accountsModule;
}

function browserStorage() {
  try {
    const storage = globalThis.localStorage;
    return storage && typeof storage.getItem === "function" ? storage : null;
  } catch {
    return null;
  }
}

function storageUnavailableMessage() {
  return "浏览器未开放本地存储，账号保存不可用；仍可手动填写凭据查询和签到。";
}

function readAccounts() {
  const api = accountsApi();
  const storage = browserStorage();
  if (!storage) throw new Error(storageUnavailableMessage());
  try {
    return api.read(storage);
  } catch (error) {
    throw new Error(`已保存账号的数据无法读取：${error.message} 请在浏览器站点设置中修正或清除此页面的数据后重新保存；仍可手动查询和签到。`);
  }
}

function writeAccounts(accounts) {
  const api = accountsApi();
  const storage = browserStorage();
  if (!storage) throw new Error(storageUnavailableMessage());
  try {
    return api.write(storage, accounts);
  } catch (error) {
    throw new Error(`账号保存失败：${error.message}`);
  }
}

function accountKey(account) {
  return accountsApi().key(account);
}

function tryKey(account) {
  try {
    return accountKey(account);
  } catch {
    return JSON.stringify([account.provider, account.site, account.id]);
  }
}

function accountLabel(account) {
  const name = account.name || account.email || account.username || "账号";
  const site = account.provider === "newapi" && account.site !== CHATFLOWS_SITE ? `（${account.site}）` : "";
  return `${name}${site} · ID ${account.id}`;
}

function renderAccounts(selectedKey = "") {
  let options;
  try {
    options = [{ value: "", text: "新增账号" }, ...savedAccounts.map((account) => ({
      value: accountKey(account), text: `${providerName(account.provider)} · ${accountLabel(account)}`,
    }))];
  } catch (error) {
    options = [{ value: "", text: "新增账号" }];
    notify(error.message, "error");
  }
  ui.accountSelect.replaceChildren(...options.map(({ value, text }) => {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = text;
    return option;
  }));
  ui.accountSelect.value = options.some((option) => option.value === selectedKey) ? selectedKey : "";
  renderAccountList();
  syncControls();
}

function currentKey() {
  return ui.accountSelect.value || "";
}

function selectAccount() {
  const key = currentKey();
  let account = null;
  if (key) {
    try {
      account = savedAccounts.find((item) => accountKey(item) === key) || null;
    } catch {
      account = null;
    }
  }
  currentAccount = account;
  clearVerification();
  if (!account) {
    clearCredentials();
    renderStatus(null, null);
    notify("填写新账号的凭据后，可查询状态或保存账号。");
    return;
  }
  fillCredentials(account);
  renderStatus(null, null);
  notify(`已切换账号：${accountLabel(account)}。修改凭据后请重新查询状态。`);
}

function fillCredentials(account) {
  clearCredentials();
  ui.providerSelect.value = account.provider;
  syncProvider();
  if (account.provider === "newapi") {
    ui.site.value = account.site || "";
    ui.username.value = account.username || "";
    ui.password.value = account.password || "";
  } else {
    ui.token.value = account.token || "";
    ui.refreshToken.value = account.refresh_token || "";
  }
  ui.accountName.value = account.name || "";
}

function clearCredentials() {
  for (const id of CREDENTIAL_IDS) ui[id].value = "";
  ui.providerSelect.value = "chatflows";
  syncProvider();
}

function clearVerification() {
  currentVerification = null;
  pendingTwoFactor = null;
  pendingPasskey = null;
  pendingChatflowsLogin = null;
  ui.twoFactorCode.value = "";
  ui.turnstileToken.value = "";
}

function credentialsChanged() {
  currentAccount = null;
  ui.accountSelect.value = "";
  clearVerification();
  renderStatus(null, null);
}

// --- account list, current account and dialogs -----------------------------

function providerLabel(value) {
  return value === "newapi" ? "New API" : "ChatflowsAI";
}

function displayName(account) {
  return account.name || account.email || account.username || "账号";
}

function siteHost(account) {
  if (account.provider !== "newapi") return "";
  try {
    return ` · ${new URL(account.site).host}`;
  } catch {
    return "";
  }
}

function avatarText(name) {
  return (Array.from(String(name).trim())[0] || "?").toUpperCase();
}

// A stable colour per account keeps the list easy to scan.
function avatarHue(key) {
  let hash = 0;
  for (const char of String(key)) hash = (hash * 31 + char.codePointAt(0)) % 9973;
  return `hue-${hash % 6}`;
}

function savedAccountFor(key) {
  return key ? savedAccounts.find((item) => tryKey(item) === key) || null : null;
}

function hasCredentials() {
  return provider() === "newapi"
    ? Boolean(ui.site.value.trim() && ui.username.value && ui.password.value)
    : Boolean(tokenValue());
}

function renderAccountList() {
  accountButtons = savedAccounts.map((account) => {
    const key = tryKey(account);
    const name = displayName(account);
    const avatar = document.createElement("span");
    avatar.className = `avatar ${avatarHue(key)}`;
    avatar.setAttribute("aria-hidden", "true");
    avatar.textContent = avatarText(name);
    const title = document.createElement("span");
    title.className = "account-name";
    title.textContent = name;
    const meta = document.createElement("span");
    meta.className = "account-meta";
    meta.textContent = `${providerLabel(account.provider)}${siteHost(account)} · ID ${account.id}`;
    const text = document.createElement("span");
    text.className = "account-text";
    text.append(title, meta);
    const button = document.createElement("button");
    button.type = "button";
    button.append(avatar, text);
    button.addEventListener("click", () => chooseAccount(key));
    return { key, button };
  });
  ui.accountList.replaceChildren(...accountButtons.map(({ button }) => {
    const item = document.createElement("li");
    item.append(button);
    return item;
  }));
}

function syncAccountList() {
  const selected = currentKey();
  for (const { key, button } of accountButtons) {
    const active = key === selected;
    button.className = active ? "account-item active" : "account-item";
    if (active) button.setAttribute("aria-current", "true");
    else button.removeAttribute("aria-current");
    button.disabled = busy;
  }
  ui.accountCount.textContent = String(savedAccounts.length);
  ui.accountEmpty.hidden = savedAccounts.length > 0;
  ui.accountList.hidden = savedAccounts.length === 0;
}

function renderCurrent() {
  const account = savedAccountFor(currentKey());
  const typed = !account && hasCredentials();
  let name = "未选择账号";
  let meta = "从左侧选择已保存账号，或点击「添加账号」。";
  let avatar = "+";
  let tone = "empty";
  if (account) {
    name = displayName(account);
    meta = `${providerLabel(account.provider)}${siteHost(account)} · ID ${account.id}`;
    avatar = avatarText(name);
    tone = avatarHue(tryKey(account));
  } else if (typed) {
    name = "未保存的凭据";
    meta = `${providerLabel(provider())} · 验证通过后可在弹窗中点击「保存账号」`;
    avatar = "?";
    tone = "pending";
  }
  ui.currentAvatar.className = `avatar large ${tone}`;
  ui.currentAvatar.textContent = avatar;
  ui.currentName.textContent = name;
  ui.currentMeta.textContent = meta;
  ui.editAccountButton.textContent = account || typed ? "编辑凭据" : "填写凭据";
}

function openModal(dialog, mirror) {
  mirror.hidden = true;
  mirror.textContent = "";
  if (dialog.open) return;
  if (typeof dialog.showModal === "function") dialog.showModal();
  else dialog.setAttribute("open", "");
}

function closeModal(dialog) {
  if (typeof dialog.close === "function") {
    if (dialog.open) dialog.close();
  } else {
    dialog.removeAttribute("open");
  }
}

function openCredentialDialog(focusTarget = null) {
  const account = savedAccountFor(currentKey());
  ui.dialogTitle.textContent = account ? "编辑凭据" : "添加账号";
  ui.dialogSubtitle.textContent = account
    ? `${displayName(account)} · ${providerLabel(account.provider)} · ID ${account.id}`
    : "填写凭据并查询状态，确认无误后保存到当前浏览器。";
  openModal(ui.credentialDialog, ui.dialogMessage);
  const first = focusTarget || (account || hasCredentials() ? ui.providerSelect
    : provider() === "newapi" ? ui.site : ui.chatflowsEmail);
  first.focus();
}

function renderBatchResults() {
  ui.batchResults.hidden = batchResults.length === 0;
  if (!batchResults.length) {
    ui.batchSummary.textContent = "";
    ui.batchList.replaceChildren();
    return;
  }
  const counts = { success: 0, checked: 0, unavailable: 0, failure: 0, manual: 0 };
  for (const item of batchResults) counts[item.result] = (counts[item.result] || 0) + 1;
  ui.batchSummary.textContent = `共 ${batchResults.length} 个账号：成功 ${counts.success}，已签到 ${counts.checked}，`
    + `不可签到 ${counts.unavailable}，失败 ${counts.failure}，需要人工验证 ${counts.manual}`;
  ui.batchList.replaceChildren(...batchResults.map((item) => {
    const entry = document.createElement("li");
    entry.className = `tone-${item.result}`;
    entry.textContent = `${item.name}（${providerName(item.account.provider)}）：`
      + `${RESULT_LABELS[item.result] || item.result}${item.detail ? ` · ${item.detail}` : ""}`;
    return entry;
  }));
}

function accountResultName(account) {
  const name = account.name || account.email || account.username || "账号";
  const site = account.provider === "newapi" && account.site !== CHATFLOWS_SITE ? ` @ ${account.site}` : "";
  return `${name}${site} · ID ${account.id}`;
}

function isNetworkError(error) {
  return error instanceof TypeError;
}

function isTimeout(error) {
  return error?.name === "AbortError";
}

function messageOf(data, response) {
  return typeof data?.message === "string" && data.message
    ? data.message : `请求失败（HTTP ${response.status}）。`;
}

function decodeData(data) {
  if (!data.data || typeof data.data !== "object" || Array.isArray(data.data)) {
    throw new ApiError("服务返回的数据格式不正确。", 502);
  }
  return data.data;
}

function verifiedStatus(status) {
  if (!status || typeof status !== "object" || Array.isArray(status)
      || typeof status.can_checkin !== "boolean" || typeof status.checked_in !== "boolean") {
    throw new ApiError("签到状态数据不完整，请重新查询。", 502);
  }
  return status;
}

// The backend reports interactive verification at the payload top level.
function decodeChallenge(data) {
  const challenge = data?.challenge;
  if (!challenge || typeof challenge !== "object" || Array.isArray(challenge)) return null;
  return typeof challenge.type === "string" && challenge.type ? challenge : null;
}

function twoFactorMessage(challenge) {
  const methods = Array.isArray(challenge?.methods) ? challenge.methods : [];
  const details = methods.map((item) => {
    const method = typeof item?.method === "string" && item.method ? item.method : "未知方式";
    const state = item?.available === true ? "可用" : "不可用";
    return typeof item?.reason === "string" && item.reason
      ? `${method}（${state}：${item.reason}）` : `${method}（${state}）`;
  });
  const expiry = challenge?.expires_at ? ` 该挑战在 ${challenge.expires_at} 到期。` : "";
  return `站点要求两步验证。${details.length ? `可用方式：${details.join("、")}。` : ""}`
    + `请填写两步验证码后再次点击「查询状态」；验证完成前不会重新提交密码。${expiry}`;
}

function turnstileMessage(challenge) {
  const operation = challenge?.operation === "checkin" ? "签到" : "登录";
  const site = typeof challenge?.site === "string" && challenge.site ? `（站点：${challenge.site}）` : "";
  return `站点要求${operation}人机验证${site}：请在站点原始页面完成，把验证结果填入「Turnstile 验证结果」后重试。`
    + "登录与签到需要分别完成验证。";
}

function newApiError(status, message) {
  return new ApiError(message, status || 502);
}

function raiseChallenge(challenge) {
  if (challenge.type === "password_encryption") {
    throw new ApiError("站点要求加密密码，但浏览器加密能力不可用，未提交登录请求。", 428, { challenge });
  }
  if (challenge.type === "two_factor") throw new ApiError(twoFactorMessage(challenge), 428, { challenge });
  if (challenge.type === "passkey") throw new ApiError(PASSKEY_MESSAGE, 428, { challenge });
  if (challenge.type === "turnstile") throw new ApiError(turnstileMessage(challenge), 428, { challenge });
  throw new ApiError("站点返回了不支持的验证要求，未提交登录请求。", 428, { challenge });
}

function rememberChallenge(error) {
  const challenge = error?.data?.challenge;
  pendingTwoFactor = challenge?.type === "two_factor" ? challenge : null;
  pendingPasskey = challenge?.type === "passkey" ? challenge : null;
}

function browserCrypto() {
  const value = globalThis.crypto;
  if (!value || !value.subtle || typeof value.getRandomValues !== "function") {
    throw new ApiError("浏览器未提供 Web Crypto，无法加密密码，未提交登录请求。", 428);
  }
  return value;
}

function base64(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function pemBytes(publicKey) {
  const body = String(publicKey || "").replace(/-----(?:BEGIN|END)[^-]+-----/g, "").replace(/\s+/g, "");
  if (!body) throw new ApiError("站点未提供有效的加密公钥，未提交登录请求。", 428);
  const binary = atob(body);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

// Hybrid v2 envelope: fresh AES-256-GCM key per attempt, 12-byte nonce, AAD
// "password-v2:<kid>", RSA-OAEP SHA-256 wrap with label "password-v2".
async function encryptPassword(password, challenge) {
  const kid = challenge?.kid;
  if (typeof kid !== "string" || !kid) {
    throw new ApiError("站点未提供加密密钥编号，未提交登录请求。", 428);
  }
  const webcrypto = browserCrypto();
  const encoder = new TextEncoder();
  const label = encoder.encode("password-v2");
  const rawKey = webcrypto.getRandomValues(new Uint8Array(32));
  const nonce = webcrypto.getRandomValues(new Uint8Array(12));
  try {
    let wrappingKey;
    try {
      wrappingKey = await webcrypto.subtle.importKey(
        "spki", pemBytes(challenge.public_key),
        { name: "RSA-OAEP", hash: "SHA-256" }, false, ["encrypt"],
      );
    } catch {
      throw new ApiError("站点提供的加密公钥无法使用，未提交登录请求。", 428);
    }
    const dataKey = await webcrypto.subtle.importKey("raw", rawKey, { name: "AES-GCM" }, false, ["encrypt"]);
    const wrapped = new Uint8Array(await webcrypto.subtle.encrypt({ name: "RSA-OAEP", label }, wrappingKey, rawKey));
    const sealed = new Uint8Array(await webcrypto.subtle.encrypt({
      name: "AES-GCM", iv: nonce, additionalData: encoder.encode(`password-v2:${kid}`), tagLength: 128,
    }, dataKey, encoder.encode(password)));
    return {
      password_encrypted: `v2.${base64(wrapped)}.${base64(nonce)}.${base64(sealed)}`,
      encryption_key_id: kid,
    };
  } finally {
    rawKey.fill(0);
    nonce.fill(0);
  }
}

async function readJson(response) {
  return response.json().catch(() => {
    throw new ApiError(`服务返回了无效响应（HTTP ${response.status}）。`, 502);
  });
}

// One abort timer covers the headers and the full body read.
async function requestJson(path, init, timeoutMessage) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT);
  try {
    const response = await fetch(path, { ...init, signal: controller.signal });
    const data = await readJson(response);
    return { response, data };
  } catch (error) {
    if (isTimeout(error)) throw new ApiError(timeoutMessage, 504);
    if (isNetworkError(error)) throw new ApiError("连接失败，请确认本地服务和网络正常。", 502);
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

function bearerRequest(account, method) {
  const token = typeof account?.token === "string" ? account.token.trim() : "";
  if (!token || !TOKEN_PATTERN.test(token)) {
    throw new ApiError("请填写 Token 或完整的 Authorization: Bearer … 值。", 401);
  }
  return {
    method,
    headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
    cache: "no-store", credentials: "omit",
  };
}

// Every call takes an explicit account so batch work never reads or mutates the form.
async function api(account, path, method = "GET") {
  const { response, data } = await requestJson(path, bearerRequest(account, method),
    "请求超时，请查询签到状态后再操作。");
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new ApiError("服务返回的数据格式不正确。", 502);
  }
  if (response.status === 401 || data.code === 401) {
    throw new ApiError("访问 Token 已失效或无效，请用邮箱密码登录，或重新复制 Token。", 401);
  }
  if (response.status === 409 || data.code === 409) {
    throw new ApiError(data.message || "本轮已签到。", 409);
  }
  if (!response.ok || data.code !== 0) {
    throw new ApiError(data.message || `请求失败（HTTP ${response.status}）。`, data.code || response.status);
  }
  return decodeData(data);
}

function siteValue() {
  return ui.site.value.trim();
}

function credentials() {
  return { site: siteValue(), username: ui.username.value, password: ui.password.value };
}

function providerInit(account, verification, encrypted) {
  const body = account.provider === "newapi"
    ? { site: account.site, username: account.username, password: account.password }
    : { site: account.site, username: "", password: "" };
  const payload = { ...(verification || {}) };
  if (encrypted) Object.assign(payload, encrypted);
  if (Object.keys(payload).length) body.verification = payload;
  return {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    cache: "no-store", credentials: "omit", body: JSON.stringify(body),
  };
}

function activeAccount() {
  const value = provider();
  if (value === "newapi") {
    const fields = credentials();
    if (!fields.site) throw new ApiError("请填写 New API 站点 / API URL。", 400);
    if (!fields.username) throw new ApiError("请填写 New API 用户名。", 400);
    if (!fields.password) throw new ApiError("请填写 New API 密码。", 400);
    return { provider: "newapi", site: fields.site, username: fields.username, password: fields.password };
  }
  const token = tokenValue();
  if (!token || !TOKEN_PATTERN.test(token)) {
    throw new ApiError("请填写 Token 或完整的 Authorization: Bearer … 值。", 401);
  }
  return { provider: "chatflows", site: CHATFLOWS_SITE, token };
}

async function newapiCall(account, path, verification, timeoutMessage) {
  let encrypted = null;
  let payload = verification ? { ...verification } : null;
  let result = await requestJson(path, providerInit(account, payload, encrypted), timeoutMessage);
  let status = Number(result.response.status || result.data?.code || 0);
  let challenge = decodeChallenge(result.data);
  if (status === 428 && challenge?.type === "password_encryption") {
    encrypted = await encryptPassword(account.password, challenge);
    result = await requestJson(path, providerInit(account, payload, encrypted), timeoutMessage);
    status = Number(result.response.status || result.data?.code || 0);
    challenge = decodeChallenge(result.data);
    if (status === 428 && challenge?.type === "password_encryption") {
      throw new ApiError("站点再次要求加密密码，已停止重试，未提交明文密码。", 428, { challenge });
    }
  }
  return { response: result.response, data: result.data, status, encrypted: Boolean(encrypted) };
}

function raiseNewApi({ response, data, status }, path) {
  if (Number(data?.code) === 413 || response.status === 413) throw new ApiError(REQUEST_TOO_LARGE, 413);
  const challenge = decodeChallenge(data);
  if (challenge) raiseChallenge(challenge);
  if (!response.ok || data.code !== 0) {
    if (path !== "/api/chatflows/refresh" && data.message === SESSION_LOST) throw new ApiError(SESSION_LOST, status || 409);
    if (status === 401 || data.code === 401) throw new ApiError(messageOf(data, response), 401);
    throw new ApiError(messageOf(data, response), status || 502);
  }
}

async function newapiStatus(account, verification = null) {
  const result = await newapiCall(account, "/api/newapi/status", verification, "查询超时，请重新查询状态。");
  raiseNewApi(result, "/api/newapi/status");
  const status = verifiedStatus(decodeData(result.data));
  return { status, encrypted: result.encrypted };
}

async function loadStatus() {
  if (provider() === "newapi") {
    const account = activeAccount();
    const code = ui.twoFactorCode.value.trim();
    const turnstile = ui.turnstileToken.value.trim();
    const verification = code ? { code } : turnstile ? { turnstile } : null;
    if (turnstile) ui.turnstileToken.value = "";
    const result = await newapiStatus(account, verification);
    if (code) ui.twoFactorCode.value = "";
    pendingTwoFactor = null;
    pendingPasskey = null;
    renderStatus(result.status, turnstile ? { turnstile } : null);
    return result.status;
  }
  const status = await chatflowsStatus(formChatflowsAccount());
  pendingTwoFactor = null;
  pendingPasskey = null;
  renderStatus(status);
  return status;
}

function failQuery(error) {
  rememberChallenge(error);
  renderStatus(null, null);
  notify(error.message, "error");
}

async function run(action, work) {
  if (busy) return;
  busy = true;
  activeAction = action;
  syncControls();
  try {
    await work();
  } finally {
    busy = false;
    activeAction = "";
    syncControls();
  }
}

ui.providerSelect.addEventListener("change", () => {
  if (busy) return;
  syncProvider();
  credentialsChanged();
  notify(provider() === "newapi"
    ? "已切换到 New API，请填写站点、用户名和密码后查询状态。"
    : "已切换凭据方式，请填写访问 Token 后查询状态。");
});

ui.token.addEventListener("input", () => {
  credentialsChanged();
  notify("Token 已更新，请查询状态。");
});

for (const element of [ui.refreshToken, ui.site, ui.username, ui.password]) {
  element.addEventListener("input", () => credentialsChanged());
}

ui.accountSelect.addEventListener("change", () => {
  if (!busy) selectAccount();
});

ui.saveAccountButton.addEventListener("click", () => {
  void run("save", async () => {
    notify("正在验证账号并保存…");
    const key = currentKey();
    const stripped = key ? savedAccounts.find((account) => tryKey(account) === key) || null : null;
    try {
      const status = await loadStatus();
      saveAccount(status, stripped);
      closeModal(ui.credentialDialog);
    } catch (error) {
      renderStatus(null, null);
      notify(`账号未保存：${error.message}`, "error");
    }
  });
});

ui.deleteAccountButton.addEventListener("click", () => {
  if (busy || !currentKey()) return;
  deleteAccount();
  if (!currentKey()) closeModal(ui.credentialDialog);
});

// A saved account's query from the dialog closes it so the status is visible;
// an unsaved one stays open next to the save button.
function queryStatus(fromDialog) {
  void run("query", async () => {
    notify("正在查询签到状态…");
    try {
      const status = await loadStatus();
      notify(status.checked_in ? "本轮已签到，下次重置后可再次领取。"
        : status.can_checkin ? "状态已更新，可以签到领取额度。" : "状态已更新，当前不可签到。");
      if (fromDialog && currentKey()) closeModal(ui.credentialDialog);
    } catch (error) {
      // An expired session or a site challenge needs the credential form.
      const expired = error.code === 401 && provider() === "chatflows";
      if (!fromDialog && (expired || error?.data?.challenge)) {
        openCredentialDialog(expired ? ui.chatflowsEmail : null);
      }
      failQuery(error);
    }
  });
}

function chooseAccount(key) {
  if (busy) return;
  ui.accountSelect.value = key;
  selectAccount();
  if (currentKey()) queryStatus(false);
}

ui.tokenForm.addEventListener("submit", (event) => {
  event.preventDefault();
  queryStatus(true);
});

ui.queryButton.addEventListener("click", () => {
  if (busy) return;
  if (!hasCredentials()) {
    openCredentialDialog();
    notify("请先填写凭据，再查询状态。", "warning");
    return;
  }
  queryStatus(false);
});

ui.addAccountButton.addEventListener("click", () => {
  if (busy) return;
  ui.accountSelect.value = "";
  selectAccount();
  openCredentialDialog();
});

ui.editAccountButton.addEventListener("click", () => openCredentialDialog());
ui.transferButton.addEventListener("click", () => openModal(ui.transferDialog, ui.transferMessage));

for (const [dialog, closer] of [
  [ui.credentialDialog, ui.closeDialogButton], [ui.transferDialog, ui.closeTransferButton],
]) {
  let pressedBackdrop = false;
  closer.addEventListener("click", () => closeModal(dialog));
  // Close on a backdrop click, but not when a text selection drags out of the form.
  dialog.addEventListener("pointerdown", (event) => { pressedBackdrop = event.target === dialog; });
  dialog.addEventListener("click", (event) => {
    if (pressedBackdrop && event.target === dialog) closeModal(dialog);
    pressedBackdrop = false;
  });
}

ui.checkinButton.addEventListener("click", () => {
  if (!currentStatus?.can_checkin || currentStatus.checked_in) return;
  void run("checkin", async () => {
    notify("正在签到…");
    let resultMessage;
    let kind = "success";
    try {
      const account = activeAccount();
      const result = await checkinPayoff(account);
      resultMessage = result.amount == null ? "签到成功。" : `签到成功，已领取 +${number(result.amount)} 额度。`;
    } catch (error) {
      if (error.code === 409) {
        resultMessage = error.message;
        kind = "warning";
      } else {
        rememberChallenge(error);
        renderStatus(null, null);
        notify(error.code >= 500
          ? `${error.message} 签到结果尚未确认，请先点击「查询状态」。` : error.message, "error");
        return;
      }
    }
    renderStatus(null, null);
    try {
      await loadStatus();
      notify(resultMessage, kind);
    } catch (error) {
      notify(`${resultMessage} 刷新状态失败：${error.message} 请点击「查询状态」。`, "warning");
    }
  });
});

ui.refreshTokenButton.addEventListener("click", () => {
  void run("refresh", async () => {
    notify("正在使用 Refresh Token 续期…");
    try {
      await renewSelectedAccount();
    } catch (error) {
      notify(`续期失败：${error.message}`, "error");
    }
  });
});

async function postChatflowsLogin(path, body) {
  const { response, data } = await requestJson(path, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    cache: "no-store", credentials: "omit", body: JSON.stringify(body),
  }, "登录请求超时，请稍后重试。");
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new ApiError("登录服务返回的数据格式不正确。", 502);
  }
  if (response.status === 428) {
    const challenge = data.data?.challenge;
    if (challenge?.type !== "two_factor" || typeof challenge.temp_token !== "string" || !challenge.temp_token) {
      throw new ApiError("登录响应缺少两步验证信息。", 502);
    }
    return { challenge };
  }
  if (!response.ok || data.code !== 0) {
    throw new ApiError(messageOf(data, response), data.code || response.status);
  }
  const session = decodeData(data);
  const access = tokenText(session.access_token);
  if (!access) throw new ApiError("登录响应缺少有效的访问 Token。", 502);
  return { session: { access_token: access, refresh_token: tokenText(session.refresh_token) } };
}

// Returns the session, or null when a two-factor code is still needed. A
// pre-filled code completes both steps in one click; the password never leaves
// the form except in the single login request.
async function chatflowsLogin() {
  const totp = ui.chatflowsTotp.value.trim();
  if (totp && !/^[0-9]{6,8}$/.test(totp)) throw new ApiError("两步验证码应为 6 位数字。", 400);
  if (!pendingChatflowsLogin) {
    const email = ui.chatflowsEmail.value.trim();
    const password = ui.chatflowsPassword.value;
    if (!email) throw new ApiError("请填写邮箱。", 400);
    if (!password) throw new ApiError("请填写密码。", 400);
    const result = await postChatflowsLogin("/api/chatflows/login", { email, password });
    if (result.session) return result.session;
    const masked = result.challenge.user_email_masked;
    pendingChatflowsLogin = {
      temp_token: result.challenge.temp_token,
      masked: typeof masked === "string" ? masked : "",
    };
    if (!totp) return null;
  } else if (!totp) {
    throw new ApiError("请填写两步验证码。", 400);
  }
  // One attempt per challenge; a failed code falls back to a fresh login.
  const challenge = pendingChatflowsLogin;
  pendingChatflowsLogin = null;
  const result = await postChatflowsLogin("/api/chatflows/login/2fa",
    { temp_token: challenge.temp_token, totp_code: totp });
  if (!result.session) throw new ApiError("两步验证未完成，请重新登录。", 502);
  return result.session;
}

ui.chatflowsLoginButton.addEventListener("click", () => {
  if (provider() !== "chatflows") return;
  void run("login", async () => {
    notify(pendingChatflowsLogin ? "正在提交两步验证码…" : "正在登录…");
    let session;
    try {
      session = await chatflowsLogin();
    } catch (error) {
      notify(`登录失败：${error.message}`, "error");
      return;
    }
    if (!session) {
      const masked = pendingChatflowsLogin?.masked ? `（${pendingChatflowsLogin.masked}）` : "";
      notify(`该账号开启了两步验证${masked}：请填写验证器中的验证码，再点击「提交两步验证码」。`, "warning");
      return;
    }
    ui.chatflowsPassword.value = "";
    ui.chatflowsTotp.value = "";
    credentialsChanged();
    ui.token.value = session.access_token;
    ui.refreshToken.value = session.refresh_token;
    const saveHint = "点击「保存账号」可保存到当前浏览器（不保存密码）。";
    try {
      const status = await loadStatus();
      notify(`登录成功，已自动填入 Token 和 Refresh Token。${status.checked_in ? "本轮已签到。"
        : status.can_checkin ? "可以签到。" : "当前不可签到。"}${saveHint}`, "success");
    } catch (error) {
      renderStatus(null, null);
      notify(`登录成功，已自动填入 Token，但查询状态失败：${error.message}`, "warning");
    }
  });
});

for (const element of [ui.chatflowsEmail, ui.chatflowsPassword, ui.chatflowsTotp]) {
  element.addEventListener("keydown", (event) => {
    // Enter in a login field logs in instead of submitting the status query.
    if (event.key !== "Enter") return;
    event.preventDefault();
    ui.chatflowsLoginButton.click();
  });
}

ui.chatflowsEmail.addEventListener("input", () => {
  if (!pendingChatflowsLogin) return;
  pendingChatflowsLogin = null;
  syncControls();
});

function formChatflowsAccount() {
  const account = activeAccount();
  const refresh = formRefreshToken();
  const extended = refresh ? { ...account, refresh_token: refresh } : { ...account };
  const key = currentKey();
  const saved = key ? savedAccounts.find((item) => tryKey(item) === key) || null : null;
  if (saved && saved.provider === "chatflows" && saved.token === account.token) {
    extended.id = String(saved.id);
    extended.sourceKey = "form";
  }
  return extended;
}

async function newapiCheckin(account) {
  const turnstile = ui.turnstileToken.value.trim();
  if (turnstile) ui.turnstileToken.value = "";
  const result = await newapiCall(account, "/api/newapi/checkin", turnstile ? { turnstile } : null,
    "签到请求超时，结果尚未确认，请先查询状态。");
  raiseNewApi(result, "/api/newapi/checkin");
  return decodeData(result.data);
}

// One check-in POST for the active account; an ambiguous result is never retried.
async function checkinPayoff(account) {
  return account.provider === "newapi"
    ? newapiCheckin(account) : api(account, "/api/checkin", "POST");
}

// Baseline behaviour: switching to a verified identity strips redundant stored
// fields from the record that shared this page's credentials (never other records).
function reconcileEntry(entry, stripped) {
  const api = accountsApi();
  if (!stripped) return entry;
  let identity;
  try {
    identity = api.key(stripped);
  } catch {
    return entry;
  }
  if (identity !== api.key(entry)) return entry;
  const accepted = api.validateAccount(entry);
  const source = api.validateAccount(stripped);
  for (const field of ["username", "password", "token", "refresh_token"]) {
    if (!Object.prototype.hasOwnProperty.call(accepted, field)) accepted[field] = source[field];
  }
  return accepted;
}

function saveAccount(status, stripped = null) {
  const api = accountsApi();
  const accounts = readAccounts();
  const entry = reconcileEntry(buildEntry(status), stripped);
  const key = api.key(entry);
  const existed = accounts.some((account) => api.key(account) === key);
  savedAccounts = writeAccounts(api.upsert(accounts, entry));
  const persisted = savedAccounts.find((account) => api.key(account) === key) || entry;
  currentAccount = persisted;
  renderAccounts(key);
  if (existed) {
    notify("已更新该账号的备注和凭据。", "success");
  } else {
    notify(`已保存新账号（ID ${persisted.id}），原选中账号保持不变。`, "success");
  }
}

function buildEntry(status) {
  const api = accountsApi();
  const id = String(status.user_id ?? "");
  if (!ID_PATTERN.test(id)) throw new Error("接口未返回有效的账号 ID，账号未保存。");
  const name = ui.accountName.value.trim().slice(0, 60);
  const email = String(status.email || "").slice(0, 254);
  const site = provider() === "newapi" ? api.normalizeSite(siteValue()) : CHATFLOWS_SITE;
  const entry = { provider: provider(), site, id, name, email };
  if (provider() === "newapi") {
    entry.username = ui.username.value;
    entry.password = ui.password.value;
  } else {
    entry.token = tokenValue();
    const refresh = formRefreshToken();
    if (refresh) entry.refresh_token = refresh;
  }
  return entry;
}

function deleteAccount() {
  try {
    const api = accountsApi();
    const accounts = readAccounts();
    const key = currentKey();
    if (!accounts.some((account) => api.key(account) === key)) {
      throw new Error("该账号已不在已保存列表中，未做任何更改。");
    }
    savedAccounts = writeAccounts(api.remove(accounts, key));
    currentAccount = null;
    clearCredentials();
    clearVerification();
    renderAccounts();
    renderStatus(null, null);
    notify("已删除此账号的本地保存记录。", "success");
  } catch (error) {
    notify(error.message, "error");
  }
}

// --- refresh-token renewal --------------------------------------------------

function credentialMatches(saved, snapshot) {
  if (saved.provider === "chatflows") {
    return saved.token === snapshot.token && (saved.refresh_token || "") === (snapshot.refresh_token || "");
  }
  return saved.username === snapshot.username && saved.password === snapshot.password;
}

function tokenText(value) {
  return typeof value === "string" && TOKEN_PATTERN.test(value) ? value : "";
}

// The refresh credential is always the one typed into the form, never inferred
// from a selected record whose access token has since been edited.
function formRefreshToken() {
  const typed = ui.refreshToken.value.trim();
  if (typed) return typed;
  const key = currentKey();
  const saved = key ? savedAccounts.find((account) => tryKey(account) === key) || null : null;
  if (!saved || saved.provider !== "chatflows") return "";
  if (saved.token !== tokenValue() || !saved.refresh_token) return "";
  return saved.refresh_token;
}

async function requestRotation(refresh) {
  if (!refresh) {
    throw new ApiError("没有 Refresh Token，无法续期。请用邮箱密码登录，或填写 Refresh Token。", 401);
  }
  if (!TOKEN_PATTERN.test(refresh)) throw new ApiError("Refresh Token 格式不正确。", 400);
  const { response, data } = await requestJson("/api/chatflows/refresh",
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      cache: "no-store", credentials: "omit", body: JSON.stringify({ refresh_token: refresh }),
    }, "续期请求超时，请重新登录官网获取凭据。");
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new ApiError("续期服务返回的数据格式不正确。", 502);
  }
  if (!response.ok || data.code !== 0) {
    throw new ApiError(data.message || `续期失败（HTTP ${response.status}）。`, data.code || response.status);
  }
  const rotated = decodeData(data);
  const access = tokenText(rotated.access_token);
  const refreshToken = tokenText(rotated.refresh_token);
  if (!access || !refreshToken) throw new ApiError("续期响应缺少有效的访问或刷新凭据。", 502);
  return { access_token: access, refresh_token: refreshToken };
}

function persistedRotation(snapshot, access, refresh) {
  const api = accountsApi();
  if (snapshot.sourceKey === "form") {
    ui.token.value = access;
    ui.refreshToken.value = refresh;
  }
  let stored;
  try {
    stored = readAccounts();
  } catch (error) {
    return { stored: false, warning: error.message };
  }
  const key = api.key(snapshot);
  const index = stored.findIndex((item) => api.key(item) === key);
  if (index < 0) return { stored: false, warning: "该账号已被删除，续期凭据未写回保存记录。" };
  if (!credentialMatches(stored[index], snapshot)) {
    return { stored: false, warning: "保存记录已被其他标签页更改，保留其最新凭据，未覆盖。" };
  }
  const updated = { ...stored[index], token: access, refresh_token: refresh };
  try {
    savedAccounts = writeAccounts(stored.map((item, position) => position === index ? updated : item));
  } catch (error) {
    return { stored: false, warning: error.message };
  }
  const persisted = savedAccounts.find((item) => api.key(item) === key);
  if (persisted && String(persisted.id) === String(snapshot.id)) {
    if (currentKey() === key) renderAccounts(key);
    return { stored: true, warning: "" };
  }
  return { stored: false, warning: "续期后的账号身份与保存记录不一致，未写回。" };
}

// A 401 status GET may refresh once and retry the GET. Batch passes the saved
// record so the typed form stays untouched.
async function chatflowsStatus(account) {
  try {
    return verifiedStatus(await api(account, "/api/checkin/status"));
  } catch (error) {
    if (error.code !== 401) throw error;
    if (!account.refresh_token) {
      throw new ApiError("访问 Token 已过期（未登录或登录已过期）。请在凭据弹窗中用邮箱密码登录获取新 Token，或填写 Refresh Token 后重新查询。", 401);
    }
  }
  const snapshot = { ...account };
  const rotated = await requestRotation(snapshot.refresh_token);
  const status = verifiedStatus(await api({ ...snapshot, token: rotated.access_token }, "/api/checkin/status"));
  const identity = status.user_id === null || status.user_id === undefined ? "" : String(status.user_id);
  if (snapshot.id && identity !== String(snapshot.id)) {
    throw new ApiError("续期后的账号身份与保存记录不一致，未写回保存记录。", 502);
  }
  persistRotation({ ...snapshot, id: snapshot.id ? String(snapshot.id) : "" }, rotated);
  return status;
}

function persistRotation(snapshot, rotated) {
  if (snapshot.sourceKey === "form") {
    ui.token.value = rotated.access_token;
    ui.refreshToken.value = rotated.refresh_token;
  }
  if (!snapshot.id || !snapshot.sourceKey) return;
  const result = persistedRotation(snapshot, rotated.access_token, rotated.refresh_token);
  if (!result.stored && result.warning) notify(`${result.warning} 新的凭据仍在当前输入中可用。`, "warning");
}

async function renewSelectedAccount() {
  const api = accountsApi();
  const key = currentKey();
  const saved = key ? savedAccounts.find((account) => api.key(account) === key) || null : null;
  const typedToken = tokenValue();
  const sameAsSaved = Boolean(saved) && saved.provider === "chatflows" && saved.token === typedToken
    && (saved.refresh_token || "") === formRefreshToken();
  const snapshot = sameAsSaved ? { ...saved, id: String(saved.id), sourceKey: "form" } : null;
  const rotated = await requestRotation(formRefreshToken());
  ui.token.value = rotated.access_token;
  ui.refreshToken.value = rotated.refresh_token;
  let identity;
  try {
    identity = verifiedStatus(await api({ provider: "chatflows", token: rotated.access_token },
      "/api/checkin/status"));
  } catch (error) {
    renderStatus(null, null);
    notify(`续期已返回新的凭据并替换了当前输入，但验证失败：${error.message} 请先查询状态。`, "warning");
    return;
  }
  const message = `续期成功：访问 Token 与 Refresh Token 已更新，账号 ID ${identity.user_id} 已复核。`;
  if (!snapshot || identity.user_id === null || identity.user_id === undefined
      || String(identity.user_id) !== String(snapshot.id)) {
    renderStatus(identity);
    notify(`${message} 这些凭据不属于当前保存记录，未写回保存记录；如需保存请点击「保存账号」。`, "warning");
    return;
  }
  const result = persistedRotation(snapshot, rotated.access_token, rotated.refresh_token);
  renderStatus(identity);
  notify(result.stored ? `${message} 保存记录已更新。` : `${message} ${result.warning}`, result.stored ? "success" : "warning");
}

// --- full batch check-in ----------------------------------------------------

function batchDetail(status) {
  const parts = [];
  const reward = rewardText(status);
  if (reward !== "—") parts.push(`奖励 +${reward}`);
  const balance = number(status?.balance);
  if (balance !== "—") parts.push(`余额 ${balance}`);
  return parts.join("，");
}

async function accountStatus(account) {
  if (account.provider === "newapi") {
    return (await newapiStatus(account)).status;
  }
  return chatflowsStatus(account);
}

function manualReason(challenge) {
  if (challenge?.type === "turnstile") return "站点要求人机验证，需在原始页面完成";
  if (challenge?.type === "passkey") return "站点要求 Passkey 验证，需原地登录";
  if (challenge?.type === "two_factor") return "站点要求两步验证，需人工填写验证码";
  if (challenge?.type === "password_encryption") return "站点密码加密要求无法自动完成";
  return "站点要求人工验证";
}

async function batchAccount(account) {
  const entry = { account, name: accountResultName(account), result: "failure", detail: "" };
  let status;
  try {
    status = await accountStatus(account);
  } catch (error) {
    const challenge = error?.data?.challenge;
    if (challenge) {
      entry.result = "manual";
      entry.detail = `${manualReason(challenge)}：${error.message}`;
      return entry;
    }
    entry.detail = error.message;
    return entry;
  }
  if (status.checked_in || !status.can_checkin) {
    entry.result = status.checked_in ? "checked" : "unavailable";
    entry.detail = status.checked_in ? batchDetail(status)
      : typeof status.message === "string" && status.message ? status.message : "当前不可签到";
    return entry;
  }
  try {
    const result = account.provider === "newapi"
      ? await newapiCheckin(account) : await api(account, "/api/checkin", "POST");
    entry.result = "success";
    entry.detail = result.amount == null ? batchDetail(status) : `已领取 +${number(result.amount)}`;
  } catch (error) {
    const challenge = error?.data?.challenge;
    if (error.code === 409) {
      entry.result = "checked";
      entry.detail = error.message;
    } else if (challenge) {
      entry.result = "manual";
      entry.detail = `${manualReason(challenge)}：${error.message}`;
    } else {
      entry.detail = error.code >= 500 ? `${error.message}（结果未确认，需先查询状态）` : error.message;
    }
    return entry;
  }
  // Confirm the result with a status query; the check-in POST is never repeated.
  try {
    const refreshed = await accountStatus(account);
    entry.detail = batchDetail(refreshed) || entry.detail;
  } catch {
    entry.detail = entry.detail || "签到成功，状态刷新失败";
  }
  return entry;
}

ui.batchButton.addEventListener("click", () => {
  if (busy) return;
  void run("batch", async () => {
    const api = accountsApi();
    let snapshot;
    try {
      snapshot = readAccounts().map((account) => api.validateAccount(account));
    } catch (error) {
      notify(error.message, "error");
      return;
    }
    if (!snapshot.length) {
      notify("没有可批量签到的已保存账号。", "warning");
      return;
    }
    batchResults = [];
    renderBatchResults();
    notify(`正在按顺序处理 ${snapshot.length} 个账号…`);
    let position = 0;
    for (const account of snapshot) {
      position += 1;
      let entry;
      try {
        entry = await batchAccount(account);
      } catch (error) {
        entry = { account, name: accountResultName(account), result: "failure", detail: error.message };
      }
      batchResults.push(entry);
      renderBatchResults();
      notify(`正在批量签到（${position}/${snapshot.length}）：${entry.name} · ${RESULT_LABELS[entry.result]}`);
    }
    const counts = { success: 0, checked: 0, unavailable: 0, failure: 0, manual: 0 };
    for (const item of batchResults) counts[item.result] = (counts[item.result] || 0) + 1;
    notify(`批量签到完成：成功 ${counts.success}，已签到 ${counts.checked}，不可签到 ${counts.unavailable}，`
      + `失败 ${counts.failure}，需要人工验证 ${counts.manual}。`, counts.failure ? "warning" : "success");
  });
});

// --- import and export ------------------------------------------------------

ui.exportButton.addEventListener("click", () => {
  void run("export", async () => {
    try {
      const text = accountsApi().exportText(readAccounts());
      const blob = new Blob([text], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = "gateway-checkin-accounts.json";
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      notify("已导出账号文件；该文件包含账号凭据，请妥善保管。", "success");
    } catch (error) {
      notify(error.message, "error");
    }
  });
});

ui.importFile.addEventListener("change", () => {
  syncControls();
  if (!ui.importFile.value) return;
  notify("已选择账号文件，点击「导入账号」后先完整校验再写入。");
});

ui.importButton.addEventListener("click", () => {
  void run("import", async () => {
    try {
      const api = accountsApi();
      const file = ui.importFile.files && ui.importFile.files[0];
      if (!file) throw new Error("请先选择导入文件。");
      const text = await file.text();
      const incoming = api.parseImport(text);
      const policy = ui.importPolicy.value === "replace" ? "replace" : "skip";
      const merged = api.merge(readAccounts(), incoming, policy);
      savedAccounts = writeAccounts(merged.accounts);
      renderAccounts(currentKey());
      notify(`导入完成：新增 ${merged.added}，替换 ${merged.updated}，跳过重复 ${merged.skipped}。`
        + "导入文件包含账号凭据，请确认来源可信。", "success");
    } catch (error) {
      notify(`导入失败，未更改已保存账号：${error.message}`, "error");
    }
  });
});

try {
  syncProvider();
  syncControls();
  renderBatchResults();
  savedAccounts = readAccounts();
  renderAccounts();
  if (savedAccounts.length) notify(`已加载 ${savedAccounts.length} 个保存账号，请选择账号并查询状态。`);
} catch (error) {
  renderAccounts();
  notify(error.message, "warning");
}
