import { test as base, expect } from "@playwright/test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createApp } from "../../server/index.js";

// Real panel HTTP/routes/Store/Engine/adapters and built Vue UI. Only upstream
// responses and the extension's final postMessage are synthetic; no real widget
// acceptance or installed-extension coverage is claimed by these tests.
const test = base.extend({
  verificationApp: async ({}, use) => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "gc-verification-panel-"));
    const model = { protectLogin: true, protectFactor: false, require2fa: false, checked: false,
      logins: 0, loginAttempts: 0, factors: 0, checkins: 0, statusCalls: 0,
      used: new Set(), cookies: new Set(), pending: new Set() };
    const user = { id: 7, username: "alice", email: "alice@example.invalid", quota: 1000000 };
    const reply = (status, data, cookie) => new Response(JSON.stringify(data), { status,
      headers: { "Content-Type": "application/json", ...(cookie ? { "Set-Cookie": cookie } : {}) } });
    const issue = () => {
      const cookie = `session-${model.cookies.size + 1}`;
      model.cookies.add(cookie);
      return reply(200, { success: true, data: user }, `session=${cookie}; Path=/; HttpOnly; Max-Age=3600`);
    };
    const app = createApp({
      config: { dataDir, webDir: path.resolve("web/dist"), adminPassword: "", secretKey: "", timezone: "Asia/Shanghai",
        renewAheadMinutes: 30, renewIntervalMinutes: 10, requestTimeoutMs: 5000 },
      log: { log() {}, warn() {}, error() {} },
      fetchImpl: async (input, init = {}) => {
        const url = new URL(input);
        const route = `${init.method || "GET"} ${url.pathname}`;
        const headers = new Headers(init.headers);
        const body = init.body ? JSON.parse(init.body) : {};
        const answer = url.searchParams.get("turnstile") || "";
        const acceptAnswer = () => {
          if (!answer || model.used.has(answer)) return false;
          model.used.add(answer);
          return true;
        };
        if (route === "GET /api/status") return reply(200, { success: true, data: {
          system_name: "验证测试站", turnstile_check: true, turnstile_site_key: "synthetic-public-key", quota_per_unit: 500000,
        } });
        if (route === "GET /api/user/login/encryption-key") return reply(404, { success: false, message: "not found" });
        if (route === "POST /api/user/login") {
          model.loginAttempts += 1;
          if (model.protectLogin && !acceptAnswer()) return reply(200, { success: false, message: "Turnstile token is empty or spent" });
          if (body.username !== "alice" || body.password !== "verification-password") return reply(200, { success: false, message: "incorrect credentials" });
          model.logins += 1;
          if (model.require2fa) {
            const flow = `flow-${model.logins}`;
            model.pending.add(flow);
            return reply(200, { success: true, data: { require_verification: true, flow_token: flow,
              methods: [{ method: "2fa", available: true }] } });
          }
          return issue();
        }
        if (route === "POST /api/user/login/verify") {
          if (model.protectFactor && !acceptAnswer()) return reply(200, { success: false, message: "Turnstile verification required" });
          if (!model.pending.has(body.flow_token) || body.code !== "ABCD-EF12") return reply(200, { success: false, message: "invalid recovery code" });
          model.pending.delete(body.flow_token);
          model.factors += 1;
          return issue();
        }
        const cookie = headers.get("cookie") || "";
        const authed = [...model.cookies].some((value) => cookie.includes(`session=${value}`));
        if (!authed) return reply(401, { success: false, message: "not logged in" });
        if (route === "GET /api/user/self") return reply(200, { success: true, data: user });
        if (route === "GET /api/user/checkin") {
          model.statusCalls += 1;
          return reply(200, { success: true, data: {
            enabled: true, min_quota: 0, max_quota: 0, stats: { checked_in_today: model.checked, records: [] },
          } });
        }
        if (route === "POST /api/user/checkin") {
          model.checkins += 1;
          model.checked = true;
          return reply(200, { success: true, data: { quota_awarded: 0, checkin_date: "2026-12-08" } });
        }
        return reply(404, { success: false, message: "not found" });
      },
    });
    await new Promise((resolve) => app.server.listen(0, "127.0.0.1", resolve));
    await use({ app, model, url: `http://127.0.0.1:${app.server.address().port}` });
    await new Promise((resolve) => app.server.close(resolve));
    await app.store.writing;
  },
});

