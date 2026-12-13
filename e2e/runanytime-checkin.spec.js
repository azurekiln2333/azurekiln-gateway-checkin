import { test as base, expect } from "@playwright/test";
import { webcrypto } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createApp } from "../server/index.js";

// Built Vue → actual panel HTTP → Engine → New API → bounded proof worker.
// Only upstream responses and the helper's final result are synthetic. This is
// neither installed-extension nor live Cloudflare/cross-egress acceptance.
const test = base.extend({
  checkinApp: async ({}, use) => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "gc-runanytime-checkin-"));
    const model = {
      logins: 0, loginAttempts: [], checked: false, successfulCheckins: 0,
      checkinAttempts: [], calls: [], used: new Set(), proofs: new Map(), challenge: 0,
      saves: 0, logs: [],
    };
    const reply = (status, data, cookie) => new Response(JSON.stringify(data), { status,
      headers: { "Content-Type": "application/json", ...(cookie ? { "Set-Cookie": cookie } : {}) } });
    const app = createApp({
      config: { dataDir, webDir: path.resolve("web/dist"), adminPassword: "", secretKey: "", timezone: "UTC",
        renewAheadMinutes: 30, renewIntervalMinutes: 10, requestTimeoutMs: 5000 },
      log: Object.fromEntries(["log", "warn", "error"].map((level) => [level, (...items) => model.logs.push(items)])),
      fetchImpl: async (input, init = {}) => {
        const url = new URL(input);
        const method = init.method || "GET";
        const headers = new Headers(init.headers);
        const body = init.body ? JSON.parse(init.body) : {};
        model.calls.push({ url, method, headers, body });
        const answer = url.searchParams.get("turnstile") || "";
        if (url.pathname === "/api/status") return reply(200, { success: true, data: {
          system_name: "Runanytime synthetic", turnstile_check: true, turnstile_site_key: "synthetic-checkin-key",
          // Public mode matches the captured probe; the separate protected POST
          // policy below is synthetic, not a claim about live Cloudflare.
          pow_enabled: true, pow_mode: "replace", quota_per_unit: 500000,
        } });
        if (url.pathname === "/api/user/login/encryption-key") return reply(404, { success: false });
        if (url.pathname === "/api/user/login") {
          model.loginAttempts.push(answer || null);
          if (!answer || model.used.has(answer)) return reply(200, { success: false, message: "Turnstile required" });
          expect(body).toEqual({ username: "proof-user", password: "synthetic-proof-password" });
          model.used.add(answer);
          model.logins += 1;
          return reply(200, { success: true, data: { id: 73, username: "proof-user", quota: 1000000 } },
            `session=synthetic-proof-session-${model.logins}; Path=/; HttpOnly`);
        }
        const authed = headers.get("Cookie") === `session=synthetic-proof-session-${model.logins}`
          && headers.get("New-Api-User") === "73";
        if (!authed) return reply(401, { success: false, message: "session expired" });
        if (url.pathname === "/api/user/self") return reply(200, { success: true, data: { id: 73, username: "proof-user", quota: 1000000 } });
        if (url.pathname === "/api/user/pow/challenge") {
          expect(url.search).toBe("?action=checkin");
          const id = `synthetic-proof-challenge-${++model.challenge}`;
          const prefix = `synthetic-prefix-${model.challenge}-雪:`;
          model.proofs.set(id, { prefix, posts: 0 });
          return reply(200, { success: true, data: { challenge_id: id, prefix, difficulty: 8 } });
        }
        if (url.pathname === "/api/user/checkin" && method === "GET") return reply(200, { success: true, data: {
          enabled: true, stats: { checked_in_today: model.checked, records: [] },
        } });
        if (url.pathname === "/api/user/checkin" && method === "POST") {
          const challengeId = url.searchParams.get("pow_challenge");
          const proof = model.proofs.get(challengeId);
          expect(proof).toBeTruthy();
          expect(proof.posts).toBe(0);
          proof.posts += 1;
          const nonce = url.searchParams.get("pow_nonce");
          expect(nonce).toMatch(/^[0-9a-f]{8}$/);
          expect(await proofMatches(proof.prefix, nonce, 8)).toBe(true);
          expect(body).toEqual({});
          model.checkinAttempts.push({ challengeId, answer: answer || null, nonce });
          if (!answer || model.used.has(answer)) return reply(200, { success: false, message: "Turnstile token is empty or spent" });
          model.used.add(answer);
          model.successfulCheckins += 1;
          model.checked = true;
          return reply(200, { success: true, data: { quota_awarded: 125000 } });
        }
        return reply(404, { success: false, message: "not found" });
      },
    });
    const originalSave = app.store.save.bind(app.store);
    app.store.save = (...args) => { model.saves += 1; return originalSave(...args); };
    await new Promise((resolve) => app.server.listen(0, "127.0.0.1", resolve));
    await use({ app, model, url: `http://127.0.0.1:${app.server.address().port}`, resetSaveCount: () => { model.saves = 0; } });
    await new Promise((resolve) => app.server.close(resolve));
    await app.store.writing;
  },
});

