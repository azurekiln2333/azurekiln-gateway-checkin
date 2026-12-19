import { test, expect } from "@playwright/test";

const longMessage = `登录失败，${"详细原因".repeat(80)}\n${"long-unbroken-text".repeat(20)}。请重新登录。`;

async function showConsole(page, populated = true) {
  const at = "2026-12-08T01:40:00.000Z";
  const account = { id: "one", siteId: "site", label: "测试账号", username: "one", enabled: true,
    session: { state: "valid" }, schedule: { enabled: false } };
  await page.route("**/api/state", (route) => route.fulfill({ json: {
    meta: { version: "8.7.6-preview", authRequired: false, authed: true },
    settings: { timezone: "Asia/Shanghai" },
    sites: populated ? [{ id: "site", gateway: "newapi", name: "测试站点", baseUrl: "https://example.invalid" }] : [],
    accounts: populated ? [account] : [],
    activity: populated ? [
      { id: "long", accountId: "one", siteId: "site", kind: "login", ok: false, message: longMessage, at },
      { id: "short", accountId: "one", siteId: "site", kind: "refresh", ok: true, message: "续期成功", at },
    ] : [],
    batch: null,
  } }));
  await page.goto("/");
}

test("内嵌主体的版本随服务端更新，侧栏可收起并恢复", async ({ page }) => {
  await showConsole(page, false);
  const icon = await page.locator('link[rel="icon"]').getAttribute("href");
  const response = await page.request.get(icon);
  expect(response.headers()["content-type"]).toMatch(/image\/svg\+xml/);
  expect(icon).toBe("/favicon.svg");
  expect(await response.text()).not.toMatch(/gradient|filter|url\(/i);
  const main = page.getByRole("main");
  const footer = main.locator("footer.page-footer");
  await expect(footer).toContainText("v8.7.6-preview");
  await expect(main).toHaveCSS("background-color", "rgb(255, 255, 255)");
  await expect(main).toHaveCSS("border-radius", "16px");
  const nav = page.getByRole("navigation", { name: "站点" });
  await expect(page.locator(".layout")).toHaveCSS("transition-duration", /^0\.[0-9]+s/);
  const width = (await nav.boundingBox()).width;
  await page.getByRole("button", { name: "收起侧栏", exact: true }).click();
  await expect.poll(async () => (await nav.boundingBox()).width).toBeLessThan(width);
  await expect.poll(async () => (await nav.boundingBox()).width).toBeLessThanOrEqual(68);
  await page.getByRole("button", { name: "展开侧栏", exact: true }).click();
  await expect.poll(async () => (await nav.boundingBox()).width).toBe(width);
  const box = await main.boundingBox();
  const foot = await footer.boundingBox();
  expect(foot.y + foot.height).toBeGreaterThan(box.y + box.height - 64);
  expect(foot.y + foot.height).toBeLessThanOrEqual(box.y + box.height);
});

for (const width of [390, 1440]) {
  test(`${width}px 动态卡片等高、单行省略并可查看全文`, async ({ page }) => {
    await page.setViewportSize({ width, height: 880 });
    await showConsole(page);
    const region = page.getByRole("region", { name: "最新动态", exact: true });
    const rows = region.getByRole("listitem");
    await expect(rows).toHaveCount(2);
    const heights = await rows.evaluateAll((items) => items.map((item) => item.getBoundingClientRect().height));
    expect(heights[0]).toBeGreaterThan(32);
    expect(heights[0]).toBe(heights[1]);
    const row = rows.filter({ hasText: "详细原因" });
    const line = row.locator(".line");
    await expect(line).toHaveCSS("text-overflow", "ellipsis");
    await expect(line).toHaveCSS("white-space", "nowrap");
    expect(await line.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true);
    for (const selector of [".brand img", ".avatar", ".gw-badge", ".icon", ".account", "main"]) {
      const target = page.locator(selector).first();
      await expect(target).toHaveCSS("background-image", "none");
      await expect(target).toHaveCSS("box-shadow", "none");
    }
    await row.getByRole("button").click();
    const detail = page.getByRole("dialog", { name: "动态详情", exact: true });
    await expect(detail).toContainText(longMessage);
    await expect(detail).toContainText("测试账号");
    await expect(detail).toContainText("测试站点");
    await expect(detail).toContainText("2026-12-08 09:40");
    expect(await detail.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    await page.keyboard.press("Escape");
    await expect(detail).toHaveCount(0);
    await expect(row.getByRole("button")).toBeFocused();
    await rows.filter({ hasText: "续期成功" }).getByRole("button").press("Enter");
    await expect(detail).toContainText("续期成功");
    await expect(detail).not.toContainText("详细原因");
    await detail.getByLabel("关闭", { exact: true }).click();
    expect(await page.evaluate(() => [document.documentElement, document.querySelector("main")]
      .every((element) => element.scrollWidth <= element.clientWidth))).toBe(true);
  });
}
