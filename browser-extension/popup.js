const status = document.getElementById("status");
const approve = document.getElementById("approve");
const cancel = document.getElementById("cancel");
let review;
// Chrome exposes only `chrome`; Firefox 128+ exposes both, preferring `browser`.
const extensionApi = globalThis.browser || globalThis.chrome;
const send = (message) => extensionApi.runtime.sendMessage(message);
const errors = {
  CHECKIN_FAIL_CLOSED: "本版签到续接尚待独立的上游协议接线；没有发起验证或签到。",
  PAGE_CHANGED: "页面已变化，请在原页面重新批准。",
  WRONG_PAGE: "当前不是待验证面板或刚打开的上游登录页面。",
  SESSION_LOST: "没有可用的本次会话，请回原面板重新发起并批准。",
};
function show(result) {
  approve.hidden = true;
  if (!result?.ok) { status.textContent = errors[result?.error] || errors.SESSION_LOST; return; }
  review = result;
  const request = result.request;
  if (request) {
    document.getElementById("binding").hidden = false;
    for (const [id, value] of Object.entries({ panel: request.panelOrigin, site: request.siteOrigin,
      account: request.accountId, operation: `${request.action} / ${request.kind}`, nonce: request.requestNonce })) {
      document.getElementById(id).textContent = value;
    }
    cancel.hidden = false;
  }
  switch (result.type) {
    case "panel": status.textContent = "核对以上绑定后，批准打开上游验证窗口。"; approve.textContent = "批准此面板的一次操作"; approve.hidden = false; break;
    case "upstream": status.textContent = "这是刚打开的上游文档。批准后仅渲染独立验证框，结果只续接原面板操作。"; approve.textContent = "批准在此文档显示独立验证框"; approve.hidden = false; break;
    case "opened": status.textContent = "已打开上游窗口。请在那个窗口再点击工具栏扩展并批准。"; break;
    case "running": status.textContent = "请在上游窗口完成独立验证框；此处不会接收或显示验证结果。"; break;
    case "busy": status.textContent = "已有待处理的操作，请到已打开的上游窗口继续，或先取消。"; break;
    case "cancelled": status.textContent = "本次验证已取消。"; cancel.hidden = true; break;
    default: status.textContent = errors.SESSION_LOST;
  }
}
approve.addEventListener("click", async (event) => {
  if (!event.isTrusted || !review || approve.disabled) return;
  approve.disabled = true;
  try { show(await send({ type: `approve-${review.type}`, reviewId: review.reviewId })); }
  catch { show({ ok: false }); }
  finally { approve.disabled = false; }
});
cancel.addEventListener("click", async (event) => {
  if (!event.isTrusted) return;
  try { show(await send({ type: "cancel" })); } catch { show({ ok: false }); }
});
void send({ type: "inspect" }).then(show, () => show({ ok: false }));
