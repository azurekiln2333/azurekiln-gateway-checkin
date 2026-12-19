export class ApiError extends Error {
  constructor(message, status = 0, code = "") {
    super(message);
    this.status = status;
    this.code = code;
  }
}

let unauthorizedHandler = null;
let requestEpoch = 0;

// Responses from a previous authenticated workspace must never reach callers.
export function invalidateRequests() { requestEpoch += 1; }

export function onUnauthorized(handler) {
  unauthorizedHandler = handler;
}

export async function api(path, { method = "GET", body } = {}) {
  const epoch = requestEpoch;
  let response;
  try {
    response = await fetch(path, {
      method,
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: "same-origin",
      cache: "no-store",
    });
  } catch {
    if (epoch !== requestEpoch) throw new ApiError("工作区已改变", 0, "CANCELLED");
    throw new ApiError("无法连接本地服务，请确认服务正在运行", 0, "NETWORK");
  }
  let data = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }
  if (epoch !== requestEpoch) throw new ApiError("工作区已改变", 0, "CANCELLED");
  if (!response.ok) {
    const error = new ApiError(data?.error?.message || `请求失败（HTTP ${response.status}）`, response.status, data?.error?.code || "");
    if (response.status === 401 && error.code === "AUTH_REQUIRED") unauthorizedHandler?.();
    throw error;
  }
  return data ?? {};
}

export const post = (path, body = {}) => api(path, { method: "POST", body });
export const put = (path, body = {}) => api(path, { method: "PUT", body });
export const del = (path) => api(path, { method: "DELETE" });
export const telegramStart = (siteId) => post(`/api/sites/${encodeURIComponent(siteId)}/telegram-auth/start`, {});
