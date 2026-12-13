import { test, expect, control } from "./fixtures.js";
import { addSite } from "./helpers.js";
import { PASSWORD } from "./test-data.js";

// Protects the account dialog rework requested on 2026-12-13 for both gateways:
// - a new account offers only Cancel and Save (no query / one-off check-in)
// - the automatic-renewal and browser-devtools instructions are gone
// - failures render above the credential fields and scroll into view
// - switching tabs keeps every typed value and both credential sets are submitted
// - a token-only entry saved from the password tab is still stored as a token account
// - every dialog scroll surface uses the same thin blue-gray scrollbar

const accountDialog = (page) => page.getByRole("dialog", { name: /添加账号|编辑账号/ });
const settingsDialog = (page) => page.getByRole("dialog", { name: "设置", exact: true });

async function openAccountForm(page, gateway = "sub2api") {
  await addSite(page, gateway, { detect: false });
  const dialog = accountDialog(page);
  await expect(dialog).toBeVisible();
  return dialog;
}

async function assertOnlyCancelAndSave(dialog) {
  const footer = dialog.locator(".modal-foot");
  await expect(footer.getByRole("button")).toHaveCount(2);
  await expect(footer.getByRole("button", { name: "取消", exact: true })).toBeVisible();
  await expect(footer.getByRole("button", { name: "保存", exact: true })).toBeVisible();
  await expect(dialog.getByRole("button", { name: /仅查询/ })).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: /签到一次/ })).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: "保存并验证", exact: true })).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: "稍后处理", exact: true })).toHaveCount(0);
}

test("添加账号只有取消和保存，旧的临时流程与说明文案已移除", async ({ page }) => {
  const dialog = await openAccountForm(page);
  await assertOnlyCancelAndSave(dialog);

  // Password tab: unified labels, no automatic-renewal explainer.
  await expect(dialog.getByLabel("用户名/邮箱")).toBeVisible();
  await expect(dialog.locator("#acc-pass")).toBeVisible();
  await expect(dialog).not.toContainText("全自动");
  await expect(dialog).not.toContainText("令牌快到期");

  // Token tab: no "copy it from the site's local storage" explainer left.
  await dialog.getByRole("tab", { name: "令牌", exact: true }).click();
  await expect(dialog.locator("#acc-at2")).toBeVisible();
  await expect(dialog.locator("#acc-rt")).toBeVisible();
  await expect(dialog).not.toContainText("浏览器开发者工具");
  await expect(dialog).not.toContainText("Application");
  await expect(dialog).not.toContainText("有 Refresh Token 才能自动续期");
  await assertOnlyCancelAndSave(dialog);

  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  await expect(dialog).toBeHidden();

  // The New API tokens tab keeps a short field hint and the same footer.
  const newapiDialog = await openAccountForm(page, "newapi");
  await assertOnlyCancelAndSave(newapiDialog);
  await newapiDialog.getByRole("tab", { name: "令牌", exact: true }).click();
  await expect(newapiDialog.getByLabel("用户 ID", { exact: true })).toBeVisible();
  await expect(newapiDialog.getByLabel("系统访问令牌", { exact: true })).toBeVisible();
  await expect(newapiDialog).not.toContainText("个人设置 → 安全设置");
});

test("验证失败提示出现在凭据上方并滚动可见", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 520 });
  const dialog = await openAccountForm(page);
  await dialog.getByLabel("用户名/邮箱").fill("alice@example.test");
  await dialog.locator("#acc-pass").fill("wrong-password");
  await dialog.getByLabel(/备注/).fill("失败提示账号");
  await dialog.getByRole("button", { name: "保存", exact: true }).click();

  const failure = dialog.locator(".alert").filter({ hasText: "验证没有通过" });
  await expect(failure).toBeVisible();
  await expect(failure).toBeInViewport();
  // The alert sits before the username field instead of after the whole form.
  const alertBox = await failure.boundingBox();
  const userBox = await dialog.getByLabel("用户名/邮箱").boundingBox();
  expect(alertBox.y).toBeLessThan(userBox.y);
  const precedes = await failure.evaluate((element) => element.compareDocumentPosition(
    document.querySelector("#acc-user"),
  ) & Node.DOCUMENT_POSITION_FOLLOWING);
  expect(precedes).toBeTruthy();
  // Overlong dialogs scroll; the failure must stay inside the scroll viewport.
  const hidden = await dialog.locator(".modal-body").evaluate((element) => {
    const body = element.getBoundingClientRect();
    const alert = element.querySelector(".alert")?.getBoundingClientRect();
    if (!alert) return true;
    return alert.top < body.top - 1 || alert.bottom > body.bottom + 1;
  });
  expect(hidden).toBe(false);
});

