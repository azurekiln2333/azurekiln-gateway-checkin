import { test } from "node:test";
import assert from "node:assert/strict";
import { SecretScope, protectFetch, requestJson, cleanMessage } from "../server/http.js";
import { SecretBox } from "../server/crypto.js";
import { Store } from "../server/store.js";
import { Engine } from "../server/engine.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

test("SecretScope masks short, Unicode and rotated values without changing protocol words", () => {
  const scope = new SecretScope();
  const oldAccess = "old-a7";
  const newAccess = "next-b8";
  const password = "汉字口令!";
  const code = "123456";
  scope.remember(oldAccess, password, code, newAccess);
  scope.rememberFields({ message: "Turnstile verification failed for " + password + "; token=" + oldAccess });
  const displayed = scope.safeMessage("站点 Turnstile verification failed for " + password + "; old=" + oldAccess + "; new=" + newAccess + "; code=" + code);
  assert.ok(!displayed.includes(oldAccess));
  assert.ok(!displayed.includes(newAccess));
  assert.ok(!displayed.includes(password));
  assert.ok(!displayed.includes(code));
  assert.match(displayed, /Turnstile/);

  const nested = scope.safeValue({
    message: displayed,
    status: { reason: "already checked in: " + newAccess },
    history: [{ message: "密码 " + password }],
  });
  assert.ok(!JSON.stringify(nested).includes(newAccess));
  assert.ok(!JSON.stringify(nested).includes(password));
});

test("SecretScope masks a secret fragment that a diagnostic truncation would expose", () => {
  const scope = new SecretScope();
  const secret = "短秘密-非ASCII口令";
  const raw = "x".repeat(193) + secret + " 后续原因";
  scope.remember(secret);
  scope.rememberFields({ error: raw });
  for (const message of [raw.slice(0, 200), cleanMessage(raw), cleanMessage(raw.slice(0, 200))]) {
    const safe = scope.safeMessage(message);
    assert.ok(!safe.includes(secret));
    assert.ok(!safe.includes(secret.slice(0, 4)));
  }
});

test("protectFetch records auth headers, request secrets, Set-Cookie and response diagnostics", async () => {
  const scope = new SecretScope();
  const calls = [];
  const rawFetch = async (url, init) => {
    calls.push({ url, init });
    const headers = new Headers({ "Content-Type": "application/json", "Set-Cookie": "session=rotated-short; Path=/" });
    return new Response(JSON.stringify({ success: false, message: "rejected header-token-2; contact support", data: { token: "response-token-7" } }), { status: 400, headers });
  };
  const fetch = protectFetch(rawFetch, () => scope);
  const response = await requestJson("https://upstream.invalid/login?turnstile=one-shot-3", {
    method: "POST", fetchImpl: fetch,
    headers: { Authorization: "Bearer header-token-2", Cookie: "old=old-cookie-1" },
    body: { password: "密码-2", code: "654321" },
  });
  const data = response.data;
  const rendered = scope.safeValue({ data, headers: calls[0].init.headers });
  const text = JSON.stringify(rendered);
  for (const value of ["one-shot-3", "header-token-2", "old-cookie-1", "密码-2", "654321", "rotated-short", "response-token-7"]) {
    assert.ok(!text.includes(value), value);
  }
  assert.equal(data.message, "rejected header-token-2; contact support", "protocol data remains available to the adapter");
  assert.match(rendered.data.message, /contact support/);
});

test("requestJson redacts bare response authorization tokens while retaining diagnostics", async () => {
  const scope = new SecretScope();
  const fetch = protectFetch(async () => new Response(JSON.stringify({ message: "rejected issued-short" }), {
    status: 400, headers: { "Content-Type": "application/json", Authorization: "Bearer issued-short" },
  }), () => scope);
  const response = await requestJson("https://upstream.invalid/auth", { fetchImpl: fetch });
  const rendered = scope.safeMessage(response.data.message);
  assert.match(rendered, /rejected/);
  assert.ok(!rendered.includes("issued-short"));
});


test("session identifiers are sealed and legacy plaintext layout is migrated on persist", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "gc-secret-boundary-"));
  const box = SecretBox.load(root);
  const store = new Store(root, box, { timezone: "UTC" });
  const account = { id: "acct-session", siteId: "site-session", authMode: "token", secrets: {}, session: { sessionId: "legacy-session-7" }, history: [] };
  store.state.sites.push({ id: account.siteId, gateway: "newapi", baseUrl: "https://site.invalid", info: {} });
  store.accounts.push(account);
  const engine = new Engine({ store, config: { renewAheadMinutes: 30 }, fetchImpl: globalThis.fetch });
  const ctx = engine.context(account);
  assert.equal(ctx.session.sessionId, "legacy-session-7");
  ctx.session.sessionId = "rotated-session-8";
  engine.persist(account, ctx);
  await store.save();
  assert.equal(account.session.sessionId, undefined);
  assert.equal(store.secrets(account).sessionId, "rotated-session-8");
  assert.ok(!fs.readFileSync(store.file, "utf8").includes("rotated-session-8"));
  ctx.clearSecrets();
  const restored = new Store(root, box);
  assert.equal(restored.secrets(restored.account(account.id)).sessionId, "rotated-session-8");
  // Upgrade an existing legacy layout even before an account operation executes.
  const legacy = structuredClone(store.state);
  delete legacy.accounts[0].secrets.sessionId;
  legacy.accounts[0].session.sessionId = "legacy-session-9";
  fs.writeFileSync(store.file, JSON.stringify(legacy));
  const migrated = new Store(root, box);
  assert.equal(migrated.account(account.id).session.sessionId, undefined);
  assert.equal(migrated.secrets(migrated.account(account.id)).sessionId, "legacy-session-9");
  await migrated.save();
  assert.ok(!fs.readFileSync(store.file, "utf8").includes("legacy-session-9"));
});
