import { test, expect } from "@playwright/test";

// UI boundary tests use synthetic auth/workspace HTTP responses. Protocol and
// server-side tenancy security are covered by their real HTTP backend suites.
async function panel(page, { authenticated = false, admin = false, password = true, providerName = "AzureKiln" } = {}) {
  const model = { authenticated, admin, workspace: "legacy", logins: [], selections: [], stateWaiter: null };
  const workspaces = [
    { id: "legacy", kind: "legacy", displayName: "原有工作区" },
    { id: "ws_other", kind: "user", displayName: "另一用户工作区" },
  ];
  const snapshot = () => {
    const suffix = model.workspace === "legacy" ? "A" : "B";
    const meta = { version: "test", now: new Date().toISOString(), timezone: "Asia/Shanghai", authRequired: true,
      authed: model.authenticated, renewAheadMinutes: 30, loginMethods: { password, oidc: true },
      currentUser: model.authenticated ? { name: "面板用户", email: "display@example.invalid", provider: "oidc" } : null,
      isAdmin: model.authenticated && model.admin, canSelectWorkspace: model.authenticated && model.admin,
      workspace: model.authenticated ? workspaces.find((entry) => entry.id === model.workspace) : null };
    if (!model.authenticated) return { meta };
    return { meta, settings: { timezone: "Asia/Shanghai" },
      sites: [{ id: "same-site-id", gateway: "sub2api", name: `站点${suffix}`, baseUrl: "https://synthetic.example.invalid", info: {} }],
      accounts: [{ id: "same-account-id", siteId: "same-site-id", label: `账号${suffix}`, username: "synthetic@example.invalid",
        authMode: "password", enabled: true, has: { password: true }, session: { state: "valid" }, schedule: { enabled: false } }],
      activity: [{ id: `activity-${suffix}`, accountId: "same-account-id", siteId: "same-site-id", kind: "login", ok: true,
        at: new Date().toISOString(), message: `动态${suffix}` }], batch: null };
  };
  await page.route("**/api/**", async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    const send = (data, status = 200) => route.fulfill({ status, json: data });
    if (pathname === "/api/auth/config") return send({ passwordEnabled: password, mode: "multiuser",
      sso: { enabled: true, providerName, loginUrl: "/api/auth/oidc/login" } });
    if (pathname === "/api/state") {
      const data = snapshot();
      if (model.stateWaiter) {
        const waiter = model.stateWaiter;
        model.stateWaiter = null;
        waiter.started.resolve();
        await waiter.release.promise;
      }
      return send(data);
    }
    if (pathname === "/api/auth/login") {
      model.logins.push(route.request().postDataJSON());
      model.authenticated = true;
      return send({ ok: true });
    }
    if (pathname === "/api/auth/logout") { model.authenticated = false; return send({ ok: true }); }
    if (pathname === "/api/auth/workspaces") return send({ workspaces });
    if (pathname === "/api/auth/workspace") {
      model.workspace = route.request().postDataJSON().workspaceId;
      model.selections.push(model.workspace);
      return send({ workspace: workspaces.find((entry) => entry.id === model.workspace) });
    }
    if (pathname === "/api/auth/oidc/login") return route.fulfill({
      contentType: "text/html; charset=utf-8",
      body: "<!doctype html><meta charset=\"utf-8\"><h1>身份服务跳转入口</h1>",
    });
    return send({ error: { code: "NOT_FOUND", message: "未模拟此接口" } }, 404);
  });
  return model;
}

for (const width of [390, 1440]) {
  for (const password of [true, false]) {
    test(`${width}px ${password ? "双登录" : "仅 SSO"}复用浏览器图标，长登录名称不溢出`, async ({ page }) => {
      const providerName = "ExampleSSO".repeat(8); // 80 characters without a word break.
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await page.emulateMedia({ colorScheme: password ? "light" : "dark" });
      await panel(page, { password, providerName });
      await page.goto("/");

      const shell = page.locator(".login-shell");
      const brand = shell.locator(".login-brand img");
      const sso = shell.getByRole("button", { name: `使用 ${providerName} 登录`, exact: true });
      await expect(sso).toBeInViewport({ ratio: 1 });
      await expect(page.locator('link[rel="icon"]')).toHaveAttribute("href", "/favicon.svg");
      await expect(brand).toHaveAttribute("src", "/favicon.svg");
      await expect(brand).toBeInViewport({ ratio: 1 });
      await expect.poll(() => brand.evaluate((img) => img.naturalWidth)).toBeGreaterThan(0);
      if (width === 1440) {
        const center = shell.locator(".network-center img");
        await expect(center).toHaveAttribute("src", "/favicon.svg");
        await expect(center).toBeInViewport({ ratio: 1 });
      } else {
        await expect(shell.locator(".story-content")).toBeHidden();
      }
      await expect(shell.getByLabel("管理密码", { exact: true })).toBeVisible({ visible: password });
      await expect(shell.getByRole("button", { name: "进入", exact: true })).toBeVisible({ visible: password });
      await expect(shell.locator(".login-divider")).toBeVisible({ visible: password });

      expect(await page.locator(".login-shell, .login-shell *").evaluateAll((elements) => elements.filter((el) => {
        const style = getComputedStyle(el);
        return style.backgroundImage !== "none" || style.boxShadow !== "none";
      }).map((el) => el.getAttribute("class") || el.tagName))).toEqual([]);
      expect(await page.locator("html, .login-shell, .login-main, .login-form, .login-sso, .login-sso span")
        .evaluateAll((elements) => elements.filter((el) => el.scrollWidth > el.clientWidth || el.scrollHeight > el.clientHeight)
          .map((el) => el.className || el.tagName))).toEqual([]);
    });
  }
}