test("切换凭证方式保留两套输入并在一次保存中一起提交", async ({ page, request }) => {
  await control(request, "sub2api", { username: "alice", require2fa: false });
  const dialog = await openAccountForm(page);
  const passwordTab = dialog.getByRole("tab", { name: "用户名/邮箱、密码" });
  const tokenTab = dialog.getByRole("tab", { name: "令牌", exact: true });

  await dialog.getByLabel("用户名/邮箱").fill("alice@example.test");
  await dialog.locator("#acc-pass").fill(PASSWORD);
  await tokenTab.click();
  await expect(passwordTab).not.toHaveClass(/active/);
  await dialog.locator("#acc-at2").fill("synthetic-access-token");
  await dialog.locator("#acc-rt").fill("synthetic-refresh-token");
  await passwordTab.click();

  await expect(dialog.getByLabel("用户名/邮箱")).toHaveValue("alice@example.test");
  await expect(dialog.locator("#acc-pass")).toHaveValue(PASSWORD);
  await tokenTab.click();
  await expect(dialog.locator("#acc-at2")).toHaveValue("synthetic-access-token");
  await expect(dialog.locator("#acc-rt")).toHaveValue("synthetic-refresh-token");
  await passwordTab.click();

  const saved = page.waitForRequest((entry) => entry.method() === "POST" && entry.url().endsWith("/api/accounts"));
  await dialog.getByRole("button", { name: "保存", exact: true }).click();
  const body = (await saved).postDataJSON();
  expect(body.authMode).toBe("password");
  expect(body.username).toBe("alice@example.test");
  expect(body.password).toBe(PASSWORD);
  expect(body.accessToken).toBe("synthetic-access-token");
  expect(body.refreshToken).toBe("synthetic-refresh-token");
  await expect(dialog).toBeHidden();
});

test("只填令牌再从密码页保存仍按令牌账号提交", async ({ page }) => {
  const dialog = await openAccountForm(page);
  await dialog.getByRole("tab", { name: "令牌", exact: true }).click();
  await dialog.locator("#acc-at2").fill("token-only-access");
  await dialog.locator("#acc-rt").fill("token-only-refresh");
  await dialog.getByRole("tab", { name: "用户名/邮箱、密码" }).click();

  await expect(dialog.getByLabel("用户名/邮箱")).toHaveValue("");
  await expect(dialog.locator("#acc-pass")).toHaveValue("");
  const saved = page.waitForRequest((entry) => entry.method() === "POST" && entry.url().endsWith("/api/accounts"));
  await dialog.getByRole("button", { name: "保存", exact: true }).click();
  const body = (await saved).postDataJSON();
  expect(body.authMode).toBe("token");
  expect(body.accessToken).toBe("token-only-access");
  expect(body.refreshToken).toBe("token-only-refresh");
  expect(body).not.toHaveProperty("password");
});

test("所有弹窗使用同一细蓝灰滚动条", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" });
  const dialog = await openAccountForm(page);
  const read = (locator) => locator.evaluate((element) => ({
    width: getComputedStyle(element).scrollbarWidth,
    color: getComputedStyle(element).scrollbarColor,
  }));
  const expectThin = async (locator, color) => {
    const style = await read(locator);
    expect(style.width).toBe("thin");
    expect(style.color).toContain(color);
  };

  const LIGHT = "rgb(147, 165, 192)";
  await expectThin(dialog, LIGHT);
  await expectThin(dialog.locator(".modal-body"), LIGHT);

  // The webkit rules back the same treatment on the actual scroll thumb.
  const rules = await page.evaluate(() => [...document.styleSheets]
    .flatMap((sheet) => { try { return [...sheet.cssRules]; } catch { return []; } })
    .map((rule) => (rule.cssText || "").replace(/\s+/g, "")));
  expect(rules.some((text) => text.includes("webkit-scrollbar") && /width:8px/.test(text))).toBe(true);
  expect(rules.some((text) => text.includes("webkit-scrollbar-thumb") && /border-radius:/.test(text))).toBe(true);

  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  await expect(dialog).toBeHidden();
  await page.getByRole("button", { name: "设置", exact: true }).click();
  const settings = settingsDialog(page);
  await expect(settings).toBeVisible();
  await expectThin(settings.locator(".modal-body"), LIGHT);

  // The same thin blue-gray track applies to other dialogs, not only the account form.
  await settings.getByRole("button", { name: "取消", exact: true }).click();
  await expect(settings).toBeHidden();
  await page.getByRole("navigation", { name: "站点", exact: true })
    .getByRole("button", { name: "添加站点", exact: true }).click();
  const siteDialog = page.getByRole("dialog", { name: "添加站点", exact: true });
  await expect(siteDialog).toBeVisible();
  await expectThin(siteDialog.locator(".modal-body"), LIGHT);

  await page.emulateMedia({ colorScheme: "dark" });
  const dark = await read(siteDialog.locator(".modal-body"));
  expect(dark.width).toBe("thin");
  expect(dark.color).toContain("rgb(85, 112, 140)");
  await siteDialog.getByRole("button", { name: "取消", exact: true }).click();
  await expect(siteDialog).toBeHidden();
});
