import fs from "node:fs";
import path from "node:path";
import { test, expect, control } from "./fixtures.js";
import { PASSWORD, UPSTREAMS } from "./test-data.js";
import { accountCard, addSub2Account, addSite, addAccount } from "./helpers.js";

// The drawer is the account detail surface restored from the legacy page.
test("账号详情抽屉显示签到日历、时间线和凭证详情", async ({ page }) => {
  await addSub2Account(page, { label: "详情账号" });
  const card = accountCard(page, "详情账号");
  await expect(card).toContainText("凭证有效");
  await card.getByRole("button", { name: "立即签到", exact: true }).click();
  await expect(card).toContainText("签到成功");

  // Clicking the card body (not one of its buttons) opens the drawer.
  await card.locator("h3").click();
  const drawer = page.getByRole("dialog", { name: "详情账号", exact: true });
  await expect(drawer).toBeVisible();
  await expect(drawer).toContainText("账号详情");
  await expect(drawer.locator(".calendar")).toBeVisible();
  await expect(drawer.locator(".calendar-cell.checked")).toHaveCount(1);
  const timeline = drawer.locator("ul.timeline");
  await expect(timeline).toHaveCount(1);
  await expect(timeline.locator("ul")).toHaveCount(0);
  await expect(timeline.locator("li").first()).toContainText("签到");
  const entries = timeline.locator("li > .activity-entry");
  await expect(entries).not.toHaveCount(0);
  const heights = await entries.evaluateAll((items) => items.map((item) => item.getBoundingClientRect().height));
  expect(heights.every((height) => height === 72)).toBe(true);
  expect(new Set(heights).size).toBe(1);
  const event = entries.first();
  const line = event.locator(".line");
  await expect(line).toHaveCSS("height", "20px");
  await expect(line).toHaveCSS("overflow", "hidden");
  await expect(line).toHaveCSS("text-overflow", "ellipsis");
  await expect(line).toHaveCSS("white-space", "nowrap");
  const summary = await line.innerText();
  const message = summary.replace(/^[^·]+ · /, "");

  // Keyboard and pointer open the same complete history record without replacing the drawer.
  await event.press("Enter");
  const record = page.getByRole("dialog", { name: "动态详情", exact: true });
  await expect(record.locator(".entry-message")).toHaveText(message);
  await expect(record).toContainText("签到成功");
  await expect(record).toContainText("详情账号");
  await expect(drawer).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(record).toHaveCount(0);
  await expect(drawer).toBeVisible();
  await expect(event).toBeFocused();

  await event.click();
  await expect(record.locator(".entry-message")).toHaveText(message);
  await expect(record).toContainText("签到成功");
  await expect(drawer).toBeVisible();
  await record.getByLabel("关闭", { exact: true }).click();
  await expect(record).toHaveCount(0);
  await expect(drawer).toBeVisible();
  await expect(event).toBeFocused();

  await expect(drawer).toContainText("凭证详情");
  await expect(drawer).toContainText("到期时间");
  await expect(drawer).toContainText("上次续期");
  await expect(drawer).toContainText("本轮周期");
  await expect(drawer).toContainText("下次重置");
  await drawer.getByLabel("关闭", { exact: true }).click();
  await expect(drawer).toBeHidden();
});

test("首次打开详情时上游历史已签到日也计入日历与次数", async ({ page, request }) => {
  await addSite(page, "newapi");
  await control(request, "newapi", { username: "alice", checkedIn: true });
  const card = await addAccount(page, "newapi", { label: "上游日历账号", totp: "" });
  await card.locator("h3").click();
  const drawer = page.getByRole("dialog", { name: "上游日历账号", exact: true });
  await expect(drawer.locator(".calendar-cell.checked")).toHaveCount(1);
  await expect(drawer).toContainText("最近 30 天已签到 1 次");
});

test("同日超过一分钟仍保持已签到、进度与筛选，跨日恢复签到", async ({ page, request }) => {
  await addSite(page, "newapi");
  await control(request, "newapi", { username: "alice", checkedIn: true });
  const card = await addAccount(page, "newapi", { label: "已签状态账号", totp: "", schedule: false });
  await expect(card).toContainText("今日已签");
  const data = await (await request.get("/api/state")).json();
  const account = data.accounts[0];
  expect(account.status.nextResetAt).toBeNull();
  // Pin both observations to midday in Shanghai, including the detail auto-refresh.
  account.statusAt = "2026-12-12T04:00:00Z";
  data.meta.now = "2026-12-12T04:02:00Z";
  await page.route("**/api/state", (route) => route.fulfill({ json: data }));
  let reads = 0;
  await page.route(`**/api/accounts/${account.id}/status`, (route) => {
    reads += 1;
    return route.fulfill({ json: { account, ok: true, message: "状态已更新" } });
  });
  await page.clock.setFixedTime(new Date("2026-12-12T04:02:00Z"));
  await page.reload();
  const progress = page.locator(".summary-stats .stat").first();
  await expect(progress.locator(".v")).toHaveText(/1\s*\/\s*1/);
  await expect(card.getByRole("button", { name: "已签到", exact: true })).toBeDisabled();
  await page.getByRole("button", { name: "未签到", exact: true }).click();
  await expect(card).toHaveCount(0);
  await page.getByRole("group", { name: "账号筛选" }).getByRole("button", { name: "全部", exact: true }).click();
  await card.locator("h3").click();
  const drawer = page.getByRole("dialog", { name: "已签状态账号", exact: true });
  await expect(drawer.getByRole("button", { name: "已签到", exact: true })).toBeDisabled();
  await drawer.getByRole("button", { name: "刷新状态", exact: true }).click();
  await expect(page.locator(".toast.success")).toContainText("状态已更新");
  await drawer.getByLabel("关闭", { exact: true }).click();
  await expect(card.getByRole("button", { name: "已签到", exact: true })).toBeDisabled();
  expect(reads).toBe(1); // Only the explicit refresh should read upstream.
  data.meta.now = "2026-12-12T16:00:00Z";
  await page.clock.setFixedTime(new Date(data.meta.now));
  await page.reload();
  await expect(card.getByRole("button", { name: "立即签到", exact: true })).toBeEnabled();
  await expect(progress.locator(".v")).toHaveText(/0\s*\/\s*1/);
});

