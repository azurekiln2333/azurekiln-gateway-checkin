import { test, expect } from "./fixtures.js";
import { addSub2Account, addNewApiAccount, accountCard } from "./helpers.js";

// Protects the account view toggle requested for Track 5:
// - the default account view stays the existing card grid
// - the toolbar segmented control switches to a compact list layout and persists it
// - every card action (check-in, detail, menu) still works in list mode
// - switching back to cards restores the original grid
// - both 390px and 1440px keep the console flat and free of horizontal overflow

const viewGroup = (page) => page.getByRole("group", { name: "账号视图", exact: true });
const accountGrid = (page) => page.getByRole("main").locator(".account-content > .grid");
const accountList = (page) => page.getByRole("main").locator(".account-content > .account-list");
const card = (page, label) => accountCard(page, label);
const VIEW_KEY = "gc_account_view";

async function assertNoHorizontalOverflow(page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  expect(await page.evaluate(() => {
    const main = document.querySelector("main");
    return !main || main.scrollWidth <= main.clientWidth;
  })).toBe(true);
}

async function assertFlatSurface(page) {
  const targets = page.locator(
    "main, .toolbar-controls, .view-toggle, .account-content, .grid, .account-list, .account, .account-head, .facts, .meta, .account-foot, .menu",
  );
  expect(await targets.evaluateAll((elements) => elements.flatMap((element) => {
    const style = getComputedStyle(element);
    const findings = [];
    if (style.backgroundImage !== "none") findings.push(`${element.className}:background-image`);
    if (style.boxShadow !== "none") findings.push(`${element.className}:box-shadow`);
    return findings;
  }))).toEqual([]);
}