test("首帧不闪现后台壳，未登录响应直接进入登录页", async ({ page }) => {
  const model = await panel(page);
  const waiter = { started: Promise.withResolvers(), release: Promise.withResolvers() };
  model.stateWaiter = waiter;
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await waiter.started.promise;

  // While /api/state is pending, no console region may exist.
  await expect(page.locator(".app")).toHaveCount(0);
  await expect(page.locator("header.topbar")).toHaveCount(0);
  await expect(page.locator("aside.sidebar")).toHaveCount(0);
  await expect(page.locator("main.main")).toHaveCount(0);
  await expect(page.locator(".boot-screen")).toBeVisible();
  await expect(page.locator(".login-shell")).toHaveCount(0);

  waiter.release.resolve();
  await expect(page.locator(".login-shell")).toBeVisible();
  await expect(page.locator(".app")).toHaveCount(0);
  await expect(page.locator(".boot-screen")).toHaveCount(0);

  // The password-only hint and the marketing footer are gone.
  await expect(page.getByText("请输入管理密码（环境变量 ADMIN_PASSWORD）。", { exact: true })).toHaveCount(0);
  await expect(page.getByText("多站点管理 · 自动续期 · 定时签到", { exact: true })).toHaveCount(0);
  await expect(page.locator(".login-hint")).toContainText("登录后进入你的签到工作区。");
  await expect(page.locator(".story-footer")).toHaveCount(0);
});

test("登录页同时保留管理密码和通用 SSO 入口", async ({ page }) => {
  const model = await panel(page);
  await page.goto("/?auth_error=not_allowed");
  await expect(page.getByRole("heading", { name: "登录网关签到" })).toBeVisible();
  await expect(page.getByRole("alert")).toHaveText("此账号没有面板访问权限");
  await expect(page).not.toHaveURL(/auth_error/);
  await expect(page.getByRole("button", { name: "使用 AzureKiln 登录" })).toBeVisible();
  await page.getByLabel("管理密码", { exact: true }).fill("synthetic-management-password");
  await page.getByRole("button", { name: "显示管理密码" }).click();
  await expect(page.getByLabel("管理密码", { exact: true })).toHaveAttribute("type", "text");
  await page.getByRole("button", { name: "进入", exact: true }).click();
  await expect(page.getByRole("article").filter({ hasText: "账号A" })).toBeVisible();
  expect(model.logins).toEqual([{ password: "synthetic-management-password" }]);
  await expect(page.getByLabel("管理工作区")).toHaveCount(0);
  await page.locator("header.topbar").getByRole("button", { name: "设置", exact: true }).click();
  await page.getByRole("button", { name: "退出登录" }).click();
  await expect(page.getByRole("heading", { name: "登录网关签到" })).toBeVisible();
  await expect(page.getByLabel("管理密码", { exact: true })).toHaveValue("");
  await expect(page.getByText("账号A", { exact: true })).toHaveCount(0);
  await expect(page.getByText("动态A", { exact: true })).toHaveCount(0);
});

test("SSO 管理员切换工作区立即清除弹窗和旧数据并丢弃迟到响应", async ({ page }) => {
  await page.clock.install();
  const model = await panel(page, { authenticated: true, admin: true });
  await page.goto("/");
  await expect(page.getByRole("article").filter({ hasText: "账号A" })).toBeVisible();
  const waiter = { started: Promise.withResolvers(), release: Promise.withResolvers() };
  model.stateWaiter = waiter;
  await page.clock.fastForward(15001);
  await waiter.started.promise;
  await page.getByRole("button", { name: "添加账号", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "添加账号" });
  await dialog.locator("#acc-pass").fill("private-old-workspace-draft");
  await page.getByLabel("管理工作区").selectOption("ws_other");
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("article").filter({ hasText: "账号B" })).toBeVisible();
  await expect(page.getByText("动态A", { exact: true })).toHaveCount(0);
  expect(model.selections).toEqual(["ws_other"]);
  const lateResponse = page.waitForResponse((response) => response.url().endsWith("/api/state")
    && response.request().method() === "GET");
  waiter.release.resolve();
  await lateResponse;
  await expect(page.getByRole("article").filter({ hasText: "账号A" })).toHaveCount(0);
  await expect(page.getByRole("article").filter({ hasText: "账号B" })).toBeVisible();
  await page.getByRole("button", { name: "添加账号", exact: true }).click();
  await expect(dialog.locator("#acc-pass")).toHaveValue("");
  await dialog.locator("#acc-pass").fill("private-current-workspace-draft");
  model.authenticated = false;
  await page.clock.fastForward(15001);
  await expect(page.getByRole("heading", { name: "登录网关签到" })).toBeVisible();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText("账号B", { exact: true })).toHaveCount(0);
  await expect(page.getByText("动态B", { exact: true })).toHaveCount(0);
});

test("仅 SSO 登录配置隐藏管理密码并从固定同源入口登录", async ({ page }) => {
  await panel(page, { password: false });
  await page.goto("/");
  await expect(page.getByRole("button", { name: "使用 AzureKiln 登录" })).toBeVisible();
  await expect(page.getByLabel("管理密码", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "使用 AzureKiln 登录" }).click();
  await expect(page).toHaveURL(/\/api\/auth\/oidc\/login$/);
  await expect(page.getByRole("heading", { name: "身份服务跳转入口" })).toBeVisible();
});