// Export is the only path that hands out credentials, and it must be a download.
test("导出按钮下载包含账号的 JSON 文件", async ({ page }) => {
  await addSub2Account(page, { label: "导出账号" });
  await page.getByRole("button", { name: "导入 / 导出", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "导入与导出", exact: true });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("包含账号密码和令牌");

  const [download] = await Promise.all([
    page.waitForEvent("download"),
    dialog.getByRole("button", { name: "导出账号", exact: true }).click(),
  ]);
  const file = await download.path();
  const document = JSON.parse(fs.readFileSync(file, "utf8"));
  expect(document.format).toBe("gateway-checkin-accounts");
  expect(document.version).toBe(2);
  expect(document.accounts).toHaveLength(1);
  expect(document.accounts[0].provider).toBe("chatflows");
  expect(document.accounts[0].id).toBe(String(42));
  expect(document.accounts[0].token).toBeTruthy();
});

// Import must add the account to the list without any manual step.
test("导入文件后新账号出现在列表里", async ({ page }) => {
  await page.getByRole("button", { name: "导入 / 导出", exact: true }).click();
  let dialog = page.getByRole("dialog", { name: "导入与导出", exact: true });
  const document = {
    format: "gateway-checkin-accounts",
    version: 2,
    accounts: [{
      provider: "newapi",
      site: UPSTREAMS.newapi.url,
      id: "8",
      name: "导入账号",
      email: "bob@newapi.example.test",
      username: "bob",
      password: PASSWORD,
    }],
  };
  const file = path.join(test.info().outputDir, "accounts.json");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(document));
  await dialog.getByLabel("导入账号文件（JSON）").setInputFiles(file);
  await dialog.getByRole("button", { name: "导入账号", exact: true }).click();
  await expect(dialog).toContainText("导入完成：新增 1");
  await dialog.getByLabel("关闭", { exact: true }).click();
  await expect(dialog).toBeHidden();
  const card = accountCard(page, "导入账号");
  await expect(card).toBeVisible();
  await expect(page.getByRole("navigation", { name: "站点", exact: true })).toContainText("127.0.0.1");
});

// A rejected import must not change what is already stored.
test("导入文件里有一个非法账号时整份文件被拒绝", async ({ page }) => {
  await addSub2Account(page, { label: "保留账号" });
  await page.getByRole("button", { name: "导入 / 导出", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "导入与导出", exact: true });
  const document = {
    format: "gateway-checkin-accounts",
    version: 2,
    accounts: [
      { provider: "chatflows", id: "43", name: "新账号", email: "bob@example.test", token: "token-bob" },
      { provider: "newapi", site: UPSTREAMS.newapi.url, id: "9", name: "缺密码", username: "nobody" },
    ],
  };
  const file = path.join(test.info().outputDir, "invalid.json");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(document));
  await dialog.getByLabel("导入账号文件（JSON）").setInputFiles(file);
  await dialog.getByRole("button", { name: "导入账号", exact: true }).click();
  await expect(dialog).toContainText("导入失败，未更改任何数据");
  await dialog.getByLabel("关闭", { exact: true }).click();
  await expect(accountCard(page, "保留账号")).toBeVisible();
  await expect(accountCard(page, "新账号")).toHaveCount(0);
});

test("全部签到逐账号合入单层最新动态，原有历史与批次统计仍可查看", async ({ page }) => {
  await addSub2Account(page, { label: "批量一号" });
  await expect(accountCard(page, "批量一号")).toContainText("凭证有效");
  await page.getByRole("button", { name: "全部签到", exact: true }).click();
  const activity = page.getByRole("region", { name: "最新动态", exact: true });
  const rows = activity.getByRole("listitem");
  const checkin = rows.filter({ hasText: "批量一号" }).filter({ hasText: "签到成功" });
  await expect(checkin).toHaveCount(1);
  await expect(activity.getByRole("list")).toHaveCount(1);
  await expect(activity.getByRole("region")).toHaveCount(0);
  await expect(page.getByText("批量签到结果", { exact: true })).toHaveCount(0);
  await expect(activity).toContainText("账号密码登录成功");
  await checkin.getByRole("button").click();
  const detail = page.getByRole("dialog", { name: "动态详情", exact: true });
  await expect(detail).toContainText("批量一号");
  await expect(detail).toContainText("签到成功");
  await expect(detail).toContainText("共 1 个账号");
  await expect(detail).toContainText("成功 1");
  await expect(detail).toContainText(/\d{4}-\d{2}-\d{2} \d{2}:\d{2}/);
  await detail.getByLabel("关闭", { exact: true }).click();
  await expect(detail).toHaveCount(0);
  await expect(checkin).toHaveCount(1);
});
