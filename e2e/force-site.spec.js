import { test, expect } from "./fixtures.js";
import { UPSTREAMS } from "./test-data.js";

test("New API 状态接口隐藏时可明确强制添加且不伪造站点能力", async ({ page }) => {
  // The existing real HTTP mock returns 404 beneath this unknown prefix.
  const baseUrl = `${UPSTREAMS.newapi.url}/hidden-status`;
  await page.getByRole("button", { name: "添加站点", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "添加站点", exact: true });
  const force = dialog.getByRole("button", { name: "强制添加", exact: true });
  await expect(force).toBeHidden();
  await dialog.getByRole("button", { name: /Sub2API/ }).click();
  await expect(force).toBeHidden();
  await dialog.getByRole("button", { name: /New API/ }).click();
  await dialog.getByLabel("站点地址").fill(`${baseUrl}/api`);
  await dialog.getByLabel("显示名称").fill("隐藏状态站点");
  await expect(dialog.getByText(/站点能力未验证/)).toBeVisible();

  const detection = page.waitForResponse((response) => response.url().endsWith("/api/sites/probe"));
  await dialog.getByRole("button", { name: "检测", exact: true }).click();
  expect((await detection).ok()).toBe(false);
  await expect(dialog.locator(".alert.danger")).toBeVisible();
  await expect(dialog.locator(".detect")).toHaveCount(0);

  const ordinarySave = page.waitForResponse((response) => response.url().endsWith("/api/sites") && response.request().method() === "POST");
  await dialog.getByRole("button", { name: "添加站点", exact: true }).click();
  const rejected = await ordinarySave;
  expect(rejected.ok()).toBe(false);
  expect(rejected.request().postDataJSON().force).toBeUndefined();
  await expect(dialog).toBeVisible();
  await expect(force).toBeEnabled();

  const forcedSave = page.waitForResponse((response) => response.url().endsWith("/api/sites") && response.request().method() === "POST");
  await force.click();
  const accepted = await forcedSave;
  expect(accepted.ok()).toBe(true);
  expect(accepted.request().postDataJSON()).toMatchObject({ gateway: "newapi", force: true });
  const { site } = await accepted.json();
  expect(site).toMatchObject({ name: "隐藏状态站点", gateway: "newapi", baseUrl });
  expect(site.info.checkin).toBeUndefined();
  expect(site.info.checkinEnabled).toBeUndefined();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("dialog", { name: "添加账号", exact: true })).toBeVisible();
});
