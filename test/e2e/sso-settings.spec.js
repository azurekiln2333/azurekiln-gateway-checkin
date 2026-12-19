import { test, expect } from "@playwright/test";

const settingsPath = "/api/auth/sso-settings";
const configured = {
  enabled: true,
  publicUrl: "https://gateway.example.invalid/",
  issuer: "https://identity.example.invalid",
  clientId: "synthetic-client",
  hasClientSecret: true,
  providerName: "Example SSO",
  adminSubjects: ["admin-one"],
};

// These synthetic responses exercise UI boundaries, not the OIDC protocol or
// server authorization. Real HTTP security checks belong to the backend suite.
async function panel(page, { manager = true, sso = {}, provider = "password" } = {}) {
  const model = {
    manager, authenticated: true, timezone: "Asia/Shanghai", ssoReads: 0, stateReads: 0,
    ssoWrites: [], timezoneWrites: [], notificationWrites: [], logouts: 0, failRead: false,
    sso: {
      enabled: false, passwordEnabled: true, passwordConfigured: true, canDisablePassword: false,
      hasClientSecret: false, publicUrl: "", issuer: "", clientId: "", scope: "openid profile email",
      providerName: "", mode: "admin-only", adminSubjects: [], adminRoleClaim: "", adminRoleValues: [],
      ...sso,
    },
  };
  const notifications = {
    channels: {
      webhook: { enabled: false, hasUrl: false, hasHeaders: false },
      telegram: { enabled: false, hasBotToken: false, hasChatId: false },
      bark: { enabled: false, serverUrl: "https://api.day.app", hasDeviceKey: false },
    },
    events: { failure: true, attention: true, dailySummary: false, summaryTime: "21:00" },
  };
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;
    const send = (data, status = 200) => route.fulfill({ status, json: data });
    if (pathname === "/api/state") {
      model.stateReads += 1;
      const meta = {
        version: "sso-settings-test", authRequired: true, authed: model.authenticated,
        renewAheadMinutes: 30, canManageSso: model.authenticated && model.manager,
        loginMethods: { password: model.sso.passwordEnabled, oidc: model.sso.enabled },
        currentUser: model.authenticated ? { name: "测试管理员", provider } : null,
        workspace: model.authenticated ? { id: "legacy", kind: "legacy", displayName: "原有工作区" } : null,
      };
      return send(model.authenticated ? {
        meta, settings: { timezone: model.timezone }, sites: [], accounts: [], activity: [], batch: null,
      } : { meta });
    }
    if (pathname === "/api/auth/config") return send({
      passwordEnabled: model.sso.passwordEnabled, mode: model.sso.mode,
      sso: { enabled: model.sso.enabled, providerName: model.sso.providerName, loginUrl: "/api/auth/oidc/login" },
    });
    if (pathname === settingsPath) {
      if (!model.manager) return send({ error: { code: "FORBIDDEN", message: "无权管理 SSO" } }, 403);
      if (request.method() === "GET") {
        model.ssoReads += 1;
        if (model.failRead) return send({ error: { code: "UNAVAILABLE", message: "SSO 配置读取失败" } }, 503);
        return send(model.sso);
      }
      if (request.method() === "PUT") {
        const input = request.postDataJSON();
        model.ssoWrites.push(input);
        const { clientSecret, ...publicFields } = input;
        model.sso = { ...model.sso, ...publicFields, ...(clientSecret ? { hasClientSecret: true } : {}) };
        const trustKeys = ["enabled", "publicUrl", "issuer", "clientId", "scope", "mode", "adminSubjects", "adminRoleClaim", "adminRoleValues", "clientSecret"];
        if (trustKeys.some((key) => Object.hasOwn(input, key))) model.sso.canDisablePassword = false;
        return send(model.sso);
      }
    }
    if (pathname === "/api/notifications") {
      if (request.method() === "PUT") model.notificationWrites.push(request.postDataJSON());
      return send(notifications);
    }
    if (pathname === "/api/settings" && request.method() === "PUT") {
      const input = request.postDataJSON();
      model.timezoneWrites.push(input);
      model.timezone = input.timezone;
      return send({ settings: { timezone: model.timezone } });
    }
    if (pathname === "/api/auth/logout") {
      model.authenticated = false;
      model.logouts += 1;
      return send({ ok: true });
    }
    return send({ error: { code: "NOT_FOUND", message: "未模拟此接口" } }, 404);
  });
  await page.goto("/");
  return model;
}

