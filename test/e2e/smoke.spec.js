import { test, expect } from "./fixtures.js";

test("首次进入显示空状态和两个网关的添加入口", async ({ page }) => {
  await expect(page.getByRole("heading", { name: "欢迎使用网关签到" })).toBeVisible();
  await expect(page.getByRole("button", { name: "添加 Sub2API 站点", exact: true }).last()).toBeVisible();
  await expect(page.getByRole("button", { name: "添加 New API 站点", exact: true }).last()).toBeVisible();
  await expect(page.getByRole("button", { name: "全部签到", exact: true })).toBeDisabled();
  await expect(page.getByRole("article")).toHaveCount(0);
  await expect(page.getByText("0 个站点 · 0 个账号", { exact: true })).toBeVisible();
});
