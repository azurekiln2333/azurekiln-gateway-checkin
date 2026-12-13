import { expect } from "./fixtures.js";
import { PASSWORD, TOTP_SECRET, UPSTREAMS } from "./test-data.js";

export async function addSite(page, gateway, { detect = true, name = "" } = {}) {
  await page.getByRole("button", { name: "添加站点", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "添加站点", exact: true });
  if (gateway === "sub2api" || gateway === "newapi") {
    await dialog.getByRole("button", { name: gateway === "sub2api" ? /Sub2API/ : /New API/ }).click();
  } else {
    await dialog.getByRole("button", { name: "自动识别", exact: true }).click();
  }
  await dialog.getByLabel("站点地址").fill(UPSTREAMS[gateway].url);
  if (detect) {
    await dialog.getByRole("button", { name: "检测", exact: true }).click();
    await expect(dialog.locator(".detect")).toContainText(gateway === "sub2api" ? "Sub2API" : "New API");
  }
  if (name) await dialog.getByLabel("显示名称").fill(name);
  await dialog.getByRole("button", { name: "添加站点", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("main").getByRole("heading", { name: name || UPSTREAMS[gateway].name, exact: true })).toBeVisible();
}

export async function closeAccountDialog(page) {
  const dialog = page.getByRole("dialog", { name: /添加账号|编辑账号/ });
  if (await dialog.count()) {
    await dialog.getByRole("button", { name: "关闭", exact: true }).click();
    await expect(dialog).toBeHidden();
  }
}

export async function addAccount(page, gateway, {
  username = "alice",
  label = `${gateway}-账号`,
  totp = gateway === "sub2api" ? TOTP_SECRET : "",
  time = "08:05",
  schedule = true,
} = {}) {
  const dialog = page.getByRole("dialog", { name: "添加账号", exact: true });
  await expect(dialog).toBeVisible();
  if (gateway === "sub2api") {
    await dialog.getByLabel("邮箱").fill(`${username}@example.test`);
  } else {
    await dialog.getByLabel("用户名").fill(username);
  }
  await dialog.locator("#acc-pass").fill(PASSWORD);
  if (totp) await dialog.getByLabel(/2FA 密钥/).fill(totp);
  if (!schedule) await dialog.getByText("每天自动签到", { exact: true }).click();
  if (schedule) await dialog.getByLabel("签到时间").fill(time);
  await dialog.getByLabel(/备注/).fill(label);
  await dialog.getByRole("button", { name: "保存并验证", exact: true }).click();
  await expect(dialog).toBeHidden();
  return page.getByRole("article").filter({ hasText: label });
}

export function accountCard(page, label) {
  return page.getByRole("article").filter({ hasText: label });
}

export async function openAccountMenu(card) {
  await card.getByRole("button", { name: "更多操作", exact: true }).click();
}

export async function addSub2Account(page, options = {}) {
  await addSite(page, "sub2api", { detect: false });
  return addAccount(page, "sub2api", options);
}

export async function addNewApiAccount(page, options = {}) {
  await addSite(page, "newapi", { detect: false });
  return addAccount(page, "newapi", options);
}
