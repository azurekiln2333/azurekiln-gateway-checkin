import { test, expect, control } from "./fixtures.js";
import { addSite } from "./helpers.js";
import { UPSTREAMS } from "./test-data.js";

// Site-login shortcuts in the account dialog, per task 12-10 / site adapters:
// - a Sub2API site that reports a provider also offers the matching site-login link
//     "Telegram 登录" -> <site>/login        (the user picks Telegram on the site page)
//     "LinuxDO 登录" -> <site>/api/v1/auth/oauth/linuxdo/start
// - both links leave the panel in a new tab and carry rel="noopener noreferrer"
// - a site that does not report the provider shows no link at all
// - clicking a link never writes an account
//
// Every URL here belongs to the loopback mock from e2e/test-data.js. No real site,
// provider or credential is contacted: the mock only answers synthetic fixtures and
// is switched through its own /__control route.

const TELEGRAM = { name: "Telegram 登录", pathname: "/login" };
const LINUXDO = { name: "LinuxDO 登录", pathname: "/api/v1/auth/oauth/linuxdo/start" };
const PROVIDERS = [TELEGRAM, LINUXDO];

// Confirm the site links also work while entering tokens.
const tokenTab = (dialog) => dialog.getByRole("tab", { name: "令牌", exact: true });

async function openAccountDialog(page) {
  await addSite(page, "sub2api", { detect: true });
  const dialog = page.getByRole("dialog", { name: "添加账号", exact: true });
  await expect(dialog).toBeVisible();
  return dialog;
}

async function openTokenTab(dialog) {
  const tab = tokenTab(dialog);
  await tab.click();
  await expect(tab).toHaveClass(/active/);
}

// The detected site record is what gates the links, so assert the probe really
// recorded the providers before relying on the rendered dialog.
async function expectSiteProviders(page, providers) {
  const listed = await page.evaluate(async () => (await fetch("/api/state")).json());
  const site = listed.sites.find((item) => item.baseUrl === UPSTREAMS.sub2api.url);
  expect(site, "detected Sub2API site").toBeTruthy();
  expect(Boolean(site.info?.telegram?.enabled), "info.telegram.enabled").toBe(providers);
  expect(Boolean(site.info?.linuxdo?.enabled), "info.linuxdo.enabled").toBe(providers);
  return site;
}

function resolved(href) {
  return new URL(href, UPSTREAMS.sub2api.url);
}

test("站点开启提供商后账号弹窗出现两个站点登录链接", async ({ page, request }) => {
  await control(request, "sub2api", { telegram: true, linuxdo: true });
  const dialog = await openAccountDialog(page);
  await expectSiteProviders(page, true);
  await openTokenTab(dialog);

  for (const provider of PROVIDERS) {
    const link = dialog.getByRole("link", { name: provider.name, exact: true });
    await expect(link).toHaveCount(1);
    await expect(link).toBeVisible();
    await expect(link).toHaveAttribute("target", "_blank");
    const rel = ((await link.getAttribute("rel")) || "").split(/\s+/).filter(Boolean).sort();
    expect(rel).toEqual(["noopener", "noreferrer"]);

    const href = await link.getAttribute("href");
    expect(href).toBeTruthy();
    const url = resolved(href);
    // Stay on the account's own site, never a panel route or another origin.
    expect(url.origin).toBe(UPSTREAMS.sub2api.url);
    expect(url.pathname).toBe(provider.pathname);
    expect((await link.textContent())?.trim()).toBe(provider.name);
  }

  // The Telegram link is the site login page, where the user picks Telegram.
  await expect(dialog.getByRole("link", { name: TELEGRAM.name, exact: true }))
    .toHaveAttribute("href", new RegExp(`${TELEGRAM.pathname}$`));

  // The links describe site login only; the dialog keeps its own save contract.
  await expect(dialog.getByRole("button", { name: /^保存(并验证)?$/ })).toBeVisible();
  await expect(dialog).not.toContainText("全自动");
});

test("站点未开启提供商时账号弹窗不出现登录链接", async ({ page, request }) => {
  await control(request, "sub2api", { telegram: false, linuxdo: false });
  const dialog = await openAccountDialog(page);
  await expectSiteProviders(page, false);

  // Checked on both credential tabs so a stray link cannot hide behind the toggle.
  for (const provider of PROVIDERS) {
    await expect(dialog.getByRole("link", { name: provider.name, exact: true })).toHaveCount(0);
  }
  await openTokenTab(dialog);
  for (const provider of PROVIDERS) {
    await expect(dialog.getByRole("link", { name: provider.name, exact: true })).toHaveCount(0);
  }
  // Nothing else on the dialog points at the provider endpoints either.
  await expect(dialog.locator(`a[href*="linuxdo"]`)).toHaveCount(0);
  await expect(dialog.locator(`a[href*="telegram"]`)).toHaveCount(0);
});

test("点击站点登录链接不保存账号，输入内容保持原样", async ({ page, request }) => {
  await control(request, "sub2api", { telegram: true, linuxdo: true });
  const dialog = await openAccountDialog(page);
  await expectSiteProviders(page, true);
  await openTokenTab(dialog);
  await dialog.locator("#acc-at2").fill("unsaved-access-token");
  await dialog.getByLabel(/备注/).fill("未保存草稿");

  const writes = [];
  page.on("request", (sent) => {
    if (sent.method() === "GET") return;
    const path = new URL(sent.url()).pathname;
    if (/^\/api\/accounts(\/|$)/.test(path)) writes.push(`${sent.method()} ${path}`);
  });

  // Record the click and stop the navigation, so the assertion does not depend on a
  // real tab and the panel is never asked to render a provider page.
  await dialog.evaluate((element) => {
    window.__siteLoginClicks = [];
    element.addEventListener("click", (event) => {
      const link = event.target instanceof Element ? event.target.closest("a") : null;
      if (!link) return;
      window.__siteLoginClicks.push(link.href);
      event.preventDefault();
    }, true);
  });

  for (const provider of PROVIDERS) {
    await dialog.getByRole("link", { name: provider.name, exact: true }).click();
  }

  const clicked = await page.evaluate(() => window.__siteLoginClicks);
  expect(clicked).toHaveLength(PROVIDERS.length);
  expect(clicked.map((href) => resolved(href).pathname)).toEqual(PROVIDERS.map((item) => item.pathname));
  expect(clicked.every((href) => resolved(href).origin === UPSTREAMS.sub2api.url)).toBe(true);

  // No create/update request, no stored account, and the dialog keeps the draft.
  expect(writes).toEqual([]);
  const listed = await page.evaluate(async () => (await fetch("/api/state")).json());
  expect(listed.accounts).toHaveLength(0);
  await expect(dialog).toBeVisible();
  await expect(tokenTab(dialog)).toHaveClass(/active/);
  await expect(dialog.locator("#acc-at2")).toHaveValue("unsaved-access-token");
  await expect(dialog.getByLabel(/备注/)).toHaveValue("未保存草稿");
});
