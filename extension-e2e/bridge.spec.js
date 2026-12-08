import { test, expect, chromium } from "@playwright/test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createApp } from "../server/index.js";

// Hosted-only browser fixture: the installed production manifest is unchanged.
// CDP triggers the real toolbar action/activeTab grant, not a forged worker message.
process.env.PW_CHROMIUM_ATTACH_TO_OTHER = "1";
const extensionPath = path.resolve("browser-extension");
const answer = "synthetic-owned-callback-for-hosted-only";

function upstreamHtml() {
  return `<!doctype html><html><head><meta charset="utf-8"></head><body>
    <form id="original"><input type="password" value="must-not-read"><input type="hidden" value="must-not-copy"></form>
    <script>
      window.originalSubmissions = 0; window.originalCallbacks = 0; window.ownedRenders = 0;
      document.querySelector('form').addEventListener('submit', e => { e.preventDefault(); window.originalSubmissions++; });
      window.originalCallback = () => { window.originalCallbacks++; };
      window.turnstile = {
        render(slot, options) {
          window.ownedRenders++;
          const button = document.createElement('button'); button.type = 'button'; button.textContent = 'Complete synthetic owned widget';
          button.onclick = () => options.callback('${answer}'); slot.appendChild(button); return 'synthetic-owned-widget-id';
        },
        remove() {}
      };
    </script></body></html>`;
}

async function appFixture(origin) {
  const dataDir = fs.mkdtempSync(path.join(process.env.RUNNER_TEMP || os.tmpdir(), "gc-extension-server-"));
  let loginPosts = 0;
  const gateway = origin.includes("xingchi") ? "sub2api" : "newapi";
  const json = (value, headers = {}) => new Response(JSON.stringify(value), { headers: { "Content-Type": "application/json", ...headers } });
  const app = createApp({
    config: { dataDir, webDir: path.resolve("web/dist"), adminPassword: "", secretKey: "", timezone: "UTC", requestTimeoutMs: 3000, renewAheadMinutes: 30 },
    log: { log() {}, warn() {}, error() {} },
    fetchImpl: async (input, init = {}) => {
      const url = new URL(input);
      const route = `${init.method || "GET"} ${url.pathname}`;
      if (route === "GET /api/user/login/encryption-key") return new Response("{}", { status: 404 });
      if (route === "POST /api/user/login" || route === "POST /api/v1/auth/login") {
        loginPosts++;
        const body = JSON.parse(init.body);
        const supplied = gateway === "newapi" ? url.searchParams.get("turnstile") : body.turnstile_token;
        if (supplied !== answer) return json(gateway === "newapi" ? { success: false, message: "Turnstile required" } : { code: 400, message: "Turnstile required" });
        return gateway === "newapi" ? json({ success: true, data: { id: 7, username: "fixture-user", email: "fixture@example.invalid" } }, { "Set-Cookie": "session=synthetic-ipc-session; Path=/; HttpOnly" })
          : json({ code: 0, data: { access_token: "synthetic-ipc-access", refresh_token: "synthetic-ipc-refresh", expires_in: 3600,
            user: { id: 7, email: "fixture@example.invalid" } } });
      }
      if (route === "GET /api/user/checkin") return json({ success: true, data: { enabled: true, stats: { checked_in_today: false, records: [] } } });
      if (route === "GET /api/user/self") return json({ success: true, data: { id: 7, username: "fixture-user", quota: 0 } });
      if (route === "GET /api/v1/auth/me") return json({ code: 0, data: { id: 7, email: "fixture@example.invalid" } });
      if (route === "GET /api/checkin/status") return json({ code: 0, data: { can_checkin: true, checked_in: false, balance: 0 } });
      return new Response("{}", { status: 404 });
    },
  });
  const site = { id: "extension-site", gateway, name: "Extension upstream", baseUrl: origin,
    info: { turnstile: true, turnstileSiteKey: "synthetic-public-widget-key", checkin: { variant: "legacy" } } };
  app.store.sites.push(site);
  await app.store.save();
  await new Promise((resolve) => app.server.listen(0, "127.0.0.1", resolve));
  return { app, url: `http://127.0.0.1:${app.server.address().port}`, site, loginPosts: () => loginPosts,
    close: () => new Promise((resolve) => app.server.close(resolve)) };
}