async function openForm(page, fixture) {
  await page.goto(fixture.url);
  await page.getByRole("button", { name: "添加站点", exact: true }).click();
  const site = page.getByRole("dialog", { name: "添加站点", exact: true });
  await site.getByRole("button", { name: /New API/ }).click();
  await site.getByLabel("站点地址").fill("https://runanytime.hxi.me");
  await site.getByRole("button", { name: "添加站点", exact: true }).click();
  await expect(site).toBeHidden();
  const form = page.getByRole("dialog", { name: "添加账号", exact: true });
  await form.getByLabel("用户名/邮箱", { exact: true }).fill("alice");
  await form.locator("#acc-pass").fill("verification-password");
  await form.getByLabel(/备注/).fill("保留的验证表单");
  await form.getByText("每天自动签到", { exact: true }).click();
  return form;
}

async function complete(page, token, { forged = false } = {}) {
  // Synthetic answers must obey the real controller's token byte contract.
  expect(token).toMatch(/^[^\s\u0000-\u001f\u007f]{1,4096}$/);
  await expect(page.getByRole("dialog", { name: "人机验证", exact: true })).toBeVisible();
  const request = await page.locator("#gc-verification-request").textContent();
  await page.evaluate(({ request, token, forged }) => {
    const binding = JSON.parse(request);
    if (forged) binding.accountId = "another-account";
    window.postMessage({ channel: "gc-verification-result", request: binding, token }, location.origin);
  }, { request, token, forged });
  return JSON.parse(request);
}

function expectNoTransient(fixture, ...tokens) {
  const output = JSON.stringify(fixture.app.store.state) + fs.readFileSync(fixture.app.store.file, "utf8");
  for (const token of tokens) expect(output).not.toContain(token);
}

test("save continuation keeps its first ID, ignores a forged binding and never creates twice", async ({ page, verificationApp: f }) => {
  const form = await openForm(page, f);
  await form.getByRole("button", { name: "保存", exact: true }).click();
  const request = await complete(page, "save-answer", { forged: true });
  expect(request.action).toBe("save");
  expect(f.app.store.accounts).toHaveLength(1);
  const id = f.app.store.accounts[0].id;
  expect(request.accountId).toBe(id);
  await expect(page.getByRole("dialog", { name: "人机验证", exact: true })).toBeVisible();
  await complete(page, "save-answer");
  await expect(page.getByRole("dialog", { name: "编辑账号", exact: true })).toBeHidden();
  await expect(page.getByRole("article").filter({ hasText: "保留的验证表单" })).toBeVisible();
  expect(f.app.store.accounts).toHaveLength(1);
  expect(f.app.store.accounts[0].id).toBe(id);
  expect(f.model.logins).toBe(1);
  await expect(page.locator("#gc-verification-request")).toHaveCount(0);
  expectNoTransient(f, "save-answer");
});

// The one-off endpoints still support existing API clients. They no longer have
// buttons in the account editor, so exercise their public HTTP contract here.
async function oneOff(page, fixture, action, extra = {}) {
  const response = await page.request.post(`${fixture.url}/api/accounts/${action}`, { data: {
    siteId: fixture.app.store.sites[0].id, username: "alice", password: "verification-password",
    authMode: "password", schedule: { enabled: false }, ...extra,
  } });
  expect(response.ok()).toBeTruthy();
  return response.json();
}

for (const action of ["preview", "checkin-once"]) {
  test(`${action} resumes without writing an account`, async ({ page, verificationApp: f }) => {
    const form = await openForm(page, f);
    const before = fs.readFileSync(f.app.store.file, "utf8");
    expect(await oneOff(page, f, action)).toMatchObject({ ok: false, needTurnstile: true });
    expect(await oneOff(page, f, action, { turnstile: `${action}-answer` })).toMatchObject({ ok: true });
    expect(f.model.logins).toBe(1);
    expect(f.model.checkins).toBe(action === "preview" ? 0 : 1);
    expect(f.app.store.accounts).toHaveLength(0);
    expect(f.app.engine.pending.size).toBe(0);
    expect(fs.readFileSync(f.app.store.file, "utf8")).toBe(before);
    await expect(form.getByLabel("用户名/邮箱", { exact: true })).toHaveValue("alice");
    await expect(form.locator("#acc-pass")).toHaveValue("verification-password");
  });
}