test("默认卡片模式、列表切换、刷新记忆、列表操作与切回卡片", async ({ page }) => {
  // Each test gets a fresh browser context, so no stored preference exists yet.
  expect(await page.evaluate((key) => window.localStorage.getItem(key), VIEW_KEY)).toBeNull();
  await addSub2Account(page, { label: "视图测试账号" });
  const item = card(page, "视图测试账号");

  // Default: cards, persisted key absent, card button pressed.
  await expect(accountGrid(page)).toBeVisible();
  await expect(item).toHaveClass(/panel account/);
  await expect(item).not.toHaveClass(/is-list/);
  const group = viewGroup(page);
  await expect(group.getByRole("button", { name: "卡片", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(group.getByRole("button", { name: "列表", exact: true })).toHaveAttribute("aria-pressed", "false");
  expect(await page.evaluate((key) => window.localStorage.getItem(key), VIEW_KEY)).toBeNull();

  // Switch to list: same <article> content, compact list container, persisted value.
  await group.getByRole("button", { name: "列表", exact: true }).click();
  await expect(accountList(page)).toBeVisible();
  await expect(accountGrid(page)).toHaveCount(0);
  await expect(item).toHaveClass(/is-list/);
  await expect(group.getByRole("button", { name: "列表", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(group.getByRole("button", { name: "卡片", exact: true })).toHaveAttribute("aria-pressed", "false");
  expect(await page.evaluate((key) => window.localStorage.getItem(key), VIEW_KEY)).toBe("list");
  // The list row keeps the account data and every action control.
  for (const text of ["视图测试账号", "余额", "凭证有效", "每天 08:05", "立即签到", "刷新状态"]) {
    await expect(item).toContainText(text);
  }
  await expect(item.getByRole("button", { name: "更多操作", exact: true })).toBeVisible();

  // Reload keeps list mode from localStorage.
  await page.reload();
  await expect(accountList(page)).toBeVisible();
  await expect(accountGrid(page)).toHaveCount(0);
  const reloaded = card(page, "视图测试账号");
  await expect(reloaded).toHaveClass(/is-list/);
  await expect(viewGroup(page).getByRole("button", { name: "列表", exact: true })).toHaveAttribute("aria-pressed", "true");

  // List mode actions still work: check-in, then the detail drawer opens from the row body.
  await reloaded.getByRole("button", { name: "立即签到", exact: true }).click();
  await expect(reloaded).toContainText("签到成功");
  await expect(reloaded).toContainText("今日已签");
  await reloaded.locator("h3").click();
  const drawer = page.getByRole("dialog", { name: "视图测试账号", exact: true });
  await expect(drawer).toBeVisible();
  await expect(drawer.locator(".calendar")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(drawer).toHaveCount(0);

  // The menu actions are available in list mode too (toggle disabled and back).
  await reloaded.getByRole("button", { name: "更多操作", exact: true }).click();
  const menu = reloaded.getByRole("menu");
  await expect(menu).toBeVisible();
  await menu.getByRole("menuitem", { name: "停用账号", exact: true }).click();
  await expect(reloaded).toContainText("已停用");
  await reloaded.getByRole("button", { name: "更多操作", exact: true }).click();
  await reloaded.getByRole("menu").getByRole("menuitem", { name: "启用账号", exact: true }).click();
  await expect(reloaded).not.toContainText("已停用");

  // Switch back to cards: original grid and class return, preference is stored.
  await viewGroup(page).getByRole("button", { name: "卡片", exact: true }).click();
  await expect(accountGrid(page)).toBeVisible();
  await expect(accountList(page)).toHaveCount(0);
  await expect(item).not.toHaveClass(/is-list/);
  expect(await page.evaluate((key) => window.localStorage.getItem(key), VIEW_KEY)).toBe("card");
});

test("非法本地视图值回退到卡片模式", async ({ page }) => {
  await addSub2Account(page, { label: "回退测试账号" });
  await page.evaluate((key) => window.localStorage.setItem(key, "grid"), VIEW_KEY);
  await page.reload();
  await expect(accountGrid(page)).toBeVisible();
  await expect(accountList(page)).toHaveCount(0);
  await expect(viewGroup(page).getByRole("button", { name: "卡片", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(card(page, "回退测试账号")).not.toHaveClass(/is-list/);
});

for (const width of [390, 1440]) {
  test(`${width}px 卡片与列表模式均无横向溢出且保持纯色扁平风格`, async ({ page }) => {
    // Create both accounts at the default desktop viewport: at 390px the sidebar
    // drawer is closed, and a second Sub2API site would answer 409 as a duplicate.
    await addSub2Account(page, { label: "宽度测试账号" });
    await addNewApiAccount(page, { label: "第二个账号" });
    await page.getByRole("navigation", { name: "站点", exact: true })
      .getByRole("button", { name: "全部账号", exact: true }).click();
    await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
    await expect(page.getByRole("main").getByRole("heading", { name: "全部账号", exact: true })).toBeVisible();
    await expect(card(page, "宽度测试账号")).toBeVisible();
    await expect(card(page, "第二个账号")).toBeVisible();

    await assertNoHorizontalOverflow(page);
    await assertFlatSurface(page);

    await viewGroup(page).getByRole("button", { name: "列表", exact: true }).click();
    await expect(accountList(page)).toBeVisible();
    await expect(card(page, "宽度测试账号")).toHaveClass(/is-list/);
    await assertNoHorizontalOverflow(page);
    await assertFlatSurface(page);

    // Long list rows still fit: every control stays inside the row and the main column.
    const overflowing = await page.locator("main .account.is-list, main .account.is-list *").evaluateAll((elements) =>
      elements
        .filter((element) => {
          const style = getComputedStyle(element);
          const box = element.getBoundingClientRect();
          const row = element.closest(".account").getBoundingClientRect();
          if (box.width === 0 || box.height === 0) return false;
          if (style.position === "absolute" || style.position === "fixed") return false;
          return box.left < row.left - 1 || box.right > row.right + 1;
        })
        .map((element) => `${element.tagName}${element.className ? `.${element.className}` : ""}`));
    expect(overflowing).toEqual([]);

    await viewGroup(page).getByRole("button", { name: "卡片", exact: true }).click();
    await expect(accountGrid(page)).toBeVisible();
    await assertNoHorizontalOverflow(page);
    await assertFlatSurface(page);
  });
}
