import { test } from "node:test";
import assert from "node:assert/strict";
import { Engine } from "../server/engine.js";
import { GatewayError } from "../server/gateways/common.js";

for (const uncertain of [false, true]) {
  test(`a failed ${uncertain ? "confirmation checkpoint" : "final save after a confirmed check-in"} reaches the caller`, async () => {
    const account = { id: "checkpoint-account", siteId: "checkpoint-site", authMode: "token", session: {}, history: [] };
    let saveFailed = false;
    let statusCalls = 0;
    let writes = 0;
    let records = 0;
    const calls = [];
    const store = {
      settings: { timezone: "UTC" },
      site: () => ({ id: account.siteId, gateway: "sub2api" }),
      account: () => account,
      secrets: () => ({ accessToken: "synthetic-old-access", refreshToken: "synthetic-old-refresh" }),
      setSecrets() {},
      record() { records += 1; },
      markCheckin() {},
      save: async () => {
        writes += 1;
        if (!saveFailed) {
          saveFailed = true;
          throw Object.assign(new Error("save blocked once"), { code: "STORE_WRITE_FAILED" });
        }
      },
    };
    const engine = new Engine({ store, config: { renewAheadMinutes: 30 } });
    const adapter = {
      hasSession: (ctx) => Boolean(ctx.session.accessToken),
      canRefresh: () => true,
      canLogin: () => false,
      clearAccess: (ctx) => { ctx.session.accessToken = ""; },
      refresh: async (ctx) => {
        calls.push("refresh");
        ctx.session.accessToken = "synthetic-new-access";
        ctx.session.refreshToken = "synthetic-new-refresh";
      },
      status: async () => {
        statusCalls += 1;
        calls.push("status");
        if (statusCalls > 1) throw new GatewayError("auth", "session expired after check-in");
        return { checkedIn: false, canCheckin: true };
      },
      checkin: async () => {
        calls.push("checkin");
        if (uncertain) throw new GatewayError("transient", "outcome unknown");
        return { rewardText: "+1" };
      },
    };
    engine.adapter = () => adapter;

    await assert.rejects(engine.checkin(account.id), { code: "STORE_WRITE_FAILED" });
    assert.deepEqual(calls, uncertain ? ["status", "checkin", "status", "refresh"] : ["status", "checkin"]);
    assert.equal(writes, 1, "a later successful save cannot turn this failure into success");
    if (uncertain) {
      assert.equal(records, 0, "no completed check-in is recorded after the failed checkpoint");
      assert.equal(account.lastRun, undefined);
    } else {
      assert.equal(account.status.checkedIn, true);
      assert.equal(records, 1);
    }
    await store.save();
    assert.equal(writes, 2, "the failure was transient and a later save can recover");
  });
}
