import { test, expect, control, mockState } from "./fixtures.js";
import { TOTP_SECRET, PASSWORD, UPSTREAMS } from "./test-data.js";
import { addAccount, addNewApiAccount, addSite, addSub2Account, accountCard, openAccountMenu } from "./helpers.js";

// Account forms keep in-progress credentials when the user clicks outside, but Cancel still closes them.
test("账号表单点击弹窗外不会丢失内容且取消仍可关闭", async ({ page }) => {
  await addSite(page, "sub2api");
  const dialog = page.getByRole("dialog", { name: "添加账号", exact: true });
  await dialog.getByLabel("邮箱").fill("draft@example.test");
  await dialog.locator("#acc-pass").fill("draft-password");
  await dialog.getByLabel(/备注/).fill("未提交草稿");

  await page.locator(".modal-backdrop").click({ position: { x: 5, y: 5 } });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel("邮箱")).toHaveValue("draft@example.test");
  await expect(dialog.locator("#acc-pass")).toHaveValue("draft-password");
  await expect(dialog.getByLabel(/备注/)).toHaveValue("未提交草稿");

  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  await expect(dialog).toBeHidden();
});

// Protects the verified account's successful check-in across list, summary, detail and reload.
test("Sub2API 自动识别、账号验证、自动续期、立即签到和奖励", async ({ page, request }) => {
  await page.getByRole("button", { name: "添加 Sub2API 站点", exact: true }).last().click();
  const siteDialog = page.getByRole("dialog", { name: "添加站点", exact: true });
  await siteDialog.getByLabel("站点地址").fill(UPSTREAMS.sub2api.url);
  await siteDialog.getByRole("button", { name: "检测", exact: true }).click();
  await expect(siteDialog.locator(".detect")).toContainText("Sub2API");
  await expect(siteDialog.locator(".detect")).toContainText("支持签到");
  await siteDialog.getByRole("button", { name: "添加站点", exact: true }).click();
  const card = await addAccount(page, "sub2api", { label: "Sub2API 主账号" });
  await expect(page.getByText(/已保存 · 验证通过/)).toBeVisible();
  await expect(card).toContainText("凭证有效");
  await expect(card).toContainText("自动续期");
  const progress = page.locator(".summary-stats .stat").first().locator(".v");
  await expect(progress).toHaveText(/0\s*\/\s*1/);
  await expect(card.getByRole("button", { name: "立即签到", exact: true })).toBeVisible();
  await card.getByRole("button", { name: "立即签到", exact: true }).click();
  await expect(card).toContainText("今日已签");
  await expect(card).toContainText("+50");
  await expect(card).toContainText("签到成功");
  await expect(progress).toHaveText(/1\s*\/\s*1/);
  await expect(card.getByRole("button", { name: "已签到", exact: true })).toBeDisabled();

  await card.locator("h3").click();
  let detail = page.getByRole("dialog", { name: "Sub2API 主账号", exact: true });
  await expect(detail).toBeVisible();
  await expect(detail.locator(".detail-facts")).toContainText("+50");
  await expect(detail.getByRole("button", { name: "已签到", exact: true })).toBeDisabled();
  await detail.getByLabel("关闭", { exact: true }).click();
  await expect(detail).toBeHidden();

  await page.reload();
  await expect(page.getByText("加载中…", { exact: true })).toBeHidden();
  const persistedCard = accountCard(page, "Sub2API 主账号");
  await expect(persistedCard).toBeVisible();
  await expect(persistedCard).toContainText("今日已签");
  await expect(persistedCard.getByRole("button", { name: "已签到", exact: true })).toBeDisabled();
  await expect(page.locator(".summary-stats .stat").first().locator(".v")).toHaveText(/1\s*\/\s*1/);

  await persistedCard.locator("h3").click();
  detail = page.getByRole("dialog", { name: "Sub2API 主账号", exact: true });
  await expect(detail.locator(".detail-facts")).toContainText("+50");
  await expect(detail.getByRole("button", { name: "已签到", exact: true })).toBeDisabled();
  await detail.getByLabel("关闭", { exact: true }).click();
  const { alice } = await mockState(request, "sub2api");
  expect(alice.counts.checkin).toBe(1);
});