async function browserFixture() {
  const profile = fs.mkdtempSync(path.join(process.env.RUNNER_TEMP || os.tmpdir(), "gc-extension-chrome-"));
  const context = await chromium.launchPersistentContext(profile, {
    executablePath: process.env.CHROME_EXTENSION_EXECUTABLE, headless: false,
    ignoreDefaultArgs: ["--disable-extensions"],
    args: ["--enable-unsafe-extension-debugging"],
  });
  const browser = context.browser();
  const cdp = await browser.newBrowserCDPSession();
  console.log("Hosted extension fixture: loading unpacked production source");
  const { id } = await cdp.send("Extensions.loadUnpacked", { path: extensionPath });
  const { extensions } = await cdp.send("Extensions.getExtensions");
  expect(extensions.find((item) => item.id === id)?.enabled).toBe(true);
  const manifest = JSON.parse(fs.readFileSync(path.join(extensionPath, "manifest.json"), "utf8"));
  expect(manifest.permissions).toEqual(["activeTab", "scripting"]);
  expect(manifest.host_permissions).toBeUndefined();
  const toolbar = async (page) => {
    await page.bringToFront();
    const { targetInfos } = await cdp.send("Target.getTargets", {
      filter: [{ type: "tab", exclude: false }, { exclude: true }],
    });
    // triggerAction requires the browser's tab target, not its renderer page.
    const tabs = targetInfos.filter((target) => target.type === "tab" && target.url === page.url());
    expect(tabs, "exactly one tab target for the approved page").toHaveLength(1);
    const popupPromise = context.waitForEvent("page", { timeout: 10000 });
    // Observe failure immediately; awaiting the original promise still rejects.
    void popupPromise.catch(() => {});
    console.log("Hosted extension fixture: invoking the real toolbar action");
    await cdp.send("Extensions.triggerAction", { id, targetId: tabs[0].targetId });
    const popup = await popupPromise;
    await popup.waitForURL(`chrome-extension://${id}/popup.html`, { timeout: 10000 });
    await popup.waitForLoadState("domcontentloaded");
    return popup;
  };
  return { context, cdp, id, toolbar };
}

for (const origin of ["https://xingchiapi.com", "https://runanytime.hxi.me"]) {
  test(`installed extension obtains an owned callback and resumes exactly once through real routes (${origin})`, async () => {
    const server = await appFixture(origin);
    const { context, toolbar } = await browserFixture();
    try {
      // All upstream browser traffic is intercepted by this hosted test; no live
      // website or Cloudflare challenge is contacted or claimed as accepted.
      await context.route(`${origin}/**`, (route) => route.fulfill({ contentType: "text/html", body: upstreamHtml() }));
      const panel = await context.newPage();
      await panel.goto(server.url);
      await panel.locator("header.topbar").getByRole("button", { name: "添加账号", exact: true }).click();
      const dialog = panel.getByRole("dialog", { name: "添加账号", exact: true });
      await dialog.getByLabel(origin.includes("xingchi") ? "邮箱" : "用户名", { exact: true }).fill(origin.includes("xingchi") ? "fixture@example.invalid" : "fixture-user");
      await dialog.locator("#acc-pass").fill("synthetic-fixture-password");
      await dialog.getByRole("button", { name: "仅查询，不保存", exact: true }).click();
      await expect(panel.locator("#gc-verification-request")).toHaveCount(1);
      const popup = await toolbar(panel);
      await expect(popup.locator("#approve")).toBeVisible();
      const upstreamPromise = context.waitForEvent("page");
      await popup.locator("#approve").click();
      const upstream = await upstreamPromise;
      await upstream.waitForURL(`${origin}/login`);
      await upstream.waitForLoadState("domcontentloaded");
      expect(await upstream.evaluate(() => window.ownedRenders)).toBe(0, "opening alone does not grant the second injection");
      const approval = await toolbar(upstream);
      await expect(approval.locator("#approve")).toBeVisible();
      await approval.locator("#approve").click();
      await expect(upstream.getByRole("button", { name: "Complete synthetic owned widget" })).toBeVisible();
      expect(await upstream.evaluate(() => ({ submits: window.originalSubmissions, callbacks: window.originalCallbacks, renders: window.ownedRenders })))
        .toEqual({ submits: 0, callbacks: 0, renders: 1 });
      await upstream.getByRole("button", { name: "Complete synthetic owned widget" }).click();
      await expect(dialog).toContainText("临时查询成功");
      await expect(panel.locator("#gc-verification-request")).toHaveCount(0);
      expect(server.loginPosts()).toBe(2, "one initial challenge and one approved continuation, no replay");
      expect(server.app.store.accounts).toHaveLength(0);
      expect(server.app.store.state.activity).toHaveLength(0);
      expect(await panel.content()).not.toContain(answer);
    } finally { await context.close(); await server.close(); }
  });
}
