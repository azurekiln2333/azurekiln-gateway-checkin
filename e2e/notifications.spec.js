import { test, expect } from "./fixtures.js";
import { UPSTREAMS } from "./test-data.js";
import { addSub2Account } from "./helpers.js";

const receiver = `${UPSTREAMS.sub2api.url}/notifications/receive`;

async function openSettings(page) {
  await page.getByRole("button", { name: "设置", exact: true }).click();
  return page.getByRole("dialog", { name: "设置", exact: true });
}

async function expand(dialog, name) {
  const panel = dialog.locator("details").filter({ has: dialog.page().locator("summary", { hasText: name }) });
  if (await panel.getAttribute("open") === null) await panel.locator("summary").click();
  return panel;
}

test("通知设置保存 Webhook、测试送达并显示结果，秘密字段只写不读", async ({ page, request }) => {
  let dialog = await openSettings(page);
  const webhook = await expand(dialog, "通用 Webhook");
  await webhook.getByLabel("启用 Webhook").setChecked(true, { force: true });
  await webhook.getByLabel("Webhook 地址", { exact: true }).fill(receiver);
  await webhook.getByLabel("自定义 Header（JSON）", { exact: true }).fill('{"X-Notify-Secret":"e2e-only-header"}');
  await dialog.getByLabel("签到失败通知").setChecked(true);
  await dialog.getByLabel("需要处理通知").setChecked(true);
  await dialog.getByLabel("每日汇总").setChecked(true);
  await dialog.getByLabel("汇总时间").fill("21:30");
  await dialog.getByRole("button", { name: "保存", exact: true }).click();
  await expect(dialog).toBeHidden();
  dialog = await openSettings(page);
  const saved = await expand(dialog, "通用 Webhook");
  await expect(saved.getByLabel("启用 Webhook")).toBeChecked();
  await expect(saved.getByLabel("Webhook 地址", { exact: true })).toHaveValue("");
  await expect(saved.getByLabel("Webhook 地址", { exact: true })).toHaveAttribute("placeholder", "已保存，留空则保持不变");
  await expect(saved.getByLabel("自定义 Header（JSON）", { exact: true })).toHaveValue("");
  await expect(dialog.getByLabel("每日汇总")).toBeChecked();
  await expect(dialog.getByLabel("汇总时间")).toHaveValue("21:30");
  await saved.getByRole("button", { name: "发送测试", exact: true }).click();
  await expect(saved.getByRole("status")).toContainText("测试通知已发送");
  const receipts = await request.get(`${UPSTREAMS.sub2api.url}/__control/notifications`);
  expect(receipts.ok()).toBeTruthy();
  const { notifications } = await receipts.json();
  expect(notifications).toHaveLength(1);
  expect(notifications[0].body).toEqual({
    event: "test", title: "网关签到 · 测试通知", message: "这是一条测试通知", at: expect.any(String),
  });
  expect(notifications[0].headers["x-notify-secret"]).toBe("e2e-only-header");
  // Clean through the real UI, retaining isolation from other specs.
  await saved.getByLabel("启用 Webhook").setChecked(false, { force: true });
  await dialog.getByLabel("每日汇总").uncheck();
  await dialog.getByRole("button", { name: "保存", exact: true }).click();
  await expect(dialog).toBeHidden();
});

test("通知设置显示测试失败且支持 Telegram 和 Bark 折叠表单", async ({ page }) => {
  let dialog = await openSettings(page);
  const webhook = await expand(dialog, "通用 Webhook");
  await webhook.getByLabel("Webhook 地址", { exact: true }).fill(`${UPSTREAMS.sub2api.url}/notifications/reject`);
  await dialog.getByRole("button", { name: "保存", exact: true }).click();
  await expect(dialog).toBeHidden();
  dialog = await openSettings(page);
  const saved = await expand(dialog, "通用 Webhook");
  await saved.getByRole("button", { name: "发送测试", exact: true }).click();
  await expect(saved.getByRole("status")).toContainText("通知发送失败");
  const telegram = await expand(dialog, "Telegram Bot");
  await expect(telegram.getByLabel("Bot Token", { exact: true })).toHaveAttribute("type", "password");
  await expect(telegram.getByLabel("Chat ID", { exact: true })).toBeVisible();
  const bark = await expand(dialog, "Bark");
  await expect(bark.getByLabel("Bark 服务器地址", { exact: true })).toBeVisible();
  await expect(bark.getByLabel("Bark 服务器地址", { exact: true })).not.toHaveAttribute("placeholder", "已保存，留空则保持不变");
  await expect(bark.getByLabel("Device Key", { exact: true })).toHaveAttribute("type", "password");
});