async function openSettings(page) {
  await page.locator("header.topbar").getByRole("button", { name: "设置", exact: true }).click();
  return page.getByRole("dialog", { name: "设置", exact: true });
}

async function openSso(page) {
  const settings = await openSettings(page);
  await settings.getByRole("button", { name: "SSO 设置", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "SSO 设置", exact: true });
  await expect(dialog.getByLabel("启用 SSO", { exact: true })).toBeVisible();
  return dialog;
}

function expectOnlySsoWrites(model) {
  expect(model.timezoneWrites).toEqual([]);
  expect(model.notificationWrites).toEqual([]);
  for (const input of model.ssoWrites) {
    for (const key of ["passwordConfigured", "canDisablePassword", "hasClientSecret"]) {
      expect(Object.hasOwn(input, key)).toBe(false);
    }
  }
}

test("密码管理员首次配置 SSO 仅保存 SSO，密钥清空且回调地址准确", async ({ page }) => {
  const model = await panel(page);
  const settings = await openSettings(page);
  await expect(settings.getByLabel("定时签到时区")).toHaveValue("Asia/Shanghai");
  await expect(settings).toContainText("凭证与续期");
  await expect(settings).toContainText("签到通知");
  await expect(settings).toContainText("版本 sso-settings-test");
  expect(model.ssoReads).toBe(0);
  await settings.getByRole("button", { name: "SSO 设置", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "SSO 设置", exact: true });
  const secret = dialog.getByLabel("Client Secret", { exact: true });
  await expect(secret).toHaveValue("");
  await expect(dialog.getByLabel("启用密码登录", { exact: true })).toBeChecked();
  await expect(dialog.getByLabel("启用密码登录", { exact: true })).toBeDisabled();
  await dialog.getByLabel("Public URL", { exact: true }).fill(configured.publicUrl);
  await dialog.getByLabel("Issuer", { exact: true }).fill(configured.issuer);
  await dialog.getByLabel("Client ID", { exact: true }).fill(configured.clientId);
  await secret.fill("synthetic-initial-secret");
  await dialog.getByLabel("提供方名称", { exact: true }).fill("Example SSO");
  await dialog.getByLabel("访问模式", { exact: true }).selectOption("multiuser");
  await dialog.getByLabel("管理员 Subjects", { exact: true }).fill("admin-one, admin-two");
  await dialog.getByLabel("管理员角色声明", { exact: true }).fill("roles");
  await dialog.getByLabel("管理员角色值", { exact: true }).fill("panel-admin, owner");
  await dialog.getByLabel("启用 SSO", { exact: true }).check();
  await expect(dialog.getByLabel("回调地址", { exact: true })).toHaveValue("https://gateway.example.invalid/api/auth/oidc/callback");
  const stateReads = model.stateReads;
  await dialog.getByRole("button", { name: "保存 SSO", exact: true }).click();
  await expect(dialog.getByRole("status")).toHaveText("SSO 配置已保存");
  expect(model.ssoWrites).toEqual([{
    enabled: true, publicUrl: configured.publicUrl, issuer: configured.issuer, clientId: configured.clientId,
    providerName: "Example SSO", mode: "multiuser", adminSubjects: ["admin-one", "admin-two"],
    adminRoleClaim: "roles", adminRoleValues: ["panel-admin", "owner"], clientSecret: "synthetic-initial-secret",
  }]);
  expect(model.stateReads).toBeGreaterThan(stateReads);
  expectOnlySsoWrites(model);
  await expect(secret).toHaveValue("");
  await expect(secret).toHaveAttribute("placeholder", "已保存，留空保留");
  await expect(dialog.getByLabel("启用密码登录", { exact: true })).toBeDisabled();
  await dialog.getByLabel("关闭", { exact: true }).click();
  await expect(settings.getByLabel("定时签到时区")).toHaveValue("Asia/Shanghai");
});