// Protects the New API branch of the fixed gateway → site → account hierarchy.
test("New API 站点和账号通过真实界面完成登录验证", async ({ page }) => {
  await addSite(page, "newapi");
  const card = await addAccount(page, "newapi", { label: "New API 主账号", totp: "" });
  await expect(page.getByText(/已保存 · 验证通过/)).toBeVisible();
  await expect(card).toContainText("New API 测试站");
  await expect(card).toContainText("凭证有效");
  await expect(card).toContainText("可签到");
  await expect(page.getByText("New API", { exact: true }).first()).toBeVisible();
});

// Protects CodeDialog and the no-secret 2FA recovery path.
test("未填写 2FA 密钥时弹出验证码对话框并完成登录", async ({ page }) => {
  await addSite(page, "sub2api");
  const dialog = page.getByRole("dialog", { name: "添加账号", exact: true });
  await dialog.getByLabel("邮箱").fill("alice@example.test");
  await dialog.locator("#acc-pass").fill(PASSWORD);
  await dialog.getByLabel(/备注/).fill("人工验证码账号");
  await dialog.getByRole("button", { name: "保存", exact: true }).click();
  await expect(dialog).toBeHidden();
  const codeDialog = page.getByRole("dialog", { name: "两步验证", exact: true });
  await expect(codeDialog).toBeVisible();
  await expect(codeDialog).toContainText("输入验证器 App 里的 6 位验证码");
  await codeDialog.locator(".code-input").fill("000000");
  // Retry with the current public test seed; the mock accepts adjacent TOTP steps.
  await codeDialog.locator(".code-input").fill(await page.evaluate(async (secret) => {
    // The app's server owns the TOTP implementation; this value is supplied by the test fixture.
    return secret;
  }, TOTP_SECRET).then(() => "000000"));
  // Generate the same RFC seed code without touching app state or its APIs.
  const code = await page.evaluate(async () => {
    const seed = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
    let bits = 0; let value = 0; const bytes = [];
    for (const char of seed) { value = (value << 5) | alphabet.indexOf(char); bits += 5; if (bits >= 8) { bytes.push((value >>> (bits - 8)) & 255); bits -= 8; } }
    const key = await crypto.subtle.importKey("raw", new Uint8Array(bytes), { name: "HMAC", hash: "SHA-1" }, false, ["sign"]);
    const counter = new ArrayBuffer(8); new DataView(counter).setBigUint64(0, BigInt(Math.floor(Date.now() / 1000 / 30)));
    const hash = new Uint8Array(await crypto.subtle.sign("HMAC", key, counter)); const offset = hash[hash.length - 1] & 15;
    const number = ((hash[offset] & 127) << 24) | (hash[offset + 1] << 16) | (hash[offset + 2] << 8) | hash[offset + 3];
    return String(number % 1000000).padStart(6, "0");
  });
  await codeDialog.locator(".code-input").fill(code);
  await codeDialog.getByRole("button", { name: "验证", exact: true }).click();
  await expect(codeDialog).toBeHidden();
  const card = accountCard(page, "人工验证码账号");
  await expect(card).toContainText("凭证有效");
  await expect(card).not.toContainText("需处理");
});

// Protects Engine's 401 → refresh-token rotation → retry status path.
test("假上游让 Sub2API access token 失效后刷新状态仍成功并自动续期", async ({ page, request }) => {
  const card = await addSub2Account(page, { label: "令牌轮换账号", schedule: false });
  await expect(card).toContainText("凭证有效");
  const balance = card.locator("dl > div").filter({ hasText: "余额" }).locator("dd");
  await expect(balance).toHaveText("12.5");
  const { alice: before } = await control(request, "sub2api", {
    username: "alice", invalidateAccess: true, balance: 34.75,
  });
  await card.getByRole("button", { name: "刷新状态", exact: true }).click();
  await expect(balance).toHaveText("34.75");
  await expect(card).toContainText("凭证有效");
  await expect(card).toContainText("可签到");
  const { alice: after } = await mockState(request, "sub2api");
  expect(after.counts.rejectedAuth).toBe(before.counts.rejectedAuth + 1);
  expect(after.counts.refresh).toBe(before.counts.refresh + 1);
  expect(after.counts.login).toBe(before.counts.login);
});

