import { test, expect, control } from "./fixtures.js";
import { addAccount, addSite, addSub2Account, accountCard, openAccountMenu } from "./helpers.js";
import { UPSTREAMS, APP_URL } from "./test-data.js";

// Protects AccountCard's stop/start menu action and visible status.
test("停用和启用账号更新卡片状态", async ({ page }) => {
  await addSub2Account(page, { label: "可停用账号" });
  const card = accountCard(page, "可停用账号");
  await openAccountMenu(card);
  await card.getByRole("menuitem", { name: "停用账号", exact: true }).click();
  await expect(card).toContainText("已停用");
  await openAccountMenu(card);
  await card.getByRole("menuitem", { name: "启用账号", exact: true }).click();
  await expect(card).not.toContainText("已停用");
  await expect(card).toContainText("凭证有效");
});

// Protects delete-account confirmation and the empty account state.
test("删除账号后回到站点下的空账号状态", async ({ page }) => {
  await addSub2Account(page, { label: "待删除账号" });
  const card = accountCard(page, "待删除账号");
  await openAccountMenu(card);
  page.once("dialog", (confirmation) => confirmation.accept());
  await card.getByRole("menuitem", { name: "删除账号", exact: true }).click();
  await expect(card).toBeHidden();
  await expect(page.getByRole("heading", { name: "还没有账号", exact: true })).toBeVisible();
});

// Protects SiteDialog's edit and delete actions and keeps gateway/site hierarchy.
test("编辑和删除站点更新站点导航", async ({ page }) => {
  await addSite(page, "sub2api", { name: "原始 Sub2API 站点" });
  await page.getByRole("dialog", { name: "添加账号", exact: true }).getByRole("button", { name: "关闭", exact: true }).click();
  const nav = page.getByRole("navigation", { name: "站点", exact: true });
  const siteButton = nav.locator("button.nav-item").filter({ hasText: "原始 Sub2API 站点" }).first();
  await siteButton.hover();
  await siteButton.getByTitle("编辑站点", { exact: true }).click();
  const edit = page.getByRole("dialog", { name: "编辑站点", exact: true });
  await edit.getByLabel("显示名称").fill("重命名 Sub2API 站点");
  await edit.getByRole("button", { name: "保存", exact: true }).click();
  await expect(edit).toBeHidden();
  const renamedSiteButton = nav.locator("button.nav-item").filter({ hasText: "重命名 Sub2API 站点" }).first();
  await expect(renamedSiteButton).toBeVisible();
  await renamedSiteButton.hover();
  await renamedSiteButton.getByTitle("编辑站点", { exact: true }).click();
  const remove = page.getByRole("dialog", { name: "编辑站点", exact: true });
  page.once("dialog", (confirmation) => confirmation.accept());
  await remove.getByRole("button", { name: "删除站点", exact: true }).click();
  await expect(remove).toBeHidden();
  await expect(page.getByRole("heading", { name: "欢迎使用网关签到" })).toBeVisible();
});

// Protects SettingsDialog and scheduler's timezone persistence.
test("设置中修改时区后显示新时区", async ({ page }) => {
  await addSub2Account(page, { label: "时区账号" });
  await page.getByRole("button", { name: "设置", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "设置", exact: true });
  await dialog.getByLabel("定时签到时区").selectOption("UTC");
  await dialog.getByRole("button", { name: "保存", exact: true }).click();
  await expect(dialog).toBeHidden();
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "设置", exact: true }).getByLabel("定时签到时区")).toHaveValue("UTC");
});

// Protects toolbar search plus pending/scheduled filters.
test("搜索和筛选只显示符合条件的账号", async ({ page }) => {
  await addSub2Account(page, { username: "alice", label: "搜索目标", schedule: true });
  await page.getByRole("button", { name: "添加账号", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "添加账号", exact: true });
  await dialog.getByLabel("邮箱").fill("bob@example.test");
  await dialog.locator("#acc-pass").fill("e2e-only-password");
  await dialog.getByLabel(/2FA 密钥/).fill("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
  await dialog.locator("label.switch").click();
  await dialog.getByLabel(/备注/).fill("其他账号");
  await dialog.getByRole("button", { name: "保存并验证", exact: true }).click();
  await expect(dialog).toBeHidden();
  await page.getByLabel("搜索账号").fill("搜索目标");
  await expect(page.getByRole("article")).toHaveCount(1);
  await expect(page.getByRole("article")).toContainText("搜索目标");
  await page.getByLabel("搜索账号").fill("");
  await page.getByRole("button", { name: "定时", exact: true }).click();
  await expect(page.getByRole("article")).toHaveCount(1);
  await expect(page.getByRole("article")).toContainText("搜索目标");
  await page.getByRole("button", { name: "未签到", exact: true }).click();
  await expect(page.getByRole("article")).toHaveCount(2);
});

// Protects batch query/skip/check-in sequencing and the completion toast.
test("全部签到显示每个账号进度和完成提示", async ({ page, request }) => {
  await addSub2Account(page, { username: "alice", label: "批量成功" });
  await page.getByRole("button", { name: "添加账号", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "添加账号", exact: true });
  await dialog.getByLabel("邮箱").fill("bob@example.test");
  await dialog.locator("#acc-pass").fill("e2e-only-password");
  await dialog.getByLabel(/2FA 密钥/).fill("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
  await dialog.getByLabel(/备注/).fill("批量已签到");
  await dialog.getByRole("button", { name: "保存并验证", exact: true }).click();
  await expect(dialog).toBeHidden();
  await control(request, "sub2api", { username: "bob", checkedIn: true });
  await page.getByRole("button", { name: "全部签到", exact: true }).click();
  await expect(page.getByText(/正在签到 \d+ \/ 2/)).toBeVisible();
  await expect(page.getByText(/全部签到完成：成功 1，已签 1/)).toBeVisible({ timeout: 20000 });
  await expect(page.getByRole("article").filter({ hasText: "批量成功" })).toContainText("今日已签");
  await expect(page.getByRole("article").filter({ hasText: "批量已签到" })).toContainText("今日已签");
});

// Protects mobile layout and the absence of horizontal overflow.
test("390px 手机宽度无横向滚动", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await expect(page.getByRole("heading", { name: "欢迎使用网关签到" })).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
  expect(overflow).toBe(false);
});

// Protects the CSS prefers-color-scheme dark path without requiring UI changes.
test("prefers-color-scheme dark 正常渲染", async ({ browser }) => {
  const context = await browser.newContext({ colorScheme: "dark", viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  await page.goto(APP_URL);
  await expect(page.getByRole("heading", { name: "网关签到", exact: true })).toBeVisible();
  await expect(page.locator("body")).toBeVisible();
  const background = await page.locator("body").evaluate((element) => getComputedStyle(element).backgroundColor);
  expect(background).not.toBe("rgb(244, 245, 248)");
  await context.close();
});