test("cancel preserves the form and retry verifies the first saved account", async ({ page, verificationApp: f }) => {
  const form = await openForm(page, f);
  await form.getByRole("button", { name: "保存", exact: true }).click();
  const verification = page.getByRole("dialog", { name: "人机验证", exact: true });
  await verification.getByRole("button", { name: "取消验证", exact: true }).click();
  await expect(verification).toBeHidden();
  const editor = page.getByRole("dialog", { name: "编辑账号", exact: true });
  const savedId = f.app.store.accounts[0].id;
  await expect(page.locator("#gc-verification-request")).toHaveCount(0);
  await expect(editor.locator("#acc-pass")).toHaveValue("verification-password");
  expect(f.model.logins).toBe(0);
  await editor.getByRole("button", { name: "保存", exact: true }).click();
  await complete(page, "after-cancel-answer");
  await expect(editor).toBeHidden();
  expect(f.app.store.accounts.map((account) => account.id)).toEqual([savedId]);
  expect(f.model.logins).toBe(1);
});
test("saved check-in continues after login verification and recovery code without another password login", async ({ page, verificationApp: f }) => {
  const form = await openForm(page, f);
  await form.getByRole("button", { name: "保存", exact: true }).click();
  await page.getByRole("dialog", { name: "人机验证", exact: true }).getByRole("button", { name: "取消验证", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "编辑账号", exact: true })).toContainText("已取消人机验证");
  await page.getByRole("dialog", { name: "编辑账号", exact: true }).getByRole("button", { name: "取消", exact: true }).click();
  f.model.require2fa = true;
  const card = page.getByRole("article").filter({ hasText: "保留的验证表单" });
  await card.getByRole("button", { name: "立即签到", exact: true }).click();
  const binding = await complete(page, "login-for-checkin-A");
  expect(binding.action).toBe("checkin");
  const code = page.getByRole("dialog", { name: "两步验证", exact: true });
  await expect(page.getByRole("dialog", { name: "人机验证", exact: true })).toBeHidden();
  await expect(code).toBeVisible();
  await expect(code.locator(".code-input")).toBeVisible();
  await code.locator(".code-input").fill("ABCD-EF12");
  await code.getByRole("button", { name: "验证", exact: true }).click();
  await expect(code).toBeHidden();
  await expect(card).toContainText("今日已签");
  expect(f.model.logins).toBe(1);
  expect(f.model.factors).toBe(1);
  expect(f.model.checkins).toBe(1);
  expectNoTransient(f, "login-for-checkin-A", "ABCD-EF12");
});

test("unsaved factor asks for a fresh answer B, retains its pending session and never replays A", async ({ page, verificationApp: f }) => {
  f.model.require2fa = true;
  f.model.protectFactor = true;
  await openForm(page, f);
  const submit = (extra) => oneOff(page, f, "checkin-once", extra);
  expect(await submit({ turnstile: "unsaved-login-A" })).toMatchObject({ needCode: true });
  expect(await submit({ code: "ABCD-EF12" })).toMatchObject({ needTurnstile: true });
  expect(await submit({ code: "ABCD-EF12", turnstile: "unsaved-factor-B" })).toMatchObject({ ok: true });
  expectNoTransient(f, "unsaved-login-A", "unsaved-factor-B", "ABCD-EF12");
  expect([...f.model.used]).toEqual(["unsaved-login-A", "unsaved-factor-B"]);
  expect(f.model.logins).toBe(1);
  expect(f.model.factors).toBe(1);
  expect(f.model.checkins).toBe(1);
  expect(f.app.store.accounts).toHaveLength(0);
  expect(f.app.engine.pending.size).toBe(0);
});