test("轮询到外部时区变化后，通知保存不覆盖新时区", async ({ page, request }) => {
  await addSub2Account(page, { label: "外部时区计划", time: "08:05" });
  const dialog = await openSettings(page);
  const updated = await request.put("/api/settings", { data: { timezone: "UTC" } });
  expect(updated.ok()).toBeTruthy();
  const planned = (await (await request.get("/api/state")).json()).accounts[0].nextRunAt;
  // Observe the real polling loop, not a manually patched client state.
  const polled = await page.waitForResponse((response) => response.url().endsWith("/api/state") && response.request().method() === "GET", { timeout: 25000 });
  expect((await polled.json()).settings.timezone).toBe("UTC");
  await expect(dialog.getByLabel("定时签到时区", { exact: true })).toHaveValue("Asia/Shanghai");
  const writes = [];
  const notificationWrites = [];
  const observe = (req) => {
    const pathname = new URL(req.url()).pathname;
    if (req.method() === "PUT" && pathname === "/api/settings") writes.push(req.postDataJSON());
    if (req.method() === "PUT" && pathname === "/api/notifications") notificationWrites.push(req.postDataJSON());
  };
  page.on("request", observe);
  try {
    const daily = dialog.getByLabel("每日汇总", { exact: true });
    await daily.setChecked(!await daily.isChecked());
    await dialog.getByRole("button", { name: "保存", exact: true }).click();
    await expect(dialog).toBeHidden();
    expect(writes).toEqual([]);
    expect(notificationWrites).toHaveLength(1);
    await expect(page.getByText("设置已保存", { exact: true })).toBeVisible();
    await expect(page.getByText("设置已保存，定时任务已按新时区重新计算", { exact: true })).toBeHidden();
    let current = (await (await request.get("/api/state")).json());
    expect(current.settings.timezone).toBe("UTC");
    expect(current.accounts[0].nextRunAt).toBe(planned);

    // An actual local edit already applied by another client is also a no-op.
    const again = await openSettings(page);
    await again.getByLabel("定时签到时区", { exact: true }).selectOption("Asia/Shanghai");
    expect((await request.put("/api/settings", { data: { timezone: "Asia/Shanghai" } })).ok()).toBeTruthy();
    await page.waitForResponse((response) => response.url().endsWith("/api/state") && response.request().method() === "GET", { timeout: 25000 });
    const aligned = (await (await request.get("/api/state")).json()).accounts[0].nextRunAt;
    await again.getByRole("button", { name: "保存", exact: true }).click();
    await expect(again).toBeHidden();
    expect(writes).toEqual([]);
    expect(notificationWrites).toHaveLength(1);
    current = (await (await request.get("/api/state")).json());
    expect(current.settings.timezone).toBe("Asia/Shanghai");
    expect(current.accounts[0].nextRunAt).toBe(aligned);
  } finally { page.off("request", observe); }
});

test("仅保存通知不重排账号，修改时区仍按原交互保存", async ({ page, request }) => {
  await addSub2Account(page, { label: "保留计划", time: "08:05" });
  const before = (await (await request.get("/api/state")).json()).accounts[0].nextRunAt;
  const timezoneWrites = [];
  const observe = (req) => {
    if (req.method() === "PUT" && new URL(req.url()).pathname === "/api/settings") timezoneWrites.push(req.postDataJSON());
  };
  page.on("request", observe);
  try {
    let dialog = await openSettings(page);
    const daily = dialog.getByLabel("每日汇总", { exact: true });
    const wasEnabled = await daily.isChecked();
    await daily.setChecked(!wasEnabled);
    await dialog.getByRole("button", { name: "保存", exact: true }).click();
    await expect(dialog).toBeHidden();
    expect(timezoneWrites).toEqual([]);
    expect((await (await request.get("/api/state")).json()).accounts[0].nextRunAt).toBe(before);
    dialog = await openSettings(page);
    const timezoneWritesForTimezoneOnlySave = [];
    const notificationWrites = [];
    const observeOnlyTimezone = (req) => {
      const pathname = new URL(req.url()).pathname;
      if (req.method() === "PUT" && pathname === "/api/settings") timezoneWritesForTimezoneOnlySave.push(req.postDataJSON());
      if (req.method() === "PUT" && pathname === "/api/notifications") notificationWrites.push(req.postDataJSON());
    };
    page.on("request", observeOnlyTimezone);
    try {
      await dialog.getByLabel("定时签到时区", { exact: true }).selectOption("UTC");
      await dialog.getByRole("button", { name: "保存", exact: true }).click();
      await expect(dialog).toBeHidden();
      expect(timezoneWritesForTimezoneOnlySave).toEqual([{ timezone: "UTC" }]);
      expect(notificationWrites).toEqual([]);
      expect((await (await request.get("/api/state")).json()).settings.timezone).toBe("UTC");
      await expect(page.getByText("设置已保存，定时任务已按新时区重新计算", { exact: true })).toBeVisible();
    } finally { page.off("request", observeOnlyTimezone); }
  } finally { page.off("request", observe); }
});
