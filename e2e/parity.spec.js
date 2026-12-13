import { test, expect } from "./fixtures.js";
import { PASSWORD, TOTP_SECRET } from "./test-data.js";
import { totp } from "../server/totp.js";
import { accountCard, addSite, addSub2Account } from "./helpers.js";

// The previous page kept accounts in this browser. Upgrading must offer to move
// them to the server instead of silently losing them.
test("旧浏览器里的账号可以一键导入服务端", async ({ page }) => {
  const legacy = [{
    provider: "chatflows",
    site: "https://ai.chatflowsai.com",
    id: "42",
    name: "旧版迁移账号",
    email: "alice@example.test",
    token: "legacy-access-token",
    refresh_token: "legacy-refresh-token",
  }];
  await page.evaluate((accounts) => {
    window.localStorage.setItem("gateway-checkin.accounts.v2", JSON.stringify(accounts));
  }, legacy);
  await page.reload();
  await expect(page.getByRole("heading", { name: "网关签到", exact: true })).toBeVisible();

  await page.getByRole("button", { name: "导入 / 导出", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "导入与导出", exact: true });
  await expect(dialog).toContainText("这个浏览器里的旧账号");
  await expect(dialog).toContainText("gateway-checkin.accounts.v2");
  await dialog.getByRole("button", { name: /导入这 1 个旧账号/ }).click();
  await expect(dialog).toContainText("旧账号已导入：新增 1");
  await dialog.getByLabel("关闭", { exact: true }).click();

  const card = accountCard(page, "旧版迁移账号");
  await expect(card).toBeVisible();
  // The browser copy is gone only after a successful import.
  const leftover = await page.evaluate(() => window.localStorage.getItem("gateway-checkin.accounts.v2"));
  expect(leftover).toBeNull();
});

test("旧版v1省略provider和site的账号按固定站点迁移", async ({ page }) => {
  await page.evaluate(() => window.localStorage.setItem("chatflows-checkin.accounts.v1", JSON.stringify({
    version: 1,
    accounts: [{ id: "42", name: "真实v1迁移", email: "alice@example.test", token: "legacy-v1-access" }],
  })));
  await page.getByRole("button", { name: "导入 / 导出", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "导入与导出", exact: true });
  await dialog.getByRole("button", { name: /导入这 1 个旧账号/ }).click();
  await expect(dialog).toContainText("旧账号已导入：新增 1");
  await dialog.getByLabel("关闭", { exact: true }).click();
  await expect(accountCard(page, "真实v1迁移")).toBeVisible();
    const legacyValue = await page.evaluate(() => window.localStorage.getItem("chatflows-checkin.accounts.v1"));
    expect(legacyValue).toBe(JSON.stringify({
      version: 1, accounts: [{ id: "42", name: "真实v1迁移", email: "alice@example.test", token: "legacy-v1-access" }],
    }));
});

test("preserves the original v1 browser document as a byte-identical rollback backup", async ({ page }) => {
  const original = JSON.stringify({
    version: 1,
    accounts: [{ id: "42", name: "备份账号", email: "alice@example.test", token: "legacy-v1-access" }],
  });
  await page.evaluate((value) => window.localStorage.setItem("chatflows-checkin.accounts.v1", value), original);
  await page.getByRole("button", { name: "导入 / 导出", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "导入与导出", exact: true });
  await dialog.getByRole("button", { name: /导入这 1 个旧账号/ }).click();
  await expect(dialog).toContainText("v1 原值保留为备份");
  await dialog.getByLabel("关闭", { exact: true }).click();
  expect(await page.evaluate(() => window.localStorage.getItem("chatflows-checkin.accounts.v1"))).toBe(original);
  await expect(accountCard(page, "备份账号")).toBeVisible();
});

