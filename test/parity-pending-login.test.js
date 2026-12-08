import { test } from "node:test";
import assert from "node:assert/strict";
import { Engine, GATEWAYS } from "../server/engine.js";
import { GatewayError } from "../server/gateways/common.js";

function fixture(t, { totp = "", failure = null } = {}) {
  const account = { id: "pending-account", siteId: "pending-site", authMode: "password", username: "operator", secrets: {} };
  const site = { id: account.siteId, gateway: "newapi" };
  const store = {
    accounts: [account], settings: { timezone: "Asia/Shanghai" },
    account: (id) => id === account.id ? account : null,
    site: () => site,
    secrets: () => ({ password: "short", totp, cookies: {} }),
    setSecrets() {}, record() {}, markCheckin() {}, save: async () => {},
  };
  const original = GATEWAYS.newapi;
  let logins = 0;
  GATEWAYS.newapi = {
    hasSession: (ctx) => Boolean(ctx.session.accessToken),
    canRefresh: () => false,
    canLogin: () => true,
    login: async (ctx, { code = "" } = {}) => {
      logins += 1;
      if (ctx.hasPending?.()) {
        assert.ok(ctx.takePending(), "the adapter may read a live challenge without consuming it");
        assert.equal(code, "", "TOTP seed is delegated to the adapter for pending-factor completion");
        assert.equal(ctx.creds.totp, totp);
        if (failure) throw failure;
        ctx.clearPending?.();
      }
      ctx.session.accessToken = "logged-in";
    },
    identify: async () => ({}),
    status: async () => ({ checkedIn: false, canCheckin: true }),
    checkin: async () => ({ rewardText: null }),
  };
  t.after(() => { GATEWAYS.newapi = original; });
  const engine = new Engine({ store, config: { renewAheadMinutes: 30 } });
  return { account, engine, getLogins: () => logins };
}

test("pending manual 2FA without a code or TOTP seed returns attention without another login", async (t) => {
  const { account, engine, getLogins } = fixture(t);
  const ctx = engine.context(account);
  ctx.setPending({ type: "flow", token: "synthetic-flow", expiresAt: Date.now() + 300000 });
  await assert.rejects(engine.ensure(ctx, engine.adapter(ctx.site)), (error) => error.needCode === true);
  assert.equal(getLogins(), 0);
  assert.equal(ctx.hasPending(), true);
});

test("pending TOTP completion delegates to adapter, which clears only after success", async (t) => {
  const { account, engine } = fixture(t, { totp: "JBSWY3DPEHPK3PXP" });
  const ctx = engine.context(account);
  ctx.setPending({ type: "flow", token: "synthetic-flow", expiresAt: Date.now() + 300000 });
  await engine.ensure(ctx, engine.adapter(ctx.site));
  assert.equal(ctx.hasPending(), false);
  assert.equal(ctx.session.accessToken, "logged-in");
});

test("Turnstile rejection during pending TOTP keeps the same factor challenge", async (t) => {
  const failure = new GatewayError("attention", "verification required", { needTurnstile: true, turnstileKind: "login" });
  const { account, engine } = fixture(t, { totp: "JBSWY3DPEHPK3PXP", failure });
  const ctx = engine.context(account);
  const pending = { type: "flow", token: "synthetic-flow", expiresAt: Date.now() + 300000 };
  ctx.setPending(pending);
  await assert.rejects(engine.ensure(ctx, engine.adapter(ctx.site)), (error) => error.needTurnstile === true);
  assert.equal(ctx.takePending(), pending);
});

for (const operation of ["login", "verify", "status", "checkin"]) {
  test(`${operation} completes pending TOTP through the successful adapter owner`, async (t) => {
    const { account, engine, getLogins } = fixture(t, { totp: "JBSWY3DPEHPK3PXP" });
    const pending = { type: "flow", token: "same-flow", expiresAt: Date.now() + 300000 };
    engine.pending.set(account.id, pending);
    await engine[operation](account.id);
    assert.equal(getLogins(), 1);
    assert.equal(engine.pending.has(account.id), false);
  });
}

test("unsaved pending TOTP uses a context-local challenge and never enters saved pending state", async (t) => {
  const { account, engine } = fixture(t, { totp: "JBSWY3DPEHPK3PXP" });
  const ctx = engine.context(account, { ephemeral: true });
  ctx.setPending({ type: "flow", token: "same-temp-flow", expiresAt: Date.now() + 300000 });
  await engine.ensure(ctx, engine.adapter(ctx.site));
  assert.equal(ctx.hasPending(), false);
  assert.equal(engine.pending.size, 0);
});

test("expired pending factor is evicted before seed-based reauthentication", async (t) => {
  const { account, engine } = fixture(t, { totp: "JBSWY3DPEHPK3PXP" });
  const ctx = engine.context(account);
  ctx.setPending({ type: "flow", token: "expired-flow", expiresAt: Date.now() - 1 });
  await engine.ensure(ctx, engine.adapter(ctx.site));
  assert.equal(ctx.hasPending(), false);
  assert.equal(ctx.session.accessToken, "logged-in");
});