for (const [action, recovery] of [["status", false], ["status", true], ["refresh", false], ["refresh", true]]) {
  test(`saved ${action} resumes its original action after verification${recovery ? " and recovery" : ""} without another login or check-in`, async ({ page, verificationApp: f }) => {
    const form = await openForm(page, f);
    await form.getByRole("button", { name: "保存", exact: true }).click();
    const human = page.getByRole("dialog", { name: "人机验证", exact: true });
    await expect(human).toBeVisible();
    const id = f.app.store.accounts[0].id;
    await human.getByRole("button", { name: "取消验证", exact: true }).click();
    await expect(human).toBeHidden();
    const editor = page.getByRole("dialog", { name: "编辑账号", exact: true });
    await expect(editor).toContainText("已取消人机验证");
    await editor.getByRole("button", { name: "取消", exact: true }).click();
    await expect(editor).toBeHidden();

    // This conventional-cookie fixture renews by password login. The panel's
    // refresh intent must survive both that fallback and optional 2FA.
    f.model.require2fa = recovery;
    f.model.protectFactor = recovery;
    const loginAttempts = f.model.loginAttempts;
    const statusCalls = f.model.statusCalls;
    const answerA = `${action}-login-A`;
    const answerB = `${action}-factor-B`;
    const actionRoot = `${f.url}/api/accounts/${id}/`;
    const panelWrites = [];
    const observe = (outgoing) => {
      if (outgoing.method() === "POST" && outgoing.url().startsWith(actionRoot)) {
        panelWrites.push({ action: outgoing.url().slice(actionRoot.length), body: outgoing.postDataJSON() });
      }
    };
    page.on("request", observe);
    try {
      const card = page.getByRole("article").filter({ hasText: "保留的验证表单" });
      if (action === "status") await card.getByRole("button", { name: "刷新状态", exact: true }).click();
      else {
        await card.getByRole("button", { name: "更多操作", exact: true }).click();
        await card.getByRole("menuitem", { name: "立即续期", exact: true }).click();
      }
      // Status must return to the real status route after authentication. A
      // completed renewal must stop, not force a second password/factor flow.
      const finalAction = action === "status" ? "status" : recovery ? "login" : "refresh";
      const completed = () => page.waitForResponse(async (incoming) => incoming.request().method() === "POST"
        && incoming.url() === actionRoot + finalAction && (await incoming.json()).ok === true);
      let first;
      let response;
      const code = page.getByRole("dialog", { name: "两步验证", exact: true });
      if (recovery) {
        first = await complete(page, answerA);
        await expect(human).toBeHidden();
        await expect(code).toBeVisible();
        await expect(code.locator(".code-input")).toBeVisible();
        await code.locator(".code-input").fill("ABCD-EF12");
        await code.getByRole("button", { name: "验证", exact: true }).click();
        await expect(human).toBeVisible();
        const [finished, second] = await Promise.all([completed(), complete(page, answerB)]);
        response = finished;
        expect(second).toMatchObject({ accountId: id, action, kind: "login" });
        expect(second.requestNonce).not.toBe(first.requestNonce);
      } else {
        [response, first] = await Promise.all([completed(), complete(page, answerA)]);
      }
      expect(first).toMatchObject({ accountId: id, action, kind: "login" });
      expect(response.status()).toBe(200);
      const result = await response.json();
      expect(result.account).toMatchObject({ id, attention: null, needCode: false, needTurnstile: false });
      await expect(code).toBeHidden();
      await expect(human).toBeHidden();
      await expect(page.locator("#gc-verification-request")).toHaveCount(0);
      await expect(card).toContainText("凭证有效");
      await expect(card).toContainText(action === "status" || recovery ? "可签到" : "待刷新");
      await expect(card).not.toContainText("需处理");
      await expect(card.getByRole("button", { name: "刷新状态", exact: true })).toBeEnabled();
      expect(panelWrites).toEqual([
        { action, body: {} },
        { action: action === "status" ? "login" : "refresh", body: { turnstile: answerA } },
        ...(recovery ? [
          { action: "login", body: { code: "ABCD-EF12" } },
          { action: "login", body: { code: "ABCD-EF12", turnstile: answerB } },
        ] : []),
        ...(action === "status" ? [{ action: "status", body: {} }] : []),
      ]);
      expect(f.model.loginAttempts).toBe(loginAttempts + 2);
      expect(f.model.logins).toBe(1);
      expect(f.model.factors).toBe(recovery ? 1 : 0);
      expect(f.model.statusCalls).toBe(statusCalls + (action === "status" ? 2 : recovery ? 1 : 0));
      expect(f.model.checkins).toBe(0);
      expect([...f.model.used]).toEqual(recovery ? [answerA, answerB] : [answerA]);
      expect(f.app.store.accounts).toHaveLength(1);
      expect(f.app.store.accounts[0].id).toBe(id);
      expect(f.app.engine.pending.size).toBe(0);
      for (const secret of [answerA, answerB, "ABCD-EF12"]) expect(JSON.stringify(result)).not.toContain(secret);
      expectNoTransient(f, answerA, answerB, "ABCD-EF12");
    } finally {
      page.off("request", observe);
    }
  });
}

