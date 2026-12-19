import { test, expect, control } from "./fixtures.js";
import { accountCard, addSite, openAccountMenu } from "./helpers.js";
import { UPSTREAMS } from "./test-data.js";

const MOCK_HASH = "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90";
const REAUTH_HASH = "b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90a1";

function telegramCallbackUrl(hash = MOCK_HASH) {
  const payload = {
    id: 9001,
    first_name: "Alice",
    username: "alice_tg",
    auth_date: Math.floor(Date.now() / 1000) - 20,
    hash,
  };
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  return `${UPSTREAMS.sub2api.url}/robots.txt#tgAuthResult=${encoded}`;
}

test("通过 Telegram 授权创建并重新授权 Sub2API 账号，展示来源且不泄露回调", async ({ page, request }) => {
  await control(request, "sub2api", { telegram: true });
  await addSite(page, "sub2api", { detect: true });

  const dialog = page.getByRole("dialog", { name: "添加账号", exact: true });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("tab", { name: "令牌", exact: true }).click();

  // Stub only the start route so hosted E2E never touches external oauth.telegram.org.
  const stubAuthUrl = `https://oauth.telegram.org/auth?bot_id=8123456789&origin=${encodeURIComponent(UPSTREAMS.sub2api.url)}&request_access=write&return_to=${encodeURIComponent(`${UPSTREAMS.sub2api.url}/robots.txt`)}`;
  await page.route("**/api/sites/*/telegram-auth/start", (route) => route.fulfill({
    json: { authUrl: stubAuthUrl, returnTo: `${UPSTREAMS.sub2api.url}/robots.txt`, botUsername: "fixture_bot" },
  }));
  await page.evaluate(() => {
    window.__openedTabs = [];
    window.open = (url, target, features) => {
      window.__openedTabs.push({ url, target, features });
      return null;
    };
  });

  await dialog.getByRole("button", { name: "打开 Telegram 授权", exact: true }).click();
  await expect(dialog).toContainText(`${UPSTREAMS.sub2api.url}/robots.txt`);
  const opened = await page.evaluate(() => window.__openedTabs);
  expect(opened).toHaveLength(1);
  expect(opened[0].url).toBe(stubAuthUrl);
  expect(opened[0].target).toBe("_blank");
  expect(opened[0].features).toContain("noopener");

  const callback = telegramCallbackUrl(MOCK_HASH);
  const tgInput = dialog.locator("#acc-tg-auth");
  await tgInput.fill(callback);
  await expect(dialog.locator("#acc-at2")).toBeDisabled();
  await expect(dialog.locator("#acc-rt")).toBeDisabled();
  await dialog.getByLabel(/备注/).fill("TG 主号");
  await dialog.getByRole("button", { name: "保存", exact: true }).click();
  await expect(dialog).toBeHidden();

  const card = accountCard(page, "TG 主号");
  await expect(card).toContainText("Telegram 授权");
  await expect(card).toContainText("凭证有效");
  await expect(card).toContainText("Refresh Token 自动续期");

  // Detail drawer displays the Telegram authorization source.
  await card.locator("h3").click();
  const drawer = page.getByRole("dialog", { name: "TG 主号", exact: true });
  await expect(drawer).toBeVisible();
  await expect(drawer).toContainText("凭证来源");
  await expect(drawer).toContainText("Telegram 授权");
  await drawer.getByLabel("关闭", { exact: true }).click();
  await expect(drawer).toBeHidden();

  // State never exposes the Telegram callback or hash.
  const stateJson = JSON.stringify(await (await request.get("/api/state")).json());
  expect(stateJson.includes(MOCK_HASH)).toBe(false);
  expect(stateJson.includes(callback)).toBe(false);

  // Re-authorizing via edit dialog keeps manual token fields empty and updates session.
  await openAccountMenu(card);
  await page.getByRole("menuitem", { name: "编辑账号", exact: true }).click();
  const editDialog = page.getByRole("dialog", { name: "编辑账号", exact: true });
  await expect(editDialog).toBeVisible();
  await expect(editDialog.locator("#acc-at2")).toHaveValue("");
  await expect(editDialog.locator("#acc-rt")).toHaveValue("");
  await editDialog.locator("#acc-tg-auth").fill(telegramCallbackUrl(REAUTH_HASH));
  await editDialog.getByRole("button", { name: "保存", exact: true }).click();
  await expect(editDialog).toBeHidden();

  await expect(card).toContainText("Telegram 授权");
  await expect(card).toContainText("凭证有效");
  const afterJson = JSON.stringify(await (await request.get("/api/state")).json());
  expect(afterJson.includes(REAUTH_HASH)).toBe(false);
});
