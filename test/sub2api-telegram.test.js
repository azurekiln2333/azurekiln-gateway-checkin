import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createApp } from "../server/index.js";
import { totp } from "../server/totp.js";

const quiet = { log() {}, warn() {}, error() {} };
const SUB2_URL = "https://chatflows.example.invalid";
const NEWAPI_URL = "https://newapi.example.invalid";
const BOT_ID = "8123456789";
const HASH_1 = "1111111111111111111111111111111111111111111111111111111111111111";
const HASH_2 = "2222222222222222222222222222222222222222222222222222222222222222";
const TOTP_SEED = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";

function json(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function textResponse(status, body, contentType = "text/plain; charset=utf-8") {
  return new Response(body, { status, headers: { "Content-Type": contentType } });
}

function makeTelegramResult(overrides = {}) {
  const payload = {
    id: 9001,
    first_name: "ChatflowUser",
    username: "cf_tg_user",
    auth_date: Math.floor(Date.now() / 1000) - 30,
    hash: HASH_1,
    ...overrides,
  };
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  return {
    payload,
    encoded,
    url: `${SUB2_URL}/robots.txt#tgAuthResult=${encoded}`,
  };
}

function makeUpstream(options = {}) {
  const state = {
    tgEnabled: options.tgEnabled ?? true,
    botUsername: options.botUsername ?? "chatuserfl_bot",
    embedValid: options.embedValid ?? true,
    robotsMode: options.robotsMode ?? "plain", // plain | html | 404 | error
    tgLoginStatus: options.tgLoginStatus ?? 200,
    tgLoginError: options.tgLoginError ?? "",
    require2fa: options.require2fa ?? false,
    refreshFails: options.refreshFails ?? false,
    access: "tg-access-initial-001",
    refresh: "tg-refresh-initial-001",
    loginBodies: [],
    calls: [],
    onMe: options.onMe || null,
    notifications: [],
  };

  const fetchImpl = async (input, init = {}) => {
    const url = new URL(typeof input === "string" ? input : input.url);
    const method = (init.method || "GET").toUpperCase();
    const body = init.body ? JSON.parse(init.body) : undefined;
    state.calls.push({ method, href: url.href, pathname: url.pathname, body });

    if (url.origin === "https://notify.example.invalid") {
      state.notifications.push(body);
      return json(200, { ok: true });
    }

    if (url.origin === "https://oauth.telegram.org") {
      if (url.pathname === `/embed/${state.botUsername}` && state.embedValid) {
        return textResponse(200, `<html><script>TWidgetLogin.init('widget_login', ${BOT_ID}, {});</script></html>`, "text/html");
      }
      return textResponse(200, "<html>Bot domain invalid</html>", "text/html");
    }

    if (url.origin === NEWAPI_URL) {
      if (url.pathname === "/api/status") {
        return json(200, { success: true, data: { system_name: "NewAPI", checkin_enabled: true } });
      }
      return json(404, { success: false });
    }

    if (url.origin === SUB2_URL) {
      if (method === "GET" && url.pathname === "/robots.txt") {
        if (state.robotsMode === "error") throw new Error("network down");
        if (state.robotsMode === "404") return textResponse(404, "not found", "text/plain");
        if (state.robotsMode === "html") return textResponse(200, "<html>SPA</html>", "text/html");
        return textResponse(200, "User-agent: *\nDisallow:\n", "text/plain; charset=utf-8");
      }
      if (method === "GET" && url.pathname === "/api/v1/settings/public") {
        return json(200, {
          code: 0,
          data: {
            site_name: "ChatflowsAI",
            turnstile_enabled: false,
            tg_login_enabled: state.tgEnabled,
            tg_bot_username: state.botUsername,
          },
        });
      }
      if (method === "POST" && url.pathname === "/api/v1/auth/telegram/login") {
        state.loginBodies.push(body);
        if (state.tgLoginStatus !== 200) {
          return json(state.tgLoginStatus, { code: state.tgLoginStatus, message: state.tgLoginError || "rejected" });
        }
        if (state.tgLoginError) {
          return json(401, { code: 401, message: state.tgLoginError });
        }
        if (state.require2fa) {
          return json(200, { code: 0, data: { requires_2fa: true, temp_token: "tg-temp-2fa-token", user_email_masked: "t***@example.test" } });
        }
        return json(200, {
          code: 0,
          data: {
            access_token: state.access,
            refresh_token: state.refresh,
            expires_in: 3600,
            user: { id: 707, username: "cf_tg_user", email: "tg@example.invalid" },
          },
        });
      }
      if (method === "POST" && url.pathname === "/api/v1/auth/login/2fa") {
        if (body.temp_token !== "tg-temp-2fa-token" || body.totp_code !== totp(TOTP_SEED)) {
          return json(400, { code: 400, message: "验证码错误" });
        }
        return json(200, {
          code: 0,
          data: {
            access_token: state.access,
            refresh_token: state.refresh,
            expires_in: 3600,
            user: { id: 707, username: "cf_tg_user", email: "tg@example.invalid" },
          },
        });
      }
      if (method === "POST" && url.pathname === "/api/v1/auth/refresh") {
        if (state.refreshFails || body.refresh_token !== state.refresh) {
          return json(401, { code: 401, message: "refresh token expired" });
        }
        state.access = `${state.access}-rot`;
        state.refresh = `${state.refresh}-rot`;
        return json(200, {
          code: 0,
          data: { access_token: state.access, refresh_token: state.refresh, expires_in: 3600 },
        });
      }
      if (method === "GET" && url.pathname === "/api/v1/auth/me") {
        if (new Headers(init.headers).get("authorization") !== `Bearer ${state.access}`) return json(401, { code: 401, message: "unauthorized" });
        if (state.onMe) state.onMe();
        return json(200, { code: 0, data: { id: 707, username: "cf_tg_user", email: "tg@example.invalid" } });
      }
      if (method === "GET" && url.pathname === "/api/checkin/status") {
        if (new Headers(init.headers).get("authorization") !== `Bearer ${state.access}`) return json(401, { code: 401, message: "unauthorized" });
        return json(200, {
          code: 0,
          data: {
            enabled: true, checked_in: false, can_checkin: true, balance: 88, reward_min: 5, reward_max: 20,
            user_id: 707, email: "tg@example.invalid",
          },
        });
      }
    }
    return json(404, { code: 404, message: "not found" });
  };

  return { fetchImpl, state };
}

async function startFixture(t, options = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "gc-tg-oauth-"));
  const upstream = makeUpstream(options);
  const app = createApp({
    config: {
      dataDir,
      webDir: path.join(dataDir, "web"),
      adminPassword: "",
      secretKey: "",
      timezone: "Asia/Shanghai",
      renewAheadMinutes: 30,
      renewIntervalMinutes: 600,
      requestTimeoutMs: 5000,
    },
    fetchImpl: upstream.fetchImpl,
    log: quiet,
  });
  await new Promise((resolve) => app.server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    await new Promise((resolve) => app.server.close(() => resolve()));
    await app.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const call = async (method, pathname, body) => {
    const response = await fetch(`${base}${pathname}`, {
      method,
      headers: body === undefined ? {} : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, data: text ? JSON.parse(text) : null, text };
  };

  const createdSite = await call("POST", "/api/sites", { gateway: "sub2api", baseUrl: SUB2_URL });
  assert.equal(createdSite.status, 200);
  return { app, dataDir, call, upstream, site: createdSite.data.site };
}

test("telegram-auth/start returns oauth.telegram.org link, prefers robots.txt, falls back cleanly, and writes nothing", async (t) => {
  const h = await startFixture(t);
  const beforeDisk = fs.readFileSync(h.app.store.file, "utf8");

  const started = await h.call("POST", `/api/sites/${h.site.id}/telegram-auth/start`, {});
  assert.equal(started.status, 200, started.text);
  assert.equal(started.data.botUsername, "chatuserfl_bot");
  assert.equal(started.data.returnTo, `${SUB2_URL}/robots.txt`);
  const authUrl = new URL(started.data.authUrl);
  assert.equal(authUrl.origin, "https://oauth.telegram.org");
  assert.equal(authUrl.pathname, "/auth");
  assert.equal(authUrl.searchParams.get("bot_id"), BOT_ID);
  assert.equal(authUrl.searchParams.get("origin"), SUB2_URL);
  assert.equal(authUrl.searchParams.get("return_to"), `${SUB2_URL}/robots.txt`);
  assert.equal(fs.readFileSync(h.app.store.file, "utf8"), beforeDisk, "start route is strictly read-only");
  assert.equal(h.app.store.state.activity.length, 0);

  // Fallback when robots.txt returns HTML or errors.
  for (const mode of ["html", "404", "error"]) {
    h.upstream.state.robotsMode = mode;
    const fallback = await h.call("POST", `/api/sites/${h.site.id}/telegram-auth/start`, {});
    assert.equal(fallback.status, 200);
    assert.equal(fallback.data.returnTo, `${SUB2_URL}/api/v1/settings/public`, `fallback for robots=${mode}`);
  }

  // Error cases: disabled site, missing bot id, unknown site, New API site.
  h.upstream.state.embedValid = false;
  const noBot = await h.call("POST", `/api/sites/${h.site.id}/telegram-auth/start`, {});
  assert.equal(noBot.status, 422);
  assert.equal(noBot.data.error.code, "TELEGRAM_UNAVAILABLE");

  h.upstream.state.tgEnabled = false;
  const disabled = await h.call("POST", `/api/sites/${h.site.id}/telegram-auth/start`, {});
  assert.equal(disabled.status, 422);
  assert.equal(disabled.data.error.code, "TELEGRAM_UNAVAILABLE");

  const missingSite = await h.call("POST", "/api/sites/site_missing/telegram-auth/start", {});
  assert.equal(missingSite.status, 404);

  const newapiSite = await h.call("POST", "/api/sites", { gateway: "newapi", baseUrl: NEWAPI_URL });
  assert.equal(newapiSite.status, 200);
  const wrongGw = await h.call("POST", `/api/sites/${newapiSite.data.site.id}/telegram-auth/start`, {});
  assert.equal(wrongGw.status, 400);
});

test("creating a Telegram account exchanges tokens, checkpoints before /auth/me, and persists source", async (t) => {
  let tokenOnDiskBeforeMe = false;
  const h = await startFixture(t, {
    onMe() {
      const disk = JSON.parse(fs.readFileSync(h.app.store.file, "utf8"));
      const acct = disk.accounts[0];
      tokenOnDiskBeforeMe = Boolean(acct?.secrets?.accessToken && acct?.secrets?.refreshToken && acct?.session?.source === "telegram");
    },
  });

  const tg = makeTelegramResult();
  const created = await h.call("POST", "/api/accounts", {
    siteId: h.site.id,
    authMode: "token",
    label: "Chatflows TG",
    telegramAuth: tg.url,
  });
  assert.equal(created.status, 200, created.text);
  assert.equal(created.data.verify.ok, true);
  assert.equal(created.data.account.session.source, "telegram");
  assert.equal(created.data.account.session.autoRenew, "refresh");
  assert.equal(created.data.account.has.accessToken, true);
  assert.equal(created.data.account.has.refreshToken, true);
  assert.equal(created.data.account.identity.email, "tg@example.invalid");
  assert.equal(tokenOnDiskBeforeMe, true, "tokens and source must be checkpointed before /api/v1/auth/me");
  assert.deepEqual(h.upstream.state.loginBodies[0], tg.payload);

  // Refresh rotation preserves session.source = "telegram".
  const refreshed = await h.call("POST", `/api/accounts/${created.data.account.id}/refresh`, {});
  assert.equal(refreshed.status, 200);
  assert.equal(refreshed.data.ok, true);
  assert.equal(refreshed.data.account.session.source, "telegram");

  // Permanent refresh failure produces Telegram-specific re-authorization attention.
  h.upstream.state.refreshFails = true;
  const died = await h.call("POST", `/api/accounts/${created.data.account.id}/refresh`, {});
  assert.equal(died.status, 200);
  assert.equal(died.data.ok, false);
  assert.match(died.data.account.attention, /Telegram 授权已失效且无法续期/);
  assert.equal(died.data.account.session.source, "telegram");
});

test("editing re-authorizes with a new Telegram result and invalid edits leave state untouched", async (t) => {
  const h = await startFixture(t);
  const first = makeTelegramResult({ hash: HASH_1 });
  const created = await h.call("POST", "/api/accounts", {
    siteId: h.site.id,
    authMode: "token",
    label: "主号",
    telegramAuth: first.url,
  });
  assert.equal(created.status, 200);
  const id = created.data.account.id;
  const beforeDisk = fs.readFileSync(h.app.store.file, "utf8");

  // Expired / malformed edit returns 400 and touches neither memory nor disk.
  const expired = makeTelegramResult({ auth_date: Math.floor(Date.now() / 1000) - 30 * 3600 });
  const badExpired = await h.call("PUT", `/api/accounts/${id}`, { authMode: "token", telegramAuth: expired.url });
  assert.equal(badExpired.status, 400);
  assert.match(badExpired.data.error.message, /过期/);
  assert.equal(fs.readFileSync(h.app.store.file, "utf8"), beforeDisk);
  assert.equal(h.app.store.secrets(h.app.store.account(id)).accessToken, "tg-access-initial-001");

  // Valid re-authorization replaces both tokens.
  h.upstream.state.access = "tg-access-reauth-002";
  h.upstream.state.refresh = "tg-refresh-reauth-002";
  const second = makeTelegramResult({ hash: HASH_2 });
  const updated = await h.call("PUT", `/api/accounts/${id}`, { authMode: "token", telegramAuth: second.encoded });
  assert.equal(updated.status, 200, updated.text);
  assert.equal(updated.data.verify.ok, true);
  assert.equal(updated.data.account.session.source, "telegram");
  assert.equal(h.app.store.secrets(h.app.store.account(id)).accessToken, "tg-access-reauth-002");
  assert.equal(h.app.store.secrets(h.app.store.account(id)).refreshToken, "tg-refresh-reauth-002");
});

test("Telegram login with 2FA reuses the pending-code flow and keeps source=telegram", async (t) => {
  const h = await startFixture(t, { require2fa: true });
  const tg = makeTelegramResult();
  const created = await h.call("POST", "/api/accounts", {
    siteId: h.site.id,
    authMode: "token",
    label: "2FA TG",
    telegramAuth: JSON.stringify(tg.payload),
  });
  assert.equal(created.status, 200);
  assert.equal(created.data.verify.ok, false);
  assert.equal(created.data.verify.needCode, true);

  const completed = await h.call("POST", `/api/accounts/${created.data.account.id}/login`, { code: totp(TOTP_SEED) });
  assert.equal(completed.status, 200);
  assert.equal(completed.data.ok, true);
  assert.equal(completed.data.account.session.source, "telegram");
  assert.equal(completed.data.account.has.accessToken, true);
});

test("all PRD requirement 8 rejection cases return 400 and mutate nothing", async (t) => {
  const h = await startFixture(t);
  const newapiSite = await h.call("POST", "/api/sites", { gateway: "newapi", baseUrl: NEWAPI_URL });
  assert.equal(newapiSite.status, 200);
  const tg = makeTelegramResult();
  const beforeDisk = fs.readFileSync(h.app.store.file, "utf8");

  const rejections = [
    ["POST", "/api/accounts", { siteId: newapiSite.data.site.id, authMode: "token", userId: "7", telegramAuth: tg.url }],
    ["POST", "/api/accounts", { siteId: h.site.id, authMode: "password", username: "a@b.c", password: "p", telegramAuth: tg.url }],
    ["POST", "/api/accounts", { siteId: h.site.id, authMode: "token", accessToken: "manual-at", telegramAuth: tg.url }],
    ["POST", "/api/accounts", { siteId: h.site.id, authMode: "token", refreshToken: "manual-rt", telegramAuth: tg.url }],
    ["POST", "/api/accounts", { siteId: h.site.id, authMode: "token", telegramAuth: tg.url, verify: false }],
    ["POST", "/api/accounts/preview", { siteId: h.site.id, authMode: "token", telegramAuth: tg.url }],
    ["POST", "/api/accounts/checkin-once", { siteId: h.site.id, authMode: "token", telegramAuth: tg.url }],
    ["POST", "/api/import", {
      telegramAuth: tg.url,
      file: JSON.stringify({ format: "gateway-checkin-accounts", version: 2, accounts: [] }),
    }],
    ["POST", "/api/import", {
      file: JSON.stringify({
        format: "gateway-checkin-accounts",
        version: 2,
        accounts: [{ provider: "chatflows", site: SUB2_URL, id: "1", auth_mode: "token", token: "x", telegramAuth: tg.url }],
      }),
    }],
  ];

  for (const [method, pathname, body] of rejections) {
    const res = await h.call(method, pathname, body);
    assert.equal(res.status, 400, `${method} ${pathname} should return 400, got ${res.status}: ${res.text}`);
  }
  assert.equal(h.app.store.accounts.length, 0);
  assert.equal(fs.readFileSync(h.app.store.file, "utf8"), beforeDisk);
});

test("secret boundaries: raw input, hash and encoded payload never leak anywhere even when echoed by upstream", async (t) => {
  const tg = makeTelegramResult({ hash: HASH_1 });
  const echoed = `rejected: ${tg.url} hash=${HASH_1} body=${JSON.stringify(tg.payload)}`;
  const h = await startFixture(t, { tgLoginError: echoed });

  await h.call("PUT", "/api/notifications", {
    channels: { webhook: { enabled: true, url: "https://notify.example.invalid/hook" } },
    events: { failure: true, attention: true, dailySummary: false, summaryTime: "20:00" },
  });

  const created = await h.call("POST", "/api/accounts", {
    siteId: h.site.id,
    authMode: "token",
    label: "Leak Guard",
    telegramAuth: tg.url,
  });
  assert.equal(created.status, 200);
  assert.equal(created.data.verify.ok, false);
  await h.app.notifications.queue;

  const stateRes = await h.call("GET", "/api/state");
  const disk = fs.readFileSync(h.app.store.file, "utf8");
  const surfaces = {
    createResponse: created.text,
    stateResponse: stateRes.text,
    disk,
    notifications: JSON.stringify(h.upstream.state.notifications),
  };

  for (const [name, content] of Object.entries(surfaces)) {
    assert.equal(content.includes(tg.url), false, `${name} must not contain raw url`);
    assert.equal(content.includes(tg.encoded), false, `${name} must not contain encoded tgAuthResult`);
    assert.equal(content.includes(HASH_1), false, `${name} must not contain Telegram hash`);
    assert.equal(content.includes(JSON.stringify(tg.payload)), false, `${name} must not contain decoded payload`);
  }
});

test("upstream 404/405 and 500 map to clear attention and transient errors", async (t) => {
  const h = await startFixture(t, { tgLoginStatus: 404 });
  const tg = makeTelegramResult();
  const missing = await h.call("POST", "/api/accounts", {
    siteId: h.site.id,
    authMode: "token",
    label: "No TG Route",
    telegramAuth: tg.url,
  });
  assert.equal(missing.status, 200);
  assert.equal(missing.data.verify.ok, false);
  assert.match(missing.data.account.attention, /站点没有 Telegram 登录接口/);

  h.upstream.state.tgLoginStatus = 502;
  h.upstream.state.tgLoginError = "bad gateway";
  const transient = await h.call("PUT", `/api/accounts/${missing.data.account.id}`, {
    authMode: "token",
    telegramAuth: tg.url,
  });
  assert.equal(transient.status, 200);
  assert.equal(transient.data.verify.ok, false);
  assert.equal(transient.data.account.attention, null, "transient 5xx does not set permanent attention");
});
