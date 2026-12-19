import { test, expect, chromium } from "@playwright/test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createApp } from "../../server/index.js";

// Hosted-only browser fixture: the installed production manifest is unchanged.
// CDP triggers the real toolbar action/activeTab grant, not a forged worker message.
process.env.PW_CHROMIUM_ATTACH_TO_OTHER = "1";
const extensionPath = path.resolve("browser-extension");
const answer = "synthetic-owned-callback-for-hosted-only";

async function bounded(promise, stage, timeout = 10000) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`Hosted extension fixture timed out: ${stage}`)), timeout);
    })]);
  } finally { clearTimeout(timer); }
}

async function logPopupStatus(popup, stage) {
  if (popup.isClosed()) {
    console.log(`Hosted extension fixture: ${stage} popup closed`);
    return;
  }
  try {
    // Only the extension's fixed status node, never bindings or page/form data.
    const status = await bounded(popup.locator("#status").textContent({ timeout: 2000 }), `${stage} popup status`, 2000);
    console.log(`Hosted extension fixture: ${stage} popup status=${JSON.stringify(status)}`);
  } catch {
    console.log(`Hosted extension fixture: ${stage} popup status unavailable`);
  }
}

async function approvePopup(popup, stage) {
  try {
    await expect(popup.locator("#approve")).toBeVisible({ timeout: 10000 });
    await logPopupStatus(popup, `${stage} before approval`);
    console.log(`Hosted extension fixture: ${stage} trusted approval click started`);
    await bounded(popup.locator("#approve").click({ timeout: 10000 }), `${stage} approval click`);
    console.log(`Hosted extension fixture: ${stage} trusted approval click returned`);
    await logPopupStatus(popup, `${stage} after approval`);
  } catch (error) {
    await logPopupStatus(popup, `${stage} failed approval`);
    throw error;
  }
}

function upstreamHtml() {
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="gc-extension-fixture" content="synthetic-upstream"></head><body>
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
      window.gcSyntheticUpstreamReady = true;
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
    args: ["--enable-unsafe-extension-debugging",
      "--host-resolver-rules=MAP xingchiapi.com ~NOTFOUND, MAP runanytime.hxi.me ~NOTFOUND"],
  });
  const fixedStages = new Set(["panel-connect-injection", "panel-current-operation", "panel-injected-identity", "panel-port-present",
    "upstream-window-create", "upstream-current-operation", "upstream-popup-binding",
    "panel-port-current-operation", "panel-port-sender-identity", "panel-port-disconnected"]);
  context.on("console", (message) => {
    const prefix = "[gc-verification-stage] ";
    const text = message.text();
    if (message.type() === "error" && text.startsWith(prefix) && fixedStages.has(text.slice(prefix.length))) {
      console.log(`Hosted extension fixture: ${text}`);
    }
  });
  const browser = context.browser();
  const cdp = await browser.newBrowserCDPSession();
  console.log("Hosted extension fixture: loading unpacked production source");
  const { id } = await cdp.send("Extensions.loadUnpacked", { path: extensionPath });
  const popupUrl = `chrome-extension://${id}/popup.html`;
  cdp.on("Target.targetCreated", ({ targetInfo }) => {
    if (targetInfo.url === popupUrl) console.log(`Hosted extension fixture: popup target created (${targetInfo.type})`);
  });
  await cdp.send("Target.setDiscoverTargets", { discover: true });
  const { extensions } = await cdp.send("Extensions.getExtensions");
  expect(extensions.find((item) => item.id === id)?.enabled).toBe(true);
  const manifest = JSON.parse(fs.readFileSync(path.join(extensionPath, "manifest.json"), "utf8"));
  expect(manifest.permissions).toEqual(["activeTab", "scripting"]);
  expect(manifest.host_permissions).toBeUndefined();
  const toolbar = async (page) => {
    await bounded(page.bringToFront(), "activate the approved tab");
    const { targetInfos } = await bounded(cdp.send("Target.getTargets", {
      filter: [{ type: "tab", exclude: false }, { exclude: true }],
    }), "find the approved tab target");
    // triggerAction requires the browser's tab target, not its renderer page.
    const tabs = targetInfos.filter((target) => target.type === "tab" && target.url === page.url());
    expect(tabs, "exactly one tab target for the approved page").toHaveLength(1);
    const popupPromise = context.waitForEvent("page", { timeout: 10000 });
    console.log("Hosted extension fixture: invoking the real toolbar action");
    try {
      // Observe command and popup together: a paused/missing popup must fail at
      // its own deadline, even if the raw CDP command has not returned yet.
      const [, popup] = await Promise.all([
        bounded(cdp.send("Extensions.triggerAction", { id, targetId: tabs[0].targetId }), "real toolbar command")
          .then(() => console.log("Hosted extension fixture: toolbar command returned")),
        popupPromise,
      ]);
      console.log("Hosted extension fixture: real popup page attached");
      await popup.waitForURL(popupUrl, { timeout: 10000 });
      await popup.waitForLoadState("domcontentloaded", { timeout: 10000 });
      console.log("Hosted extension fixture: real popup DOM loaded");
      return popup;
    } catch (error) {
      // Target metadata only; never inspect/log answers or application state.
      console.error(`Hosted extension fixture: toolbar failed (${error.name}: ${error.message})`);
      try {
        const { targetInfos: targets } = await bounded(cdp.send("Target.getTargets"), "popup target diagnostics", 2000);
        console.log("Hosted extension fixture: extension targets", targets
          .filter((target) => target.url.startsWith(`chrome-extension://${id}/`))
          .map(({ type, url, attached }) => ({ type, url, attached })));
      } catch { console.log("Hosted extension fixture: browser did not answer target diagnostics"); }
      throw error;
    }
  };
  return { context, cdp, id, toolbar };
}

