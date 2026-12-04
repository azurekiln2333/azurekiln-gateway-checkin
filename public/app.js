"use strict";

const ui = Object.fromEntries([
  "tokenForm", "token", "queryButton", "checkinButton", "statusCard", "statusBadge",
  "reward", "account", "balance", "period", "checkedAt", "nextReset", "timezoneNote", "message",
  "accountSelect", "accountName", "saveAccountButton", "deleteAccountButton",
].map((id) => [id, document.getElementById(id)]));
const ACCOUNTS_KEY = "chatflows-checkin.accounts.v1";
const TOKEN_PATTERN = /^[A-Za-z0-9._~-]{1,8192}$/;
let savedAccounts = [];
let currentStatus = null;
let busy = false;
let activeAction = "";

function tokenValue() {
  return ui.token.value.trim().replace(/^(?:Authorization:\s*)?Bearer\s+/i, "").trim();
}

function notify(text, kind = "") {
  ui.message.textContent = text;
  ui.message.className = `message ${kind}`.trim();
}

function syncControls() {
  ui.token.disabled = busy;
  ui.accountSelect.disabled = busy;
  ui.accountName.disabled = busy;
  ui.saveAccountButton.disabled = busy;
  ui.deleteAccountButton.disabled = busy || !ui.accountSelect.value;
  ui.queryButton.disabled = busy;
  ui.checkinButton.disabled = busy || !currentStatus?.can_checkin || currentStatus?.checked_in === true;
  ui.statusCard.setAttribute("aria-busy", String(busy));
  ui.saveAccountButton.textContent = activeAction === "save" ? "验证并保存中…" : "保存账号";
  ui.queryButton.textContent = activeAction === "query" ? "查询中…" : "查询状态";
  ui.checkinButton.textContent = activeAction === "checkin" ? "签到中…"
    : !currentStatus ? "请先查询状态"
    : currentStatus.checked_in ? "本轮已签到"
    : currentStatus.can_checkin ? "立即签到" : "当前不可签到";
}

function readAccounts() {
  let raw;
  try {
    raw = localStorage.getItem(ACCOUNTS_KEY);
  } catch {
    throw new Error("浏览器未开放本地存储，账号保存不可用；仍可粘贴 Token 查询和签到。");
  }
  if (raw === null) return [];
  try {
    const saved = JSON.parse(raw);
    if (saved?.version !== 1 || !Array.isArray(saved.accounts)) throw new Error();
    const ids = new Set();
    for (const account of saved.accounts) {
      if (!account || typeof account.id !== "string" || !/^[1-9]\d{0,19}$/.test(account.id)
          || ids.has(account.id) || typeof account.name !== "string" || account.name.length > 60
          || typeof account.email !== "string" || account.email.length > 254
          || typeof account.token !== "string" || !TOKEN_PATTERN.test(account.token)) throw new Error();
      ids.add(account.id);
    }
    return saved.accounts;
  } catch {
    throw new Error("已保存账号的数据格式不正确。请在浏览器站点设置中清除此页面的数据后重新保存；仍可粘贴 Token 查询和签到。");
  }
}

function writeAccounts(accounts) {
  try {
    localStorage.setItem(ACCOUNTS_KEY, JSON.stringify({ version: 1, accounts }));
  } catch {
    throw new Error("账号保存失败，请检查浏览器本地存储权限或可用空间。");
  }
  savedAccounts = accounts;
}

function renderAccounts(selectedId = "") {
  const options = [{ id: "", name: "新增账号" }, ...savedAccounts].map((account) => {
    const option = document.createElement("option");
    option.value = account.id;
    option.textContent = account.id ? `${account.name || account.email || "账号"} · ID ${account.id}` : account.name;
    return option;
  });
  ui.accountSelect.replaceChildren(...options);
  ui.accountSelect.value = savedAccounts.some((account) => account.id === selectedId) ? selectedId : "";
  syncControls();
}