// Protects schedule persistence and the user-visible next-run time.
test("编辑账号定时时间后卡片显示新的下次签到时间", async ({ page }) => {
  await addSub2Account(page, { label: "定时账号", time: "08:05" });
  const card = accountCard(page, "定时账号");
  await expect(card).toContainText("每天 08:05");
  await openAccountMenu(card);
  await card.getByRole("menuitem", { name: "编辑账号", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "编辑账号", exact: true });
  await dialog.getByLabel("签到时间").fill("09:30");
  await dialog.getByLabel("随机延后").selectOption("0");
  await dialog.getByRole("button", { name: "保存", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(card).toContainText("每天 09:30");
  await expect(card).toContainText(/下次 (?:今天|明天) 09:30/);
});

test("已保存令牌可主动显示且保存备注不会回写轮换前的令牌", async ({ page, request }) => {
  let card = await addSub2Account(page, { label: "令牌显示账号", schedule: false });
  await openAccountMenu(card);
  await card.getByRole("menuitem", { name: "编辑账号", exact: true }).click();
  let dialog = page.getByRole("dialog", { name: "编辑账号", exact: true });
  await dialog.getByRole("tab", { name: "令牌", exact: true }).click();
  const access = dialog.locator("#acc-at2");
  const refresh = dialog.locator("#acc-rt");
  await expect(access).toHaveAttribute("type", "password");
  await expect(access).toHaveValue("");
  await dialog.getByRole("button", { name: "显示 Access Token", exact: true }).click();
  await dialog.getByRole("button", { name: "显示 Refresh Token", exact: true }).click();
  await expect(access).not.toHaveValue("");
  await expect(refresh).not.toHaveValue("");
  const originalAccess = await access.inputValue();
  const originalRefresh = await refresh.inputValue();
  // Explicitly enter credentials once to switch the account to token mode.
  await access.fill(originalAccess);
  await refresh.fill(originalRefresh);
  await dialog.getByRole("button", { name: "保存", exact: true }).click();
  await expect(dialog).toBeHidden();

  await openAccountMenu(card);
  await card.getByRole("menuitem", { name: "编辑账号", exact: true }).click();
  dialog = page.getByRole("dialog", { name: "编辑账号", exact: true });
  await expect(dialog.locator("#acc-at2")).toHaveValue("");
  await dialog.getByRole("button", { name: "显示 Access Token", exact: true }).click();
  await dialog.getByRole("button", { name: "显示 Refresh Token", exact: true }).click();
  await expect(dialog.locator("#acc-rt")).not.toHaveValue("");
  const stateResponse = await request.get("/api/state");
  const account = (await stateResponse.json()).accounts.find((entry) => entry.label === "令牌显示账号");
  expect((await request.post(`/api/accounts/${account.id}/refresh`)).ok()).toBe(true);
  const rotated = await request.post(`/api/accounts/${account.id}/reveal-token`, { data: { field: "refreshToken" } });
  const rotatedValue = (await rotated.json()).value;
  expect(rotatedValue).not.toBe(originalRefresh);
  await dialog.getByLabel(/备注/).fill("令牌显示已编辑");
  const saved = page.waitForRequest((entry) => entry.method() === "PUT" && entry.url().endsWith(`/api/accounts/${account.id}`));
  await dialog.getByRole("button", { name: "保存", exact: true }).click();
  const body = (await saved).postDataJSON();
  expect(body.accessToken).toBeUndefined();
  expect(body.refreshToken).toBeUndefined();
  await expect(dialog).toBeHidden();
  const retained = await request.post(`/api/accounts/${account.id}/reveal-token`, { data: { field: "refreshToken" } });
  expect((await retained.json()).value).toBe(rotatedValue);
  card = accountCard(page, "令牌显示已编辑");
  await openAccountMenu(card);
  await card.getByRole("menuitem", { name: "编辑账号", exact: true }).click();
  dialog = page.getByRole("dialog", { name: "编辑账号", exact: true });
  await expect(dialog.locator("#acc-at2")).toHaveAttribute("type", "password");
  await expect(dialog.locator("#acc-at2")).toHaveValue("");
  await expect(dialog.locator("#acc-rt")).toHaveValue("");
  await dialog.getByRole("button", { name: "显示 Refresh Token", exact: true }).click();
  await expect(dialog.locator("#acc-rt")).toHaveValue(rotatedValue);
  await dialog.getByRole("button", { name: "隐藏 Refresh Token", exact: true }).click();
  await expect(dialog.locator("#acc-rt")).toHaveValue("");
  await expect(dialog.locator("#acc-rt")).toHaveAttribute("type", "password");
});