for (const origin of ["https://xingchiapi.com", "https://runanytime.hxi.me"]) {
  test(`installed extension obtains an owned callback and resumes exactly once through real routes (${origin})`, async () => {
    const server = await appFixture(origin);
    const { context, toolbar } = await browserFixture();
    let testError;
    const synthetic = { matched: 0, fulfilled: 0, responses: 0, responseMarked: false };
    try {
      // Missed interception must fail closed, not contact a real upstream. The
      // exact-host DNS guard also covers navigation before Playwright attaches.
      await context.route(/^https?:\/\//, (route) => new URL(route.request().url()).origin === server.url
        ? route.continue() : route.abort("blockedbyclient"));
      context.on("response", (response) => {
        const request = response.request();
        if (request.url() === `${origin}/login` && request.isNavigationRequest() && request.resourceType() === "document") {
          synthetic.responses += 1;
          synthetic.responseMarked = response.status() === 200
            && response.headers()["x-gc-extension-fixture"] === "synthetic-upstream";
        }
      });
      context.on("weberror", (event) => {
        if (event.page()?.url() !== `${origin}/login`) return;
        const name = event.error().name;
        const category = ["SyntaxError", "ReferenceError", "TypeError", "EvalError"].includes(name) ? name : "OtherError";
        console.log(`Hosted extension fixture: synthetic upstream script error category=${category}`);
      });
      await context.route(`${origin}/**`, async (route) => {
        const request = route.request();
        const loginDocument = request.url() === `${origin}/login` && request.isNavigationRequest() && request.resourceType() === "document";
        if (loginDocument) {
          synthetic.matched += 1;
          console.log("Hosted extension fixture: synthetic upstream document route matched");
        }
        await route.fulfill({ contentType: "text/html", headers: { "X-GC-Extension-Fixture": "synthetic-upstream" }, body: upstreamHtml() });
        if (loginDocument) {
          synthetic.fulfilled += 1;
          console.log("Hosted extension fixture: synthetic upstream document route fulfilled");
        }
      });
      const panel = await context.newPage();
      await panel.goto(server.url);
      // The dialog reads state on mount, so wait for the site list before opening it.
      const nav = panel.getByRole("navigation", { name: "站点", exact: true });
      await expect(nav.getByText("Extension upstream", { exact: true })).toBeVisible();
      // Creation lives in the toolbar group since 2026-12-13; the empty state has
      // its own copy, so the toolbar is addressed structurally.
      await panel.locator(".toolbar-add").getByRole("button", { name: "添加账号", exact: true }).click();
      const dialog = panel.getByRole("dialog", { name: "添加账号", exact: true });
      const identity = origin.includes("xingchi") ? "fixture@example.invalid" : "fixture-user";
      await dialog.getByLabel("用户名/邮箱", { exact: true }).fill(identity);
      await dialog.locator("#acc-pass").fill("synthetic-fixture-password");
      // Saving writes the account first; the rejected login then asks for one
      // approved Turnstile answer, which the same dialog retries as an update.
      await dialog.getByRole("button", { name: "保存", exact: true }).click();
      await expect(panel.locator("#gc-verification-request")).toHaveCount(1);
      const popup = await toolbar(panel);
      await expect(popup.locator("#approve")).toBeVisible({ timeout: 10000 });
      const upstreamPromise = context.waitForEvent("page", { timeout: 10000 });
      // Observe failure immediately; awaiting the original promise still rejects.
      void upstreamPromise.catch(() => {});
      await approvePopup(popup, "panel popup");
      let upstream;
      try {
        upstream = await bounded(upstreamPromise, "first approval upstream page");
      } catch (error) {
        await logPopupStatus(popup, "panel popup after missing upstream page");
        throw error;
      }
      console.log("Hosted extension fixture: first approval created the upstream page");
      // Install the synthetic document in the extension-created page after target
      // interception attaches; this does not cover its initial navigation.
      const upstreamResponse = await bounded(upstream.goto(`${origin}/login`, { waitUntil: "domcontentloaded", timeout: 10000 }), "synthetic upstream document navigation");
      expect(upstreamResponse).not.toBeNull();
      expect(upstreamResponse.status()).toBe(200);
      expect(upstreamResponse.headers()["x-gc-extension-fixture"]).toBe("synthetic-upstream");
      expect(upstreamResponse.url()).toBe(`${origin}/login`);
      expect(upstream.url()).toBe(`${origin}/login`);
      console.log("Hosted extension fixture: upstream login DOM loaded");
      const bootstrap = await bounded(upstream.evaluate(() => ({
        htmlMarked: document.querySelector('meta[name="gc-extension-fixture"]')?.content === "synthetic-upstream",
        scriptReady: window.gcSyntheticUpstreamReady === true,
        renderCounterPresent: Object.hasOwn(window, "ownedRenders"),
        renderApiPresent: typeof window.turnstile?.render === "function",
        domReady: document.readyState !== "loading",
      })), "synthetic upstream bootstrap facts");
      console.log(`Hosted extension fixture: synthetic upstream facts ${JSON.stringify({ ...synthetic, ...bootstrap })}`);
      expect(synthetic).toEqual({ matched: 1, fulfilled: 1, responses: 1, responseMarked: true });
      // The marker and flag are produced only by the fulfilled document itself,
      // never by evaluate/addInitScript or a fallback assignment in the test.
      expect(bootstrap).toEqual({ htmlMarked: true, scriptReady: true, renderCounterPresent: true, renderApiPresent: true, domReady: true });
      expect(await bounded(upstream.evaluate(() => window.ownedRenders), "initial upstream render read"), "opening alone does not grant the second injection").toBe(0);
      const approval = await toolbar(upstream);
      await approvePopup(approval, "upstream popup");
      try {
        await expect(upstream.getByRole("button", { name: "Complete synthetic owned widget" }))
          .toBeVisible({ timeout: 10000 });
      } catch (error) {
        await logPopupStatus(approval, "upstream popup after missing owned widget");
        throw error;
      }
      console.log("Hosted extension fixture: second approval rendered the owned widget");
      expect(await bounded(upstream.evaluate(() => ({ submits: window.originalSubmissions, callbacks: window.originalCallbacks, renders: window.ownedRenders })), "owned widget state read"))
        .toEqual({ submits: 0, callbacks: 0, renders: 1 });
      await bounded(upstream.getByRole("button", { name: "Complete synthetic owned widget" }).click({ timeout: 10000 }), "owned widget completion click");
      console.log("Hosted extension fixture: owned widget completion click returned");
      try {
        // The answered retry saves one account, closes the dialog and renders it.
        await expect(panel.getByRole("dialog", { name: /添加账号|编辑账号/ })).toBeHidden({ timeout: 10000 });
        await expect(panel.getByRole("article")).toHaveCount(1, { timeout: 10000 });
        await expect(panel.locator("#gc-verification-request")).toHaveCount(0, { timeout: 10000 });
      } catch (error) {
        await logPopupStatus(approval, "upstream popup after failed panel continuation");
        throw error;
      }
      console.log("Hosted extension fixture: panel continuation completed");
      expect(server.loginPosts(), "one initial challenge and one approved continuation, no replay").toBe(2);
      expect(server.app.store.accounts, "the approved login saves exactly one account").toHaveLength(1);
      expect(server.app.store.accounts[0]).toMatchObject({ siteId: server.site.id, username: identity, authMode: "password" });
      expect(server.app.store.accounts[0].needTurnstile).toBe(false);
      expect(server.app.store.accounts[0].attention, "the approved answer clears the login attention").toBeNull();
      const persisted = JSON.stringify(server.app.store.state);
      expect(persisted).not.toContain(answer);
      expect(persisted).not.toContain("synthetic-fixture-password");
      expect(await bounded(panel.content(), "final panel markup read")).not.toContain(answer);
    } catch (error) {
      testError = error;
      console.log(`Hosted extension fixture: synthetic upstream route facts ${JSON.stringify(synthetic)}`);
      console.error(`Hosted extension fixture: flow failed (${error.name}: ${error.message})`);
      throw error;
    } finally {
      // Report the failing boundary before teardown, and bound both resources so
      // a stuck native popup cannot replace it with the case's 60-second limit.
      const cleanup = await Promise.allSettled([
        bounded(context.close(), "close installed Chrome", 5000),
        bounded(server.close(), "close fixture server", 5000),
      ]);
      for (const result of cleanup) {
        if (result.status === "rejected") {
          if (!testError) throw result.reason;
          console.error(`Hosted extension fixture: teardown failed (${result.reason.message})`);
        }
      }
    }
  });
}