function selectAccount() {
  const account = savedAccounts.find((item) => item.id === ui.accountSelect.value);
  ui.accountName.value = account?.name || "";
  ui.token.value = account?.token || "";
  renderStatus(null);
  notify(account ? "已切换账号，请点击「查询状态」。" : "填写新账号的 Token 后，可查询状态或保存账号。");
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

function renderStatus(status) {
  currentStatus = status;
  const timezone = status?.timezone || "Asia/Shanghai";
  ui.reward.textContent = status ? `+${number(status.amount)}` : "—";
  ui.account.textContent = status ? `${status.email || "账户"} · ID ${status.user_id}` : "—";
  ui.balance.textContent = number(status?.balance);
  ui.period.textContent = status?.period_key || "—";
  ui.checkedAt.textContent = time(status?.checked_in_at, timezone);
  ui.nextReset.textContent = time(status?.next_reset_at, timezone);
  ui.timezoneNote.textContent = `时间按 ${timezone} 显示`;
  ui.statusBadge.textContent = !status ? "待查询"
    : status.checked_in ? "已签到" : status.can_checkin ? "可签到" : "不可签到";
  ui.statusBadge.className = `badge ${status?.checked_in ? "done" : status?.can_checkin ? "ready" : ""}`.trim();
  syncControls();
}

class ApiError extends Error {
  constructor(message, code) {
    super(message);
    this.code = code;
  }
}

async function api(path, method = "GET") {
  const token = tokenValue();
  if (!token || !TOKEN_PATTERN.test(token)) {
    throw new ApiError("请填写 Token 或完整的 Authorization: Bearer … 值。", 401);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30000);
  try {
    const response = await fetch(path, {
      method, headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      cache: "no-store", credentials: "omit", signal: controller.signal,
    });
    const data = await response.json().catch(() => {
      throw new ApiError(`服务返回了无效响应（HTTP ${response.status}）。`, 502);
    });
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      throw new ApiError("服务返回的数据格式不正确。", 502);
    }
    if (response.status === 401 || data.code === 401) {
      throw new ApiError("Token 已失效或无效，请登录官网并重新复制 Token。", 401);
    }
    if (response.status === 409 || data.code === 409) {
      throw new ApiError(data.message || "本轮已签到。", 409);
    }
    if (!response.ok || data.code !== 0) {
      throw new ApiError(data.message || `请求失败（HTTP ${response.status}）。`, data.code || response.status);
    }
    if (!data.data || typeof data.data !== "object" || Array.isArray(data.data)) {
      throw new ApiError("服务返回的数据格式不正确。", 502);
    }
    return data.data;
  } catch (error) {
    if (error.name === "AbortError") throw new ApiError("请求超时，请查询签到状态后再操作。", 504);
    if (error instanceof TypeError) throw new ApiError("连接失败，请确认本地服务和网络正常。", 502);
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function loadStatus() {
  const status = await api("/api/checkin/status");
  if (typeof status.can_checkin !== "boolean" || typeof status.checked_in !== "boolean") {
    throw new ApiError("签到状态数据不完整，请重新查询。", 502);
  }
  renderStatus(status);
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

ui.token.addEventListener("input", () => {
  renderStatus(null);
  notify("Token 已更新，请查询状态。");
});

ui.accountSelect.addEventListener("change", () => {
  if (!busy) selectAccount();
});

ui.saveAccountButton.addEventListener("click", () => {
  void run("save", async () => {
    notify("正在验证账号并保存…");
    try {
      await loadStatus();
    } catch (error) {
      renderStatus(null);
      notify(`账号未保存：${error.message}`, "error");
      return;
    }
    try {
      const id = String(currentStatus.user_id ?? "");
      if (!/^[1-9]\d{0,19}$/.test(id)) throw new Error("接口未返回有效的账号 ID，账号未保存。");
      const accounts = readAccounts();
      const entry = {
        id, name: ui.accountName.value.trim().slice(0, 60),
        email: String(currentStatus.email || "").slice(0, 254), token: tokenValue(),
      };
      const index = accounts.findIndex((account) => account.id === id);
      if (index < 0) accounts.push(entry);
      else accounts[index] = entry;
      writeAccounts(accounts);
      renderAccounts(id);
      ui.accountName.value = entry.name;
      notify(index < 0 ? "账号已保存，可在「已保存账号」中切换。" : "已更新该账号的备注和 Token。", "success");
    } catch (error) {
      notify(error.message, "error");
    }
  });
});

ui.deleteAccountButton.addEventListener("click", () => {
  if (busy || !ui.accountSelect.value) return;
  try {
    const accounts = readAccounts().filter((account) => account.id !== ui.accountSelect.value);
    writeAccounts(accounts);
    renderAccounts();
    selectAccount();
    notify("已删除此账号的本地保存记录。", "success");
  } catch (error) {
    notify(error.message, "error");
  }
});

ui.tokenForm.addEventListener("submit", (event) => {
  event.preventDefault();
  void run("query", async () => {
    notify("正在查询签到状态…");
    try {
      await loadStatus();
      notify(currentStatus.checked_in ? "本轮已签到，下次重置后可再次领取。"
        : currentStatus.can_checkin ? "状态已更新，可以签到领取额度。" : "状态已更新，当前不可签到。");
    } catch (error) {
      renderStatus(null);
      notify(error.message, "error");
    }
  });
});

ui.checkinButton.addEventListener("click", () => {
  if (!currentStatus?.can_checkin || currentStatus.checked_in) return;
  void run("checkin", async () => {
    notify("正在签到…");
    let resultMessage;
    let kind = "success";
    try {
      const result = await api("/api/checkin", "POST");
      resultMessage = result.amount == null ? "签到成功。" : `签到成功，已领取 +${number(result.amount)} 额度。`;
    } catch (error) {
      if (error.code === 409) {
        resultMessage = error.message;
        kind = "warning";
      } else {
        renderStatus(null);
        notify(error.code >= 500
          ? `${error.message} 签到结果尚未确认，请先点击「查询状态」。` : error.message, "error");
        return;
      }
    }
    renderStatus(null);
    try {
      await loadStatus();
      notify(resultMessage, kind);
    } catch (error) {
      notify(`${resultMessage} 刷新状态失败：${error.message} 请点击「查询状态」。`, "warning");
    }
  });
});

try {
  savedAccounts = readAccounts();
  renderAccounts();
  if (savedAccounts.length) notify(`已加载 ${savedAccounts.length} 个保存账号，请选择账号并查询状态。`);
} catch (error) {
  notify(error.message, "warning");
}
