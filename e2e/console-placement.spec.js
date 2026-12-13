import { expect, test } from "./fixtures.js";
import { addSite, addSub2Account, closeAccountDialog } from "./helpers.js";

// Protects the console action placement requested on 2026-12-13:
// - the top bar keeps only import/export and settings
// - the sidebar owns the site actions: one generic "添加站点" plus one per
//   gateway group ("添加 Sub2API 站点" / "添加 New API 站点")
// - "添加账号" sits beside the search field instead of the top actions
// - the footer version is left aligned inside the main panel
// - both empty states keep their entry points and gateway presets
// - the collapsed rail and the mobile drawer keep the same entries and focus
// - no gradient or shadow is introduced

const main = (page) => page.getByRole("main");
const nav = (page) => page.getByRole("navigation", { name: "站点", exact: true });
const topbar = (page) => page.locator("header.topbar");
// Class locators stay valid while accessible names flip (open/close, collapse).
const navToggle = (page) => page.locator("header.topbar .nav-toggle");
// The generic sidebar action is the only .nav-add; the two gateway group heads
// carry aria-labels, so scoping by role keeps every expectation unambiguous.
const sidebarAdd = (page) => nav(page).locator(".nav-add");
const gatewayAdd = (page, label) => nav(page).getByRole("button", { name: `添加 ${label} 站点`, exact: true });
const toolbarAddAccount = (page) => main(page).locator(".toolbar-add").getByRole("button", { name: "添加账号", exact: true });
const emptyBlock = (page) => main(page).locator(".empty");
const siteDialog = (page) => page.getByRole("dialog", { name: "添加站点", exact: true });
const accountDialog = (page) => page.getByRole("dialog", { name: "添加账号", exact: true });

test("顶部不再有添加入口，侧栏与搜索旁的入口各自唯一", async ({ page }) => {
  await addSite(page, "sub2api", { detect: false, name: "布局站点" });
  // A fresh site auto-opens the account dialog; close it to see the empty state.
  await closeAccountDialog(page);

  await expect(topbar(page).getByRole("button", { name: "添加站点", exact: true })).toHaveCount(0);
  await expect(topbar(page).getByRole("button", { name: "添加账号", exact: true })).toHaveCount(0);

  await expect(sidebarAdd(page)).toHaveCount(1);
  await expect(gatewayAdd(page, "Sub2API")).toHaveCount(1);
  await expect(gatewayAdd(page, "New API")).toHaveCount(1);
  // No fourth "添加 … 站点" variant inside the sidebar.
  await expect(nav(page).getByRole("button", { name: /^添加 .+ 站点$/ })).toHaveCount(2);

  const addAccount = toolbarAddAccount(page);
  await expect(addAccount).toHaveCount(1);
  const search = main(page).getByRole("searchbox", { name: "搜索账号", exact: true });
  const accountBox = await addAccount.boundingBox();
  const searchBox = await search.boundingBox();
  expect(accountBox.y).toBeLessThan(searchBox.y + searchBox.height);
  expect(accountBox.y + accountBox.height).toBeGreaterThan(searchBox.y);
  expect(accountBox.x).toBeGreaterThanOrEqual(searchBox.x + searchBox.width);
  await expect(addAccount).toBeInViewport({ ratio: 1 });

  const footer = main(page).locator("footer.page-footer");
  await expect(footer).toContainText(/v\d+\.\d+\.\d+/);
  await expect(footer).toHaveCSS("text-align", "left");
  const panel = await main(page).boundingBox();
  const foot = await footer.boundingBox();
  expect(foot.x - panel.x).toBeLessThan(40);
  expect(foot.width).toBeLessThanOrEqual(panel.width);
  expect(foot.y + foot.height).toBeGreaterThan(panel.y + panel.height - 64);
});