// A failed legacy import must keep the browser copy for a retry.
test("旧浏览器账号导入失败时保留本地副本", async ({ page }) => {
  const legacy = { version: 1, accounts: [{ id: "77", name: "缺令牌的旧账号", email: "nobody@example.test" }] };
  await page.evaluate((document) => {
    window.localStorage.setItem("chatflows-checkin.accounts.v1", JSON.stringify(document));
  }, legacy);
  await page.reload();
  await page.getByRole("button", { name: "导入 / 导出", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "导入与导出", exact: true });
  await expect(dialog).toContainText("chatflows-checkin.accounts.v1");
  await dialog.getByRole("button", { name: /导入这 1 个旧账号/ }).click();
  await expect(dialog).toContainText("导入失败，旧浏览器数据未改动");
  const leftover = await page.evaluate(() => window.localStorage.getItem("chatflows-checkin.accounts.v1"));
  expect(leftover).not.toBeNull();
});

// Credentials can be checked and checked in before anything is written to disk.
test("仅查询不保存时账号不会出现在列表里", async ({ page }) => {
  await addSite(page, "newapi");
  const dialog = page.getByRole("dialog", { name: "添加账号", exact: true });
  await dialog.getByLabel("用户名").fill("bob");
  await dialog.locator("#acc-pass").fill(PASSWORD);
  await dialog.getByLabel(/备注/).fill("临时查询账号");
  await dialog.getByRole("button", { name: "仅查询，不保存", exact: true }).click();
  await expect(dialog).toContainText("临时查询成功（未保存任何内容）");
  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(accountCard(page, "临时查询账号")).toHaveCount(0);
});

// The legacy page also allowed a single check-in without storing the account.
test("临时签到一次后账号仍不会出现在列表里", async ({ page }) => {
  await addSite(page, "newapi");
  const dialog = page.getByRole("dialog", { name: "添加账号", exact: true });
  await dialog.getByLabel("用户名").fill("alice");
  await dialog.locator("#acc-pass").fill(PASSWORD);
  await dialog.getByLabel(/备注/).fill("临时签到账号");
  await dialog.getByRole("button", { name: "签到一次，不保存", exact: true }).click();
  await expect(dialog).toContainText("临时签到成功（未保存任何内容）");
  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(accountCard(page, "临时签到账号")).toHaveCount(0);
});

test("未保存账号在同一弹窗内完成2FA后继续临时签到", async ({ page }) => {
  await addSite(page, "sub2api");
  const dialog = page.getByRole("dialog", { name: "添加账号", exact: true });
  await dialog.getByLabel("邮箱").fill("alice@example.test");
  await dialog.locator("#acc-pass").fill(PASSWORD);
  await dialog.getByLabel(/备注/).fill("不保存的2FA账号");
  await dialog.getByRole("button", { name: "签到一次，不保存", exact: true }).click();
  await expect(dialog).toContainText("临时签到未完成（未保存任何内容）");
  await expect(dialog).not.toContainText("账号已保存");
  await dialog.getByLabel("验证码或恢复码", { exact: true }).fill(totp(TOTP_SECRET));
  await dialog.getByRole("button", { name: "验证并继续", exact: true }).click();
  await expect(dialog).toContainText("临时签到成功（未保存任何内容）");
  await expect(dialog.getByLabel("验证码或恢复码", { exact: true })).toBeHidden();
  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  await expect(accountCard(page, "不保存的2FA账号")).toHaveCount(0);
});

// The sidebar edit affordance must stay reachable on a narrow viewport.
test("窄屏下仍能打开站点编辑入口", async ({ page }) => {
  await addSub2Account(page, { label: "窄屏账号" });
  await page.setViewportSize({ width: 390, height: 780 });
  const openNav = page.getByRole("button", { name: "打开导航菜单", exact: true });
  await openNav.click();
  await page.keyboard.press("Escape");
  await expect(openNav).toHaveAttribute("aria-expanded", "false");
  await openNav.click();
  const nav = page.getByRole("navigation", { name: "站点", exact: true });
  const edit = nav.getByTitle("编辑站点", { exact: true }).first();
  await expect(edit).toBeVisible();
  await edit.click();
  const dialog = page.getByRole("dialog", { name: "编辑站点", exact: true });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("button", { name: "删除站点", exact: true })).toBeVisible();
});
