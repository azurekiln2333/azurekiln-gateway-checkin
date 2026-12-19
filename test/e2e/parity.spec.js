import { test, expect } from "./fixtures.js";
import { PASSWORD, TOTP_SECRET, UPSTREAMS } from "./test-data.js";
import { totp } from "../../server/totp.js";
import { accountCard, addSite, addSub2Account, closeAccountDialog } from "./helpers.js";

// The account dialog only offers Cancel and Save since 2026-12-13, so the two
// legacy one-off flows (query / single check-in) are exercised at the same HTTP
// boundary the removed buttons used: POST /api/accounts/preview and
// POST /api/accounts/checkin-once, against the loopback mock upstream. The site
// itself is still created through the UI, and the auto-opened dialog is closed.
// One APIRequestContext keeps its own ephemeral caller binding across calls, so a
// pending 2FA challenge resumes exactly like it did from the removed dialog.
async function addSiteAndCloseDialog(page, gateway) {
  await addSite(page, gateway);
  await closeAccountDialog(page);
}
async function stateOf(request) {
  const response = await request.get("/api/state");
  expect(response.ok()).toBeTruthy();
  return response.json();
}
async function siteIdOf(request, baseUrl) {
  const site = (await stateOf(request)).sites.find((entry) => entry.baseUrl === baseUrl);
  expect(site, `the ${baseUrl} site exists`).toBeTruthy();
  return site.id;
}
function oneOff(request, path, body) {
  return request.post(path, { data: body });
}
// The one-off calls bypass the page, so reload before asserting on the card list.
async function expectNoCard(page, label) {
  await page.reload();
  await expect(page.getByRole("heading", { name: "还没有账号", exact: true })).toBeVisible();
  await expect(accountCard(page, label)).toHaveCount(0);
}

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
  await expect(page.getByRole("heading", { name: "欢迎使用网关签到", exact: true })).toBeVisible();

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
// The dialog entry is gone, so the same preview endpoint is called directly.
test("仅查询不保存时账号不会出现在列表里", async ({ page, request }) => {
  await addSiteAndCloseDialog(page, "newapi");
  const siteId = await siteIdOf(request, UPSTREAMS.newapi.url);
  const before = await stateOf(request);
  const response = await oneOff(request, "/api/accounts/preview", {
    siteId, authMode: "password", username: "bob", password: PASSWORD, label: "临时查询账号",
    schedule: { enabled: false, time: "08:05", jitter: 0 },
  });
  expect(response.status()).toBe(200);
  const preview = await response.json();
  expect(preview).toMatchObject({ ok: true });
  expect(preview.message).toContain("查询成功");
  expect(preview.status).toMatchObject({ checkedIn: false });
  expect(JSON.stringify(preview)).not.toContain(PASSWORD);
  // Nothing was written: same account and activity lists, no transient id leak.
  const after = await stateOf(request);
  expect(after.accounts).toEqual(before.accounts);
  expect(after.activity).toEqual(before.activity);
  expect(after.accounts).toHaveLength(0);
  expect(JSON.stringify(after)).not.toContain(PASSWORD);
  await expectNoCard(page, "临时查询账号");
});

// The legacy page also allowed a single check-in without storing the account.
test("临时签到一次后账号仍不会出现在列表里", async ({ page, request }) => {
  await addSiteAndCloseDialog(page, "newapi");
  const siteId = await siteIdOf(request, UPSTREAMS.newapi.url);
  const before = await stateOf(request);
  const response = await oneOff(request, "/api/accounts/checkin-once", {
    siteId, authMode: "password", username: "alice", password: PASSWORD, label: "临时签到账号",
    schedule: { enabled: false, time: "08:05", jitter: 0 },
  });
  expect(response.status()).toBe(200);
  const checked = await response.json();
  expect(checked).toMatchObject({ ok: true, status: { checkedIn: true, canCheckin: false } });
  expect(checked.message).toContain("签到成功");
  expect(Date.parse(checked.checkedInAt)).not.toBeNaN();
  expect(JSON.stringify(checked)).not.toContain(PASSWORD);
  const after = await stateOf(request);
  expect(after.accounts).toEqual(before.accounts);
  expect(after.activity).toEqual(before.activity);
  expect(after.accounts).toHaveLength(0);
  await expectNoCard(page, "临时签到账号");
});

// The throwaway caller context answers 2FA with the caller's code and stores nothing.
test("未保存账号完成2FA后继续临时签到", async ({ page, request }) => {
  await addSiteAndCloseDialog(page, "sub2api");
  const siteId = await siteIdOf(request, UPSTREAMS.sub2api.url);
  const before = await stateOf(request);
  const code = totp(TOTP_SECRET);
  const body = { siteId, authMode: "password", username: "alice@example.test", password: PASSWORD,
    label: "不保存的2FA账号", schedule: { enabled: false, time: "08:05", jitter: 0 } };

  // Step 1 keeps the pending 2FA challenge inside the bounded one-off context.
  const loggedIn = await oneOff(request, "/api/accounts/checkin-once", body);
  expect(loggedIn.status()).toBe(200);
  const challenge = await loggedIn.json();
  expect(challenge).toMatchObject({ ok: false, needCode: true, status: null });
  expect(JSON.stringify(challenge)).not.toContain(PASSWORD);
  // The one-off path never reports a saved account.
  expect(challenge.account).toBeUndefined();

  // Step 2 sends one code on a later call and resumes the same challenge.
  const verified = await oneOff(request, "/api/accounts/checkin-once", { ...body, code });
  expect(verified.status()).toBe(200);
  const result = await verified.json();
  expect(result).toMatchObject({ ok: true, needCode: false, status: { checkedIn: true, canCheckin: false } });
  expect(result.message).toContain("签到成功");
  expect(Date.parse(result.checkedInAt)).not.toBeNaN();
  expect(JSON.stringify(result)).not.toContain(PASSWORD);
  // The one-off path never reports a saved account, even after 2FA succeeds.
  expect(result.account).toBeUndefined();

  // No code, password or account survives the request. A third call without a
  // code must start a brand-new challenge instead of replaying the spent one.
  const after = await stateOf(request);
  expect(after.accounts).toEqual(before.accounts);
  expect(after.activity).toEqual(before.activity);
  expect(after.accounts).toHaveLength(0);
  expect(JSON.stringify(after)).not.toContain(PASSWORD);
  expect(JSON.stringify(after)).not.toContain(code);
  const again = await oneOff(request, "/api/accounts/checkin-once", body);
  expect(again.status()).toBe(200);
  expect(await again.json()).toMatchObject({ ok: false, needCode: true, status: null });
  await expectNoCard(page, "不保存的2FA账号");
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