test("两个空状态的入口都带对的预设并打开对应对话框", async ({ page }) => {
  // Empty state 1: no sites yet. The hero buttons carry a gateway badge inside
  // the label, so match by substring instead of an exact accessible name.
  await expect(page.getByRole("heading", { name: "欢迎使用网关签到" })).toBeVisible();
  const sitesEmpty = emptyBlock(page);
  for (const label of ["Sub2API", "New API"]) {
    const hero = sitesEmpty.getByRole("button", { name: new RegExp(`添加 ${label} 站点`) });
    await expect(hero).toHaveCount(1);
    await hero.click();
    await expect(siteDialog(page)).toBeVisible();
    await expect(siteDialog(page).locator(".segmented button.active")).toContainText(label);
    await siteDialog(page).getByRole("button", { name: "取消", exact: true }).click();
    await expect(siteDialog(page)).toBeHidden();
    await expect(sitesEmpty).toContainText("欢迎使用网关签到");

    // The gateway-specific sidebar entry presets the same value.
    await gatewayAdd(page, label).click();
    await expect(siteDialog(page)).toBeVisible();
    await expect(siteDialog(page).locator(".segmented button.active")).toContainText(label);
    await siteDialog(page).getByRole("button", { name: "取消", exact: true }).click();
    await expect(siteDialog(page)).toBeHidden();
  }
  // The generic sidebar action keeps the auto-detect preset.
  await sidebarAdd(page).click();
  await expect(siteDialog(page)).toBeVisible();
  await expect(siteDialog(page).locator(".segmented button.active")).toContainText("自动识别");
  await siteDialog(page).getByRole("button", { name: "取消", exact: true }).click();
  await expect(siteDialog(page)).toBeHidden();

  // Empty state 2: a site exists but has no account, so the block offers its
  // own "添加账号"; the toolbar keeps exactly one more.
  await addSite(page, "newapi", { detect: false, name: "空状态站点" });
  await closeAccountDialog(page);
  await expect(main(page).getByRole("heading", { name: "还没有账号", exact: true })).toBeVisible();
  const accountEmptyAdd = emptyBlock(page).getByRole("button", { name: "添加账号", exact: true });
  await expect(accountEmptyAdd).toHaveCount(1);
  await expect(toolbarAddAccount(page)).toHaveCount(1);
  await accountEmptyAdd.click();
  await expect(accountDialog(page)).toBeVisible();
  await closeAccountDialog(page);
  await expect(accountDialog(page)).toBeHidden();
  await toolbarAddAccount(page).click();
  await expect(accountDialog(page)).toBeVisible();
  await closeAccountDialog(page);
  await expect(accountDialog(page)).toBeHidden();
});

test("收起侧栏仍可添加站点，移动抽屉入口和焦点链可用", async ({ page }) => {
  await addSub2Account(page, { label: "布局账号" });

  const toggle = navToggle(page);
  await expect(toggle).toHaveAttribute("aria-label", "收起侧栏");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-label", "展开侧栏");

  const collapsedAdd = sidebarAdd(page);
  await expect(collapsedAdd).toHaveCount(1);
  await expect(collapsedAdd).toBeVisible();
  await collapsedAdd.click();
  await expect(siteDialog(page)).toBeVisible();
  await expect(siteDialog(page).locator(".segmented button.active")).toContainText("自动识别");
  // BaseModal focuses the first control of the dialog.
  await expect(siteDialog(page).getByRole("button", { name: "关闭", exact: true })).toBeFocused();
  await siteDialog(page).getByRole("button", { name: "取消", exact: true }).click();
  await expect(siteDialog(page)).toBeHidden();
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-label", "收起侧栏");

  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await expect(main(page).getByRole("heading", { name: "全部账号", exact: true })).toBeVisible();
  await expect(toolbarAddAccount(page)).toHaveCount(1);
  await expect(main(page).getByRole("searchbox", { name: "搜索账号", exact: true })).toBeVisible();

  const drawer = page.getByRole("dialog", { name: "导航菜单", exact: true });
  const drawerNav = drawer.getByRole("navigation", { name: "站点", exact: true });

  // Opening focuses the active nav item; Escape closes and restores the toggle.
  await expect(toggle).toHaveAttribute("aria-label", "打开导航菜单");
  await toggle.click();
  await expect(drawer).toBeVisible();
  await expect(drawerNav.locator(".nav-item.active")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(drawer).toBeHidden();
  await expect(toggle).toHaveAttribute("aria-label", "打开导航菜单");
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(toggle).toBeFocused();

  // The drawer exposes the same site entries and hands focus to the dialog.
  await toggle.click();
  await expect(drawer).toBeVisible();
  await expect(drawerNav.locator(".nav-add")).toHaveCount(1);
  await gatewayAdd(page, "Sub2API").click();
  await expect(siteDialog(page)).toBeVisible();
  await expect(siteDialog(page).locator(".segmented button.active")).toContainText("Sub2API");
  await expect(siteDialog(page).getByRole("button", { name: "关闭", exact: true })).toBeFocused();
  await expect(drawer).toBeHidden();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await siteDialog(page).getByRole("button", { name: "取消", exact: true }).click();
  await expect(siteDialog(page)).toBeHidden();
  // Closing the dialog returns focus to the opener resolved by openSite.
  await expect(toggle).toBeFocused();
});

test("控制台保持纯色填充且无阴影", async ({ page }) => {
  await addSub2Account(page, { label: "纯色账号" });
  const targets = page.locator("header.topbar, .top-actions, .toolbar-controls, .toolbar-add, .search, .sidebar, .nav, .nav-item");
  expect(await targets.evaluateAll((elements) => elements.flatMap((element) => {
    const style = getComputedStyle(element);
    const findings = [];
    if (style.backgroundImage !== "none") findings.push(`${element.className}:background-image`);
    if (style.boxShadow !== "none") findings.push(`${element.className}:box-shadow`);
    return findings;
  }))).toEqual([]);
  const footer = main(page).locator("footer.page-footer");
  await expect(footer).toHaveCSS("box-shadow", "none");
  await expect(footer).toHaveCSS("background-image", "none");
});