async function proofMatches(prefix, nonce, difficulty) {
  const bytes = new Uint8Array(await webcrypto.subtle.digest(
    "SHA-256", new TextEncoder().encode(prefix + nonce),
  ));
  let remaining = difficulty;
  for (const byte of bytes) {
    if (remaining <= 0) return true;
    const bits = Math.min(remaining, 8);
    if ((byte & (0xff << (8 - bits))) !== 0) return false;
    remaining -= bits;
  }
  return remaining <= 0;
}

const postCalls = (f) => f.model.calls.filter(({ method, url }) => method === "POST" && url.pathname === "/api/user/checkin");
const snapshot = (f) => ({ live: structuredClone(f.app.store.state), disk: fs.readFileSync(f.app.store.file, "utf8") });
async function noTransient(page, f, ...answers) {
  const browser = await page.evaluate(() => JSON.stringify({ dom: document.documentElement.outerHTML,
    local: { ...localStorage }, session: { ...sessionStorage }, href: location.href }));
  const output = JSON.stringify(f.app.store.state) + fs.readFileSync(f.app.store.file, "utf8")
    + JSON.stringify(f.model.logs) + browser;
  for (const answer of answers) expect(output).not.toContain(answer);
  for (const [id, { prefix }] of f.model.proofs) { expect(output).not.toContain(id); expect(output).not.toContain(prefix); }
}
function unsaved(f, before) {
  expect(f.model.saves, "the real Store.save wrapper must never be called by a one-off operation").toBe(0);
  expect(snapshot(f)).toEqual(before);
  expect(f.app.store.accounts).toHaveLength(0);
  expect(f.app.engine.pending.size).toBe(0);
}
function observePosts(page, f) {
  const posts = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (request.method() === "POST" && url.origin === f.url && url.pathname.startsWith("/api/")) {
      posts.push({ path: url.pathname + url.search, body: request.postDataJSON() });
    }
  });
  return posts;
}
async function panelResult(page, f, endpoint, action) {
  const pending = page.waitForResponse((response) => response.url() === f.url + endpoint && response.request().method() === "POST");
  await action();
  const response = await pending;
  expect(response.status()).toBe(200);
  return response.json();
}
function challenge(result, ephemeral, kind) {
  const attention = ephemeral ? result : result.account;
  expect(attention).toMatchObject({ needTurnstile: true, turnstileKind: kind, needCode: false });
  if (ephemeral) expect(result.ok).toBe(false);
  else expect(attention.lastRun.result).toBe("attention");
  if (kind === "checkin") expect(attention.status).toMatchObject({ enabled: true, canCheckin: true, checkedIn: false });
}
function sameOperation(actual, initial, kind) {
  expect(actual).toEqual({ ...initial, kind, requestNonce: actual.requestNonce });
  expect(actual.requestNonce).not.toBe(initial.requestNonce);
}
function retainedSession(f, loginAnswer, checkinAnswers) {
  expect(f.model.loginAttempts).toEqual([null, loginAnswer]);
  expect(f.model.logins).toBe(1);
  expect(f.model.calls.filter(({ method, url }) => method === "POST" && url.pathname === "/api/user/auth/refresh")).toEqual([]);
  expect(postCalls(f).map(({ url }) => url.searchParams.get("turnstile"))).toEqual(checkinAnswers);
  expect(f.model.checkinAttempts.map(({ answer }) => answer)).toEqual(checkinAnswers);
  expect(f.model.challenge).toBe(checkinAnswers.length);
  const ids = [...f.model.proofs.keys()];
  expect(new Set(ids).size).toBe(checkinAnswers.length);
  expect(f.model.checkinAttempts.map(({ challengeId }) => challengeId)).toEqual(ids);
  expect([...f.model.proofs.values()].map(({ posts }) => posts)).toEqual(checkinAnswers.map(() => 1));
  for (const call of f.model.calls.filter(({ url }) => url.pathname === "/api/user/pow/challenge"
      || url.pathname === "/api/user/checkin" && url.searchParams.has("pow_nonce"))) {
    expect(call.headers.get("Cookie")).toBe("session=synthetic-proof-session-1");
    expect(call.headers.get("New-Api-User")).toBe("73");
  }
}
async function binding(page, kind) {
  await expect(page.getByRole("dialog", { name: "人机验证", exact: true })).toBeVisible();
  if (kind) await expect.poll(async () => {
    const request = JSON.parse(await page.locator("#gc-verification-request").textContent());
    return request.kind;
  }).toBe(kind);
  return JSON.parse(await page.locator("#gc-verification-request").textContent());
}
async function deliver(page, request, token) {
  expect(token).toMatch(/^[^\s\u0000-\u001f\u007f]{1,4096}$/);
  await page.evaluate(({ request, token }) => {
    window.postMessage({ channel: "gc-verification-result", request, token }, location.origin);
  }, { request, token });
}
async function ignoredResult(page, f, posts, request, token, pending) {
  const writes = posts.length;
  const upstream = f.model.calls.length;
  await deliver(page, request, token);
  // This read yields past the message task without changing panel/upstream
  // state or hiding an extra write behind an arbitrary sleep.
  await page.evaluate(() => fetch("/api/state").then((response) => response.json()));
  expect(posts).toHaveLength(writes);
  expect(f.model.calls).toHaveLength(upstream);
  if (pending) expect(await binding(page, pending.kind)).toEqual(pending);
  else await expect(page.locator("#gc-verification-request")).toHaveCount(0);
}
async function cancelHuman(page) {
  const dialog = page.getByRole("dialog", { name: "人机验证", exact: true });
  await dialog.getByRole("button", { name: "取消验证", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator("#gc-verification-request")).toHaveCount(0);
}
async function prepare(page, request, f, { ephemeral = false } = {}) {
  const created = await request.post(f.url + "/api/sites", { data: { gateway: "newapi", baseUrl: "https://runanytime.hxi.me" } });
  expect(created.ok()).toBeTruthy();
  const site = (await created.json()).site;
  let id;
  if (!ephemeral) {
    const saved = await request.post(f.url + "/api/accounts", { data: {
      siteId: site.id, username: "proof-user", password: "synthetic-proof-password", verify: false,
      label: "Runanytime B", schedule: { enabled: false },
    } });
    expect(saved.ok()).toBeTruthy();
    id = (await saved.json()).account.id;
  }
  const before = snapshot(f);
  await page.goto(f.url);
  let target;
  let start;
  if (ephemeral) {
    await page.locator("header.topbar").getByRole("button", { name: "添加账号", exact: true }).click();
    target = page.getByRole("dialog", { name: "添加账号", exact: true });
    await target.getByLabel("用户名", { exact: true }).fill("proof-user");
    await target.locator("#acc-pass").fill("synthetic-proof-password");
    await target.getByText("每天自动签到", { exact: true }).click();
    start = () => target.getByRole("button", { name: "签到一次，不保存", exact: true }).click();
  } else {
    target = page.getByRole("article").filter({ hasText: "Runanytime B" });
    start = () => target.getByRole("button", { name: "立即签到", exact: true }).click();
  }
  f.resetSaveCount();
  return {
    site, id, target, before, start,
    endpoint: ephemeral ? "/api/accounts/checkin-once" : `/api/accounts/${id}/checkin`,
    input: ephemeral ? { label: "", authMode: "password", schedule: { enabled: false, time: "08:05", jitter: 10 },
      siteId: site.id, username: "proof-user", password: "synthetic-proof-password" } : {},
    openDetail: async () => {
      await target.locator("h3").click();
      const detail = page.getByRole("dialog", { name: "Runanytime B", exact: true });
      await expect(detail).toBeVisible();
      return detail;
    },
  };
}

for (const mode of ["card", "detail", "ephemeral"]) {
  test(`Runanytime ${mode} keeps the login session for fresh protected-checkin B`, async ({ page, context, request, checkinApp: f }) => {
    const ephemeral = mode === "ephemeral";
    const setup = await prepare(page, request, f, { ephemeral });
    const { id, before, endpoint, input } = setup;
    let target = setup.target;
    const posts = observePosts(page, f); // Install before the initial UI action, not only its retry.
    const initial = await panelResult(page, f, endpoint, setup.start);
    challenge(initial, ephemeral, "login");
    const a = await binding(page, "login");
    expect(a).toEqual({ version: 1, panelOrigin: f.url, pageNonce: expect.stringMatching(/^[A-Za-z0-9_-]{22,64}$/),
      requestNonce: expect.stringMatching(/^[A-Za-z0-9_-]{22,64}$/),
      accountId: ephemeral ? expect.stringMatching(/^temporary_/) : id,
      action: ephemeral ? "checkin-once" : "checkin", kind: "login",
      siteOrigin: "https://runanytime.hxi.me", siteKey: "synthetic-checkin-key" });
    expect(f.model.loginAttempts).toEqual([null]);
    expect(f.model.logins).toBe(0);
    expect(f.model.challenge).toBe(0);
    expect(postCalls(f)).toHaveLength(0);
    const loginResult = await panelResult(page, f, endpoint, () => deliver(page, a, "synthetic-login-A"));
    challenge(loginResult, ephemeral, "checkin");
    let b = await binding(page, "checkin");
    sameOperation(b, a, "checkin");
    retainedSession(f, "synthetic-login-A", [null]);
    expect(f.model.successfulCheckins).toBe(0);
    const browserBinding = (await context.cookies(f.url)).find((cookie) => cookie.name === "gc_ephemeral")?.value;
    if (ephemeral) { expect(browserBinding).toBeTruthy(); unsaved(f, before); }
    const bodies = [{ ...input }, { ...input, turnstile: "synthetic-login-A" }];
    let checkinAnswers = [null, "synthetic-checkin-B"];
    if (mode === "detail") {
      const cancelled = b;
      await cancelHuman(page);
      await expect(target.getByRole("button", { name: "立即签到", exact: true })).toBeEnabled();
      await ignoredResult(page, f, posts, cancelled, "synthetic-detail-cancelled-B");
      // The actual prior check-in response supplied fresh status. Opening the
      // real h3 drawer must not start its stale-status watcher as action=status.
      target = await setup.openDetail();
      expect(posts).toEqual(bodies.map((body) => ({ path: endpoint, body })));
      const resume = target.getByRole("button", { name: "打开验证窗口并继续", exact: true });
      await expect(resume).toBeEnabled();
      const detailResult = await panelResult(page, f, endpoint, () => resume.click());
      challenge(detailResult, false, "checkin");
      b = await binding(page, "checkin");
      sameOperation(b, a, "checkin");
      expect(b.requestNonce).not.toBe(cancelled.requestNonce);
      bodies.push({ ...input });
      checkinAnswers = [null, null, "synthetic-checkin-B"];
      retainedSession(f, "synthetic-login-A", [null, null]);
      await ignoredResult(page, f, posts, cancelled, "synthetic-detail-cancelled-B", b);
    }
    await ignoredResult(page, f, posts, a, "synthetic-login-A", b);
    const completed = await panelResult(page, f, endpoint, () => deliver(page, b, "synthetic-checkin-B"));
    const view = ephemeral ? completed : completed.account;
    expect(view).toMatchObject({ needTurnstile: false, turnstileKind: null, status: { checkedIn: true, canCheckin: false } });
    if (ephemeral) expect(completed.ok).toBe(true);
    else expect(view.lastRun.result).toBe("success");
    await expect(page.getByRole("dialog", { name: "人机验证", exact: true })).toBeHidden();
    await expect(page.locator("#gc-verification-request")).toHaveCount(0);
    if (ephemeral) await expect(target).toContainText("临时签到成功（未保存任何内容）");
    else await expect(target.getByRole("button", { name: "已签到", exact: true })).toBeDisabled();
    bodies.push({ ...input, turnstile: "synthetic-checkin-B" });
    expect(posts).toEqual(bodies.map((body) => ({ path: endpoint, body })));
    retainedSession(f, "synthetic-login-A", checkinAnswers);
    expect(f.model.successfulCheckins).toBe(1);
    expect([...f.model.used]).toEqual(["synthetic-login-A", "synthetic-checkin-B"]);
    await ignoredResult(page, f, posts, b, "synthetic-checkin-B");
    await noTransient(page, f, "synthetic-login-A", "synthetic-checkin-B", "synthetic-detail-cancelled-B");
    expect(f.app.engine.pending.size).toBe(0);
    if (ephemeral) {
      unsaved(f, before);
      await expect(target.getByLabel("用户名", { exact: true })).toHaveValue("proof-user");
      await expect(target.locator("#acc-pass")).toHaveValue("synthetic-proof-password");
      expect((await context.cookies(f.url)).find((cookie) => cookie.name === "gc_ephemeral")?.value).toBe(browserBinding);
      // A completed one-off disposes this context, not a perpetual login grant.
      f.model.checked = false;
      const nextInitial = await panelResult(page, f, endpoint, setup.start);
      challenge(nextInitial, true, "login");
      const next = await binding(page, "login");
      sameOperation(next, a, "login");
      const nextResult = await panelResult(page, f, endpoint, () => deliver(page, next, "synthetic-next-login-D"));
      challenge(nextResult, true, "checkin");
      const nextCheckin = await binding(page, "checkin");
      sameOperation(nextCheckin, next, "checkin");
      await cancelHuman(page);
      bodies.push({ ...input }, { ...input, turnstile: "synthetic-next-login-D" });
      expect(posts).toEqual(bodies.map((body) => ({ path: endpoint, body })));
      expect(f.model.loginAttempts).toEqual([null, "synthetic-login-A", null, "synthetic-next-login-D"]);
      expect(f.model.logins).toBe(2);
      expect(postCalls(f).map(({ url }) => url.searchParams.get("turnstile"))).toEqual([null, "synthetic-checkin-B", null]);
      expect(f.model.challenge).toBe(3);
      expect([...f.model.proofs.values()].map(({ posts }) => posts)).toEqual([1, 1, 1]);
      expect(f.model.successfulCheckins).toBe(1);
      expect(f.model.calls.filter(({ method, url }) => method === "POST" && url.pathname === "/api/user/auth/refresh")).toEqual([]);
      expect((await context.cookies(f.url)).find((cookie) => cookie.name === "gc_ephemeral")?.value).toBe(browserBinding);
      unsaved(f, before);
      await noTransient(page, f, "synthetic-login-A", "synthetic-checkin-B", "synthetic-next-login-D");
    } else {
      expect(f.app.store.accounts).toHaveLength(1);
      expect(f.app.store.accounts[0].id).toBe(id);
    }
  });
}

for (const ephemeral of [false, true]) {
  test(`Runanytime ${ephemeral ? "ephemeral" : "saved"} cancels B and retries with fresh C without replaying A`, async ({ page, context, request, checkinApp: f }) => {
    const setup = await prepare(page, request, f, { ephemeral });
    const { id, target, before, endpoint, input } = setup;
    const posts = observePosts(page, f);
    challenge(await panelResult(page, f, endpoint, setup.start), ephemeral, "login");
    const a = await binding(page, "login");
    expect(a.action).toBe(ephemeral ? "checkin-once" : "checkin");
    expect(a.accountId).toEqual(ephemeral ? expect.stringMatching(/^temporary_/) : id);
    challenge(await panelResult(page, f, endpoint, () => deliver(page, a, "synthetic-cancel-login-A")), ephemeral, "checkin");
    const b = await binding(page, "checkin");
    sameOperation(b, a, "checkin");
    const browserBinding = (await context.cookies(f.url)).find((cookie) => cookie.name === "gc_ephemeral")?.value;
    if (ephemeral) { expect(browserBinding).toBeTruthy(); unsaved(f, before); }
    retainedSession(f, "synthetic-cancel-login-A", [null]);
    await cancelHuman(page);
    await ignoredResult(page, f, posts, b, "synthetic-cancelled-B");
    await ignoredResult(page, f, posts, a, "synthetic-cancel-login-A");
    expect(f.model.successfulCheckins).toBe(0);
    if (ephemeral) {
      await expect(target.getByLabel("用户名", { exact: true })).toHaveValue("proof-user");
      await expect(target.locator("#acc-pass")).toHaveValue("synthetic-proof-password");
      unsaved(f, before);
    }
    challenge(await panelResult(page, f, endpoint, setup.start), ephemeral, "checkin");
    const c = await binding(page, "checkin");
    sameOperation(c, a, "checkin");
    expect(c.requestNonce).not.toBe(b.requestNonce);
    retainedSession(f, "synthetic-cancel-login-A", [null, null]);
    await ignoredResult(page, f, posts, b, "synthetic-cancelled-B", c);
    const completed = await panelResult(page, f, endpoint, () => deliver(page, c, "synthetic-retry-checkin-C"));
    expect(ephemeral ? completed : completed.account).toMatchObject({ needTurnstile: false, turnstileKind: null,
      status: { checkedIn: true, canCheckin: false } });
    if (ephemeral) expect(completed.ok).toBe(true);
    else expect(completed.account.lastRun.result).toBe("success");
    await expect(page.getByRole("dialog", { name: "人机验证", exact: true })).toBeHidden();
    await expect(page.locator("#gc-verification-request")).toHaveCount(0);
    if (ephemeral) await expect(target).toContainText("临时签到成功（未保存任何内容）");
    else await expect(target.getByRole("button", { name: "已签到", exact: true })).toBeDisabled();
    expect(posts).toEqual([input, { ...input, turnstile: "synthetic-cancel-login-A" }, input,
      { ...input, turnstile: "synthetic-retry-checkin-C" }].map((body) => ({ path: endpoint, body })));
    retainedSession(f, "synthetic-cancel-login-A", [null, null, "synthetic-retry-checkin-C"]);
    expect(f.model.successfulCheckins).toBe(1);
    expect([...f.model.used]).toEqual(["synthetic-cancel-login-A", "synthetic-retry-checkin-C"]);
    await ignoredResult(page, f, posts, c, "synthetic-retry-checkin-C");
    await noTransient(page, f, "synthetic-cancel-login-A", "synthetic-cancelled-B", "synthetic-retry-checkin-C");
    if (ephemeral) {
      unsaved(f, before);
      expect((await context.cookies(f.url)).find((cookie) => cookie.name === "gc_ephemeral")?.value).toBe(browserBinding);
    } else {
      expect(f.app.engine.pending.size).toBe(0);
      expect(f.app.store.accounts).toHaveLength(1);
      expect(f.app.store.accounts[0].id).toBe(id);
    }
  });
}
