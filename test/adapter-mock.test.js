import { test } from "node:test";
import assert from "node:assert/strict";
import { createMockUpstream } from "../e2e/mock-upstream.js";
import { PASSWORD } from "../e2e/test-data.js";

// Exercises the adapter-owned browser mock on ephemeral loopback, in hosted CI only.
async function mock(t) {
  const server = createMockUpstream("newapi");
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  return async (path, { method = "GET", body, headers = {} } = {}) => {
    const response = await fetch(base + path, {
      method, headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: response.status, data: await response.json(), cookies: response.headers.getSetCookie() };
  };
}

test("login-as-check-in browser mock reports a grant only on the first login", async (t) => {
  const call = await mock(t);
  await call("/__control", { method: "POST", body: { checkinRoute: "login" } });
  const login = () => call("/api/user/login", { method: "POST", body: { username: "carol", password: PASSWORD } });
  const first = await login();
  const second = await login();
  assert.equal(first.data.success, true);
  assert.equal(first.data.data.checked_in, true);
  assert.equal(first.data.data.quota, 1250000);
  assert.equal(second.data.success, true);
  assert.equal(second.data.data.checked_in, false, "an ordinary later login is not another reward");
  assert.equal(second.data.data.quota, first.data.data.quota);
  const state = (await call("/__control")).data.carol;
  assert.equal(state.balance, 1250000);
  assert.equal(state.counts.login, 2);
  assert.equal(state.counts.checkin, 0);
});

test("standard browser mock defaults an omitted month to upstream today", async (t) => {
  const call = await mock(t);
  const login = await call("/api/user/login", { method: "POST", body: { username: "carol", password: PASSWORD } });
  const headers = { Cookie: login.cookies[0].split(";")[0], "New-Api-User": "9" };
  const before = await call("/api/user/checkin", { headers });
  assert.equal(before.status, 200);
  assert.equal(before.data.data.stats.checked_in_today, false);
  const checked = await call("/api/user/checkin", { method: "POST", headers });
  assert.equal(checked.data.success, true);
  const after = await call("/api/user/checkin", { headers });
  assert.equal(after.data.data.stats.checked_in_today, true);
  assert.equal(after.data.data.stats.records[0].checkin_date, checked.data.data.checkin_date);
  const malformed = await call("/api/user/checkin?month=not-a-month", { headers });
  assert.equal(malformed.status, 400);
});
