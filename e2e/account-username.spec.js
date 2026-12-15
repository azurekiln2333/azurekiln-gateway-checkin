import fs from "node:fs";
import { test, expect, control } from "./fixtures.js";
import { accountCard, openAccountMenu } from "./helpers.js";
import { PASSWORD, TOTP_SECRET, UPSTREAMS } from "./test-data.js";

for (const [name, username] of [["spaces", "   "], ["padded", "  legacy user  "], ["255", "u".repeat(255)], ["8192", "u".repeat(8192)]]) {
  test(`imported New API username survives a real label edit byte-for-byte (${name})`, async ({ page, request }) => {
    await control(request, "newapi", { username: "alice", mode: "session" });
    const login = await request.post(`${UPSTREAMS.newapi.url}/api/user/login`, {
      data: { username: "alice", password: PASSWORD },
    });
    expect(login.ok()).toBeTruthy();
    const { data } = await login.json();
    expect(data.access_token).toMatch(/^mock-access-/);
    // Import cannot carry the session ID; cookie mode still accepts this issued
    // bearer token, keeping startup status polling from consuming the fixture data.
    await control(request, "newapi", { username: "alice", mode: "cookie" });
    const original = {
      provider: "newapi", site: UPSTREAMS.newapi.url, id: "7", name: `原备注-${name}`,
      auth_mode: "password", username, password: ` ${PASSWORD} `,
      token: data.access_token, refresh_token: "synthetic-legacy-refresh", totp: TOTP_SECRET,
    };
    await page.getByRole("button", { name: "导入 / 导出", exact: true }).click();
    let transfer = page.getByRole("dialog", { name: "导入与导出", exact: true });
    await transfer.getByLabel("导入账号文件（JSON）").setInputFiles({
      name: "legacy.json", mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify({ format: "gateway-checkin-accounts", version: 2, accounts: [original] })),
    });
    await transfer.getByRole("button", { name: "导入账号", exact: true }).click();
    await expect(transfer).toContainText("导入完成：新增 1");
    await transfer.getByLabel("关闭", { exact: true }).click();

    const card = accountCard(page, original.name);
    await openAccountMenu(card);
    await card.getByRole("menuitem", { name: "编辑账号", exact: true }).click();
    const editor = page.getByRole("dialog", { name: "编辑账号", exact: true });
    await expect(editor.getByLabel("用户名/邮箱", { exact: true })).toHaveValue(username);
    await editor.getByLabel(/备注/).fill(`新备注-${name}`);
    await editor.getByRole("button", { name: "保存", exact: true }).click();
    await expect(editor).toBeHidden();
    await expect(accountCard(page, `新备注-${name}`)).toBeVisible();

    await page.getByRole("button", { name: "导入 / 导出", exact: true }).click();
    transfer = page.getByRole("dialog", { name: "导入与导出", exact: true });
    const [download] = await Promise.all([
      page.waitForEvent("download"), transfer.getByRole("button", { name: "导出账号", exact: true }).click(),
    ]);
    const exported = JSON.parse(fs.readFileSync(await download.path(), "utf8"));
    expect(exported.accounts).toHaveLength(1);
    const account = exported.accounts[0];
    expect(account.name).toBe(`新备注-${name}`);
    for (const key of ["username", "password", "token", "refresh_token", "totp", "auth_mode"]) {
      expect(account[key], `metadata edit preserves ${key}`).toBe(original[key]);
    }
  });
}
