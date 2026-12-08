import { test, expect, control, mockState } from "./fixtures.js";
import { addAccount, addSite } from "./helpers.js";
import { PASSWORD, TOTP_SECRET, UPSTREAMS } from "./test-data.js";

// Protects the site-level login-as-check-in switch: it is offered only for New API,
// it is pre-filled from detection, and the saved value survives a re-probe.
test("New API 站点显示并可保存「登录即签到」开关", async ({ page, request }) => {
  await control(request, "newapi", { checkinRoute: "login" });
  await page.getByRole("button", { name: "添加站点", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "添加站点", exact: true });
  await dialog.getByRole("button", { name: /New API/ }).click();
  await dialog.getByLabel("站点地址").fill(UPSTREAMS.newapi.url);
  await dialog.getByRole("button", { name: "检测", exact: true }).click();
  const detected = dialog.locator(".detect");
  await expect(detected).toContainText("登录即签到");
  const toggle = dialog.getByLabel("登录即签到", { exact: true });
  await expect(toggle).toBeChecked();
  await toggle.uncheck();
  await dialog.getByLabel("显示名称").fill("登录即签到站点");
  await dialog.getByRole("button", { name: "添加站点", exact: true }).click();
  await expect(dialog).toBeHidden();

  const nav = page.getByRole("navigation", { name: "站点", exact: true });
  const siteButton = nav.locator("button.nav-item").filter({ hasText: "登录即签到站点" }).first();
  await siteButton.hover();
  await siteButton.getByTitle("编辑站点", { exact: true }).click();
  const edit = page.getByRole("dialog", { name: "编辑站点", exact: true });
  await expect(edit.getByLabel("登录即签到", { exact: true })).not.toBeChecked();
  await edit.getByRole("button", { name: "保存", exact: true }).click();
  await expect(edit).toBeHidden();
  await siteButton.hover();
  await siteButton.getByTitle("编辑站点", { exact: true }).click();
  await expect(page.getByRole("dialog", { name: "编辑站点", exact: true }).getByLabel("登录即签到", { exact: true })).not.toBeChecked();
});

// A Sub2API site never offers the New API switch.
test("Sub2API 站点编辑不显示「登录即签到」开关", async ({ page }) => {
  await addSite(page, "sub2api", { detect: false, name: "Sub2API 站点" });
  await page.getByRole("dialog", { name: "添加账号", exact: true }).getByRole("button", { name: "关闭", exact: true }).click();
  const nav = page.getByRole("navigation", { name: "站点", exact: true });
  const siteButton = nav.locator("button.nav-item").filter({ hasText: "Sub2API 站点" }).first();
  await siteButton.hover();
  await siteButton.getByTitle("编辑站点", { exact: true }).click();
  const edit = page.getByRole("dialog", { name: "编辑站点", exact: true });
  await expect(edit.getByLabel("登录即签到", { exact: true })).toHaveCount(0);
});

// Protects detection of the /api/v1/check-in/* family and its status rendering.
test("Sub2API 的 /api/v1/check-in 路线可以识别并签到", async ({ page, request }) => {
  await control(request, "sub2api", { username: "alice", variant: "v1" });
  await page.getByRole("button", { name: "添加站点", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "添加站点", exact: true });
  await dialog.getByRole("button", { name: /Sub2API/ }).click();
  await dialog.getByLabel("站点地址").fill(UPSTREAMS.sub2api.url);
  await dialog.getByRole("button", { name: "检测", exact: true }).click();
  await expect(dialog.locator(".detect")).toContainText("签到接口：v1");
  await dialog.getByLabel("显示名称").fill("v1 站点");
  await dialog.getByRole("button", { name: "添加站点", exact: true }).click();
  await expect(dialog).toBeHidden();

  const card = await addAccount(page, "sub2api", { username: "alice", label: "v1 账号", schedule: false, totp: TOTP_SECRET });
  await expect(card).toContainText("可签到");
  await card.getByRole("button", { name: "立即签到", exact: true }).click();
  await expect(card).toContainText("今日已签");
  const state = await mockState(request, "sub2api");
  expect(state.alice.counts.checkin).toBe(1);
});

// Protects detection of the single-route /api/v1/user/checkin family.
test("Sub2API 的 /api/v1/user/checkin 路线可以识别并签到", async ({ page, request }) => {
  await control(request, "sub2api", { username: "alice", variant: "user" });
  await page.getByRole("button", { name: "添加站点", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "添加站点", exact: true });
  await dialog.getByRole("button", { name: /Sub2API/ }).click();
  await dialog.getByLabel("站点地址").fill(UPSTREAMS.sub2api.url);
  await dialog.getByRole("button", { name: "检测", exact: true }).click();
  await expect(dialog.locator(".detect")).toContainText("签到接口：user");
  await dialog.getByLabel("显示名称").fill("单接口站点");
  await dialog.getByRole("button", { name: "添加站点", exact: true }).click();
  await expect(dialog).toBeHidden();

  const card = await addAccount(page, "sub2api", { username: "alice", label: "单接口账号", schedule: false, totp: TOTP_SECRET });
  await card.getByRole("button", { name: "立即签到", exact: true }).click();
  await expect(card).toContainText("今日已签");
  await expect(card.getByRole("button", { name: "今日已签", exact: true })).toBeDisabled();
  const state = await mockState(request, "sub2api");
  expect(state.alice.counts.checkin).toBe(1);
});

// Protects the login-as-check-in account flow end to end.
test("「登录即签到」账号通过重新登录完成签到", async ({ page, request }) => {
  await control(request, "newapi", { checkinRoute: "login" });
  await addSite(page, "newapi", { detect: false, name: "重新登录站点" });
  const card = await addAccount(page, "newapi", { username: "carol", label: "登录即签到账号", schedule: false, totp: "" });
  await expect(card).toContainText("可签到");
  await card.getByRole("button", { name: "立即签到", exact: true }).click();
  await expect(card).toContainText("今日已签");
  const state = await mockState(request, "newapi");
  expect(state.carol.checkedIn).toBe(true);
  expect(state.carol.counts.login).toBeGreaterThanOrEqual(2);
  // Reading the status again must not perform another login.
  const logins = state.carol.counts.login;
  await card.getByRole("button", { name: "刷新状态", exact: true }).click();
  await expect(card).toContainText("今日已签");
  const after = await mockState(request, "newapi");
  expect(after.carol.counts.login).toBe(logins);
});

// Guards the mock contract itself so the specs above cannot silently pass.
test("假上游支持新的协议开关与账号列表", async ({ request }) => {
  const reset = await request.post(`${UPSTREAMS.sub2api.url}/__control`, { data: { username: "alice", variant: "user" } });
  expect(reset.ok()).toBeTruthy();
  const state = await mockState(request, "sub2api");
  expect(state.alice.counts.login).toBe(0);
  expect(state.alice.checkedIn).toBe(false);
  expect(PASSWORD.length).toBeGreaterThan(0);
});