for (const change of ["public identity", "deletion"]) {
  for (const dialogKind of ["recovery", "saved editor"]) {
    test(`${dialogKind} cancels a stale answer after another client's ${change} reaches the real poll`, async ({ page, request, verificationApp: f }) => {
      const form = await openForm(page, f);
      await form.getByRole("button", { name: "保存", exact: true }).click();
      const human = page.getByRole("dialog", { name: "人机验证", exact: true });
      await expect(human).toBeVisible();
      const savedId = f.app.store.accounts[0].id;
      let target = page.getByRole("dialog", { name: "编辑账号", exact: true });
      if (dialogKind === "recovery") {
        await human.getByRole("button", { name: "取消验证", exact: true }).click();
        await target.getByRole("button", { name: "取消", exact: true }).click();
        f.model.require2fa = true;
        f.model.protectFactor = true;
        await page.getByRole("article").filter({ hasText: "保留的验证表单" }).getByRole("button", { name: "立即签到", exact: true }).click();
        await complete(page, `bound-login-${change.replaceAll(" ", "-")}`);
        target = page.getByRole("dialog", { name: "两步验证", exact: true });
        await expect(human).toBeHidden();
        await expect(target).toBeVisible();
        await expect(target.locator(".code-input")).toBeVisible();
        await target.locator(".code-input").fill("ABCD-EF12");
        await target.getByRole("button", { name: "验证", exact: true }).click();
        await expect(human).toBeVisible();
      }
      const staleBinding = JSON.parse(await page.locator("#gc-verification-request").textContent());
      const panelWrites = [];
      const observe = (outgoing) => {
        if (outgoing.url().startsWith(f.url + "/api/accounts") && ["POST", "PUT"].includes(outgoing.method())) {
          panelWrites.push(`${outgoing.method()} ${new URL(outgoing.url()).pathname}`);
        }
      };
      page.on("request", observe);
      try {
        // A separate API client mutates the real server. Do not replace frontend
        // state or call refresh directly: wait for its actual GET /api/state poll.
        const polled = page.waitForResponse(async (response) => {
          if (response.request().method() !== "GET" || response.url() !== f.url + "/api/state") return false;
          const data = await response.json();
          const account = data.accounts?.find((value) => value.id === savedId);
          return change === "deletion" ? !account : account?.username === "other-client" && account.authMode === "token";
        }, { timeout: 25000 });
        const updated = change === "deletion"
          ? await request.delete(`${f.url}/api/accounts/${savedId}`)
          : await request.put(`${f.url}/api/accounts/${savedId}`, { data: {
            username: "other-client", authMode: "token", userId: "8", accessToken: "other-client-access", verify: false,
          } });
        expect(updated.ok()).toBeTruthy();
        await polled;
        await expect(human).toBeHidden();
        await expect(page.locator("#gc-verification-request")).toHaveCount(0);
        await expect(target).toBeVisible();
        await expect(target).toContainText("账号信息或站点已改变");
        if (dialogKind === "saved editor") {
          await expect(target.getByLabel("用户名/邮箱", { exact: true })).toHaveValue("alice");
          await expect(target.locator("#acc-pass")).toHaveValue("verification-password");
        }
        const loginAttempts = f.model.loginAttempts;
        const factors = f.model.factors;
        await page.evaluate(({ binding, token }) => {
          window.postMessage({ channel: "gc-verification-result", request: binding, token }, location.origin);
        }, { binding: staleBinding, token: "stale-bound-answer-B" });
        // Exercise the old dialog's ordinary Enter path as well as the delayed
        // answer: neither may revive the invalidated identity.
        await target.locator(dialogKind === "recovery" ? ".code-input" : "#acc-user").press("Enter");
        await expect(target.getByRole("button", { name: dialogKind === "recovery" ? "验证" : "保存", exact: true })).toBeDisabled();
        expect(panelWrites).toEqual([]);
        expect(f.model.loginAttempts).toBe(loginAttempts);
        expect(f.model.factors).toBe(factors);
        expect(f.model.used.has("stale-bound-answer-B")).toBe(false);
        if (change === "deletion") expect(f.app.store.account(savedId)).toBeNull();
        else {
          expect(f.app.store.account(savedId).username).toBe("other-client");
          expect(f.app.store.account(savedId).authMode).toBe("token");
        }
        expectNoTransient(f, "stale-bound-answer-B");
      } finally {
        page.off("request", observe);
      }
    });
  }
}