test("已保存密钥从不预填，编辑名称仅发送变更字段且留空保留密钥", async ({ page }) => {
  const model = await panel(page, { sso: configured });
  const dialog = await openSso(page);
  await expect(dialog.getByLabel("Client Secret", { exact: true })).toHaveValue("");
  await expect(dialog.getByLabel("Client ID", { exact: true })).toHaveValue(configured.clientId);
  await dialog.getByLabel("提供方名称", { exact: true }).fill("Updated SSO");
  await dialog.getByRole("button", { name: "保存 SSO", exact: true }).click();
  await expect(dialog.getByRole("status")).toHaveText("SSO 配置已保存");
  expect(model.ssoWrites).toEqual([{ providerName: "Updated SSO" }]);
  expectOnlySsoWrites(model);
  await dialog.getByLabel("关闭", { exact: true }).click();
  await page.getByRole("dialog", { name: "设置", exact: true }).getByRole("button", { name: "SSO 设置", exact: true }).click();
  await expect(dialog.getByLabel("Client Secret", { exact: true })).toHaveValue("");
  await expect(dialog.getByLabel("提供方名称", { exact: true })).toHaveValue("Updated SSO");
});

for (const [field, label, value] of [
  ["issuer", "Issuer", "https://replacement.example.invalid"],
  ["clientId", "Client ID", "replacement-client"],
]) {
  test(`修改 ${label} 必须重填已有 Client Secret`, async ({ page }) => {
    const model = await panel(page, { sso: configured });
    const dialog = await openSso(page);
    await dialog.getByLabel(label, { exact: true }).fill(value);
    await dialog.getByRole("button", { name: "保存 SSO", exact: true }).click();
    await expect(dialog.getByRole("alert")).toContainText("重新填写 Client Secret");
    expect(model.ssoWrites).toEqual([]);
    await dialog.getByLabel("Client Secret", { exact: true }).fill("synthetic-replacement-secret");
    await dialog.getByRole("button", { name: "保存 SSO", exact: true }).click();
    await expect(dialog.getByRole("status")).toHaveText("SSO 配置已保存");
    expect(model.ssoWrites).toEqual([{ [field]: value, clientSecret: "synthetic-replacement-secret" }]);
    expectOnlySsoWrites(model);
    await expect(dialog.getByLabel("Client Secret", { exact: true })).toHaveValue("");
  });
}

test("当前配置验证过的 SSO 管理员可单独关闭密码登录", async ({ page }) => {
  const model = await panel(page, { provider: "oidc", sso: { ...configured, canDisablePassword: true } });
  const dialog = await openSso(page);
  await expect(dialog.getByLabel("启用密码登录", { exact: true })).toBeEnabled();
  await dialog.getByLabel("启用密码登录", { exact: true }).uncheck();
  await dialog.getByRole("button", { name: "保存 SSO", exact: true }).click();
  await expect(dialog.getByRole("status")).toHaveText("SSO 配置已保存");
  expect(model.ssoWrites).toEqual([{ passwordEnabled: false }]);
  expectOnlySsoWrites(model);
});

test("关闭密码登录不能同时变更 SSO 信任配置", async ({ page }) => {
  const model = await panel(page, { provider: "oidc", sso: { ...configured, canDisablePassword: true } });
  const dialog = await openSso(page);
  await dialog.getByLabel("启用密码登录", { exact: true }).uncheck();
  await dialog.getByLabel("Scope", { exact: true }).fill("openid profile");
  await dialog.getByRole("button", { name: "保存 SSO", exact: true }).click();
  await expect(dialog.getByRole("alert")).toContainText("先保存 SSO 配置");
  expect(model.ssoWrites).toEqual([]);
});

