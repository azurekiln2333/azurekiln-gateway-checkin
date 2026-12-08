import { expect, test as base } from "@playwright/test";
import { UPSTREAMS } from "./test-data.js";

export { expect };

// Only the mock is controlled through HTTP. App state is created/removed using its UI.
export const test = base.extend({
  isolateApp: [async ({ page, request }, use) => {
    const viewport = page.viewportSize();
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "网关签到", exact: true })).toBeVisible();
    await expect(page.getByText("加载中…", { exact: true })).toBeHidden();
    const nav = page.getByRole("navigation", { name: "站点", exact: true });
    while (await nav.getByTitle("编辑站点", { exact: true }).count()) {
      const edit = nav.getByTitle("编辑站点", { exact: true }).first();
      await edit.locator("..").hover();
      await edit.click();
      const dialog = page.getByRole("dialog", { name: "编辑站点", exact: true });
      page.once("dialog", (confirmation) => confirmation.accept());
      await dialog.getByRole("button", { name: "删除站点", exact: true }).click();
      await expect(dialog).toBeHidden();
    }
    await page.getByRole("button", { name: "设置", exact: true }).click();
    const settings = page.getByRole("dialog", { name: "设置", exact: true });
    await settings.getByLabel("定时签到时区").selectOption("Asia/Shanghai");
    await settings.getByRole("button", { name: "保存", exact: true }).click();
    await expect(settings).toBeHidden();
    for (const { url } of Object.values(UPSTREAMS)) {
      const reset = await request.post(`${url}/__control/reset`);
      expect(reset.ok()).toBeTruthy();
    }
    await page.reload(); // Also clears toasts and the view's site/filter selection.
    await expect(page.getByRole("heading", { name: "欢迎使用网关签到" })).toBeVisible();
    if (viewport) await page.setViewportSize(viewport);
    await use();
  }, { auto: true }],
});

export async function control(request, gateway, patch) {
  const response = await request.post(`${UPSTREAMS[gateway].url}/__control`, { data: patch });
  expect(response.ok()).toBeTruthy();
  return response.json();
}

export async function mockState(request, gateway) {
  const response = await request.get(`${UPSTREAMS[gateway].url}/__control`);
  expect(response.ok()).toBeTruthy();
  return response.json();
}
