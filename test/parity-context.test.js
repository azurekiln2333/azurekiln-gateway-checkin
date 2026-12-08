import { test } from "node:test";
import assert from "node:assert/strict";
import { Engine, GATEWAYS } from "../server/engine.js";
import { GatewayError } from "../server/gateways/common.js";

function fixture(t, { challenge = false } = {}) {
  const account = { id: "account-parity", siteId: "site-parity", authMode: "password", username: "operator", secrets: {} };
  const site = { id: account.siteId, gateway: "newapi" };
  const contexts = [];
  const original = GATEWAYS.newapi;
  const adapter = {
    hasSession: (ctx) => Boolean(ctx.session.accessToken),
    canRefresh: () => false,
    canLogin: () => true,
    clearAccess: (ctx) => { ctx.session.accessToken = ""; },
    login: async (ctx, options = {}) => {
      contexts.push(ctx);
      assert.equal("turnstile" in options, false, "there is only one canonical input on ctx.creds");
      assert.equal(ctx.creds.turnstile, "operation-answer");
      if (challenge) throw new GatewayError("attention", "verification required", { needTurnstile: true, turnstileKind: "login" });
      ctx.session.accessToken = "test-session";
    },
    identify: async () => ({}),
    status: async () => ({ checkedIn: false, canCheckin: true }),
    checkin: async () => ({ rewardText: "+1" }),
  };
  GATEWAYS.newapi = adapter;
  t.after(() => { GATEWAYS.newapi = original; });
  const store = {
    accounts: [account], settings: { timezone: "Asia/Shanghai" },
    account: (id) => id === account.id ? account : null,
    site: () => site,
    secrets: () => ({ password: "test-password", cookies: {} }),
    setSecrets() {}, record() {}, markCheckin() {}, save: async () => {},
  };
  const engine = new Engine({ store, config: { renewAheadMinutes: 30 } });
  return { engine, account, contexts, adapter };
}

for (const challenge of [false, true]) {
  for (const operation of ["login", "renew", "checkin", "verify"]) {
    test(`${operation} clears the single verification input after ${challenge ? "attention" : "success"}`, async (t) => {
      const { engine, account, contexts } = fixture(t, { challenge });
      const work = operation === "checkin"
        ? engine.checkin(account.id, "manual", { turnstile: "operation-answer" })
        : engine[operation](account.id, { turnstile: "operation-answer" });
      if (challenge && ["login", "renew"].includes(operation)) await assert.rejects(work, /verification required/);
      else await work;
      assert.ok(contexts.length);
      for (const ctx of contexts) assert.equal(ctx.creds.turnstile, "");
      assert.equal(engine.isBusy(account.id), false);
    });
  }
}

test("save-time verification uses the already-held account lock", { timeout: 5000 }, async (t) => {
  const { engine, account } = fixture(t);
  const result = await engine.exclusive(account.id, () => engine.verifyUnlocked(account.id, { turnstile: "operation-answer" }));
  assert.equal(result.ok, true);
  assert.equal(engine.isBusy(account.id), false);
});

test("ordinary verify waits for another operation on the account", async (t) => {
  const { engine, account, contexts } = fixture(t);
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  t.after(() => release.resolve());
  const first = engine.exclusive(account.id, async () => { entered.resolve(); await release.promise; });
  await entered.promise;
  const verify = engine.verify(account.id, { turnstile: "operation-answer" });
  assert.equal(contexts.length, 0);
  release.resolve();
  await first;
  assert.equal((await verify).ok, true);
});