test("仅 SSO 模式不恢复密码且禁止关闭最后一种登录", async ({ page }) => {
  const model = await panel(page, { provider: "oidc", sso: { ...configured, passwordEnabled: false, canDisablePassword: true } });
  const dialog = await openSso(page);
  await expect(dialog.getByLabel("启用密码登录", { exact: true })).not.toBeChecked();
  await dialog.getByLabel("启用 SSO", { exact: true }).uncheck();
  await dialog.getByRole("button", { name: "保存 SSO", exact: true }).click();
  await expect(dialog.getByRole("alert")).toContainText("至少保留一种登录方式");
  expect(model.ssoWrites).toEqual([]);
  await dialog.getByLabel("启用 SSO", { exact: true }).check();
  await dialog.getByLabel("提供方名称", { exact: true }).fill("SSO only");
  await dialog.getByRole("button", { name: "保存 SSO", exact: true }).click();
  await expect(dialog.getByRole("status")).toHaveText("SSO 配置已保存");
  expect(model.ssoWrites).toEqual([{ providerName: "SSO only" }]);
  expect(model.sso.passwordEnabled).toBe(false);
  expectOnlySsoWrites(model);
});

test("普通用户不挂载 SSO 管理，默认时区通知保存和退出保持原行为", async ({ page }) => {
  const model = await panel(page, { manager: false, provider: "oidc", sso: configured });
  const settings = await openSettings(page);
  await expect(settings.getByRole("button", { name: "SSO 设置", exact: true })).toHaveCount(0);
  await expect(page.getByLabel("Client Secret", { exact: true })).toHaveCount(0);
  await expect(settings.getByLabel("定时签到时区")).toHaveValue("Asia/Shanghai");
  await expect(settings).toContainText("签到通知");
  await expect(settings).toContainText("凭证与续期");
  await expect(settings).toContainText("版本 sso-settings-test");
  await settings.getByLabel("定时签到时区").selectOption("UTC");
  await settings.getByRole("button", { name: "保存", exact: true }).click();
  await expect(settings).toHaveCount(0);
  expect(model.timezoneWrites).toEqual([{ timezone: "UTC" }]);
  expect(model.notificationWrites).toEqual([]);
  expect(model.ssoReads).toBe(0);
  expect(model.ssoWrites).toEqual([]);
  await openSettings(page);
  await settings.getByRole("button", { name: "退出登录", exact: true }).click();
  await expect(page.getByRole("heading", { name: "登录网关签到" })).toBeVisible();
  expect(model.logouts).toBe(1);
});

test("SSO 读取失败仅允许重试，权限消失后销毁未保存密钥", async ({ page }) => {
  await page.clock.install();
  const model = await panel(page, { sso: configured });
  model.failRead = true;
  const settings = await openSettings(page);
  await settings.getByRole("button", { name: "SSO 设置", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "SSO 设置", exact: true });
  await expect(dialog.getByRole("alert")).toContainText("SSO 配置读取失败");
  await expect(dialog.getByRole("button", { name: "保存 SSO", exact: true })).toBeDisabled();
  expect(model.ssoWrites).toEqual([]);
  model.failRead = false;
  await dialog.getByRole("button", { name: "重试读取", exact: true }).click();
  await dialog.getByLabel("Client Secret", { exact: true }).fill("synthetic-unsaved-secret");
  model.manager = false;
  await page.clock.fastForward(15001);
  await expect(dialog).toHaveCount(0);
  await expect(settings.getByRole("button", { name: "SSO 设置", exact: true })).toHaveCount(0);
  model.manager = true;
  await page.clock.fastForward(15001);
  await settings.getByRole("button", { name: "SSO 设置", exact: true }).click();
  await expect(dialog.getByLabel("Client Secret", { exact: true })).toHaveValue("");
  expect(model.ssoWrites).toEqual([]);
});
