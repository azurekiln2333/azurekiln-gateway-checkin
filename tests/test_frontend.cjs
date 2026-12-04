const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "../public/app.js"), "utf8");
const available = {
  user_id: 123, email: "demo@example.test", balance: -0.33228259,
  period_key: "2026-12-04", amount: 50, can_checkin: true, checked_in: false,
  checked_in_at: null, next_reset_at: "2026-12-05T12:00:00+08:00", timezone: "Asia/Shanghai",
};
const claimed = { ...available, can_checkin: false, checked_in: true, balance: 49.66771741 };
const response = (data, status = 200) => ({ status, ok: status >= 200 && status < 300, json: async () => data });
const ok = (data) => response({ code: 0, data });
const settle = async () => { for (let i = 0; i < 5; i++) await new Promise(setImmediate); };

const accountsKey = "chatflows-checkin.accounts.v1";
function createStorage() {
  const entries = new Map();
  return {
    getItem: (key) => entries.get(key) ?? null,
    setItem: (key, value) => entries.set(key, value),
  };
}

function setup(responses, { storage = createStorage(), token = "Authorization: Bearer test.token.value" } = {}) {
  const elements = new Map();
  const calls = [];
  function makeElement() {
    return {
      value: "", textContent: "", className: "", disabled: false, listeners: {}, attributes: {},
      addEventListener(name, callback) { this.listeners[name] = callback; },
      setAttribute(name, value) { this.attributes[name] = value; },
      replaceChildren(...children) { this.children = children; },
      fire(name) { this.listeners[name]?.({ preventDefault() {} }); },
    };
  }
  function element(id) {
    if (!elements.has(id)) elements.set(id, makeElement());
    return elements.get(id);
  }
  vm.runInNewContext(source, {
    document: { getElementById: element, createElement: makeElement },
    localStorage: storage, Intl, Date, AbortController, setTimeout, clearTimeout,
    fetch: async (url, options) => {
      calls.push({ url, ...options });
      assert.ok(responses.length, `Unexpected request to ${url}`);
      const next = responses.shift();
      return typeof next === "function" ? next() : next;
    },
  });
  if (token !== null) {
    element("token").value = token;
    element("token").fire("input");
  }
  return {
    element, calls, storage,
    query: () => element("tokenForm").fire("submit"),
    checkin: () => element("checkinButton").fire("click"),
    save: () => element("saveAccountButton").fire("click"),
    select: (id) => { element("accountSelect").value = id; element("accountSelect").fire("change"); },
    saved: () => JSON.parse(storage.getItem(accountsKey))?.accounts,
  };
}

test("query displays upstream values and normalizes the Authorization header", async () => {
  const app = setup([ok(available)]);
  app.query();
  await settle();
  assert.equal(app.calls[0].url, "/api/checkin/status");
  assert.equal(app.calls[0].headers.Authorization, "Bearer test.token.value");
  assert.equal(app.element("statusBadge").textContent, "可签到");
  assert.equal(app.element("balance").textContent, "-0.33228259");
  assert.equal(app.element("reward").textContent, "+50");
  assert.match(app.element("nextReset").textContent, /12:00:00/);
  assert.equal(app.element("checkinButton").disabled, false);
});

test("successful checkin refreshes balance and retains the success message", async () => {
  const app = setup([ok(available), ok({ amount: 50 }), ok(claimed)]);
  app.query();
  await settle();
  app.checkin();
  await settle();
  assert.deepEqual(app.calls.map(({ method }) => method), ["GET", "POST", "GET"]);
  assert.equal(app.element("balance").textContent, "49.66771741");
  assert.equal(app.element("checkinButton").disabled, true);
  assert.match(app.element("message").textContent, /签到成功.*\+50/);
});

test("a second click while the POST is pending does not submit twice", async () => {
  let resolvePost;
  const pending = new Promise((resolve) => { resolvePost = resolve; });
  const app = setup([ok(available), () => pending, ok(claimed)]);
  app.query();
  await settle();
  app.checkin();
  app.checkin();
  app.query();
  assert.equal(app.calls.filter(({ method }) => method === "POST").length, 1);
  assert.equal(app.element("token").disabled, true);
  resolvePost(ok({ amount: 50 }));
  await settle();
  assert.equal(app.element("token").disabled, false);
  assert.equal(app.calls.length, 3);
});

test("HTTP 409 and business code 409 both refresh an already claimed status", async () => {
  for (const status of [200, 409]) {
    const app = setup([ok(available), response({ code: 409, message: "本轮已签到" }, status), ok(claimed)]);
    app.query();
    await settle();
    app.checkin();
    await settle();
    assert.equal(app.element("statusBadge").textContent, "已签到");
    assert.equal(app.element("message").className, "message warning");
    assert.equal(app.calls.filter(({ method }) => method === "POST").length, 1);
  }
});

test("expired credentials clear the old account and disable checkin", async () => {
  const app = setup([ok(available), response({ code: 401, message: "expired" }, 401)]);
  app.query();
  await settle();
  app.query();
  await settle();
  assert.equal(app.element("account").textContent, "—");
  assert.equal(app.element("checkinButton").disabled, true);
  assert.match(app.element("message").textContent, /Token 已失效/);
});

test("editing the token invalidates the displayed account before any new request", async () => {
  const app = setup([ok(available)]);
  app.query();
  await settle();
  app.element("token").value = "different.token.value";
  app.element("token").fire("input");
  app.checkin();
  assert.equal(app.element("account").textContent, "—");
  assert.equal(app.element("checkinButton").disabled, true);
  assert.equal(app.calls.length, 1);
});

test("timed out checkin requires a status query and never automatically retries", async () => {
  const app = setup([ok(available), response({ code: 504, message: "请求超时" }, 504)]);
  app.query();
  await settle();
  app.checkin();
  await settle();
  app.checkin();
  assert.equal(app.calls.length, 2);
  assert.equal(app.element("checkinButton").disabled, true);
  assert.match(app.element("message").textContent, /签到结果尚未确认.*查询状态/);
});

test("a failed refresh after successful checkin retains the confirmed result", async () => {
  const app = setup([ok(available), ok({ amount: 50 }), response({ code: 502, message: "连接失败" }, 502)]);
  app.query();
  await settle();
  app.checkin();
  await settle();
  assert.match(app.element("message").textContent, /签到成功.*刷新状态失败/);
  assert.equal(app.element("checkinButton").disabled, true);
  assert.equal(app.element("queryButton").disabled, false);
});

test("malformed status does not enable checkin", async () => {
  for (const data of [null, [], { code: 0, data: { amount: 50 } }]) {
    const app = setup([response(data)]);
    app.query();
    await settle();
    assert.equal(app.element("checkinButton").disabled, true);
    assert.equal(app.element("message").className, "message error");
  }
});

test("unavailable does not mean already claimed", async () => {
  const app = setup([ok({ ...available, can_checkin: false })]);
  app.query();
  await settle();
  assert.equal(app.element("statusBadge").textContent, "不可签到");
  assert.doesNotMatch(app.element("message").textContent, /已签到/);
  assert.equal(app.element("checkinButton").disabled, true);
});

test("saving verifies the account and restores it in a fresh page", async () => {
  const app = setup([ok(available)]);
  app.element("accountName").value = "日常账号";
  app.save();
  await settle();
  assert.equal(app.calls.length, 1);
  assert.equal(app.calls[0].method, "GET");
  assert.deepEqual(app.saved(), [{ id: "123", name: "日常账号", email: "demo@example.test", token: "test.token.value" }]);
  const reopened = setup([], { storage: app.storage, token: null });
  assert.equal(reopened.element("accountSelect").children.length, 2);
  assert.equal(reopened.element("token").value, "");
  reopened.select("123");
  assert.equal(reopened.element("token").value, "test.token.value");
  assert.equal(reopened.element("accountName").value, "日常账号");
  assert.equal(reopened.element("checkinButton").disabled, true);
});

test("multiple accounts use their own token for querying and checkin", async () => {
  const second = { ...available, user_id: 456, email: "second@example.test" };
  const app = setup([ok(available), ok(second), ok(second), ok({ amount: 50 }), ok({ ...second, checked_in: true, can_checkin: false })]);
  app.save();
  await settle();
  app.select("");
  app.element("token").value = "second.token.value";
  app.save();
  await settle();
  assert.equal(app.saved().length, 2);
  app.select("123");
  assert.equal(app.element("token").value, "test.token.value");
  assert.equal(app.element("account").textContent, "—");
  app.checkin();
  assert.equal(app.calls.length, 2, "Switching clears old eligibility");
  app.select("456");
  app.query();
  await settle();
  app.checkin();
  await settle();
  assert.equal(app.calls[3].method, "POST");
  for (const call of app.calls.slice(1)) assert.equal(call.headers.Authorization, "Bearer second.token.value");
  assert.equal(app.element("statusBadge").textContent, "已签到");
});

test("saving a refreshed token updates the same account instead of duplicating it", async () => {
  const app = setup([ok(available), ok(available)]);
  app.save();
  await settle();
  app.element("token").value = "refreshed.token.value";
  app.element("token").fire("input");
  app.element("accountName").value = "更新后的备注";
  app.save();
  await settle();
  assert.equal(app.saved().length, 1);
  assert.equal(app.saved()[0].token, "refreshed.token.value");
  assert.equal(app.saved()[0].name, "更新后的备注");
});

test("a different account token does not overwrite the selected account", async () => {
  const app = setup([ok(available), ok({ ...available, user_id: 456 })]);
  app.save();
  await settle();
  app.element("token").value = "different.token.value";
  app.element("token").fire("input");
  app.save();
  await settle();
  assert.deepEqual(app.saved().map(({ id, token }) => ({ id, token })), [
    { id: "123", token: "test.token.value" }, { id: "456", token: "different.token.value" },
  ]);
  assert.equal(app.element("accountSelect").value, "456");
});

test("failed verification leaves saved credentials intact", async () => {
  const app = setup([ok(available), response({ code: 401 }, 401)]);
  app.save();
  await settle();
  app.element("token").value = "expired.token.value";
  app.save();
  await settle();
  assert.equal(app.saved()[0].token, "test.token.value");
  assert.match(app.element("message").textContent, /账号未保存/);
  assert.equal(app.element("checkinButton").disabled, true);
});

test("querying alone never persists credentials", async () => {
  const app = setup([ok(available)]);
  app.query();
  await settle();
  assert.equal(app.storage.getItem(accountsKey), null);
});

test("deleting one account retains the other account and clears the active credentials", async () => {
  const app = setup([ok(available), ok({ ...available, user_id: 456 })]);
  app.save();
  await settle();
  app.select("");
  app.element("token").value = "second.token.value";
  app.save();
  await settle();
  app.select("123");
  app.element("deleteAccountButton").fire("click");
  assert.deepEqual(app.saved().map(account => account.id), ["456"]);
  assert.equal(app.element("token").value, "");
  assert.equal(app.element("accountName").value, "");
  assert.equal(app.element("deleteAccountButton").disabled, true);
  assert.equal(app.element("checkinButton").disabled, true);
});

test("storage write failure does not claim that an account was saved", async () => {
  const storage = createStorage();
  storage.setItem = () => { throw new Error("QuotaExceededError"); };
  const app = setup([ok(available)], { storage });
  app.save();
  await settle();
  assert.equal(storage.getItem(accountsKey), null);
  assert.equal(app.element("accountSelect").children.length, 1);
  assert.match(app.element("message").textContent, /账号保存失败/);
});

test("corrupt saved data is preserved and manual queries remain usable", async () => {
  const storage = createStorage();
  storage.setItem(accountsKey, "not JSON");
  const app = setup([ok(available), ok(available)], { storage, token: null });
  assert.match(app.element("message").textContent, /数据格式不正确/);
  app.element("token").value = "test.token.value";
  app.query();
  await settle();
  assert.equal(app.element("checkinButton").disabled, false);
  app.save();
  await settle();
  assert.equal(storage.getItem(accountsKey), "not JSON");
  assert.equal(app.element("message").className, "message error");
});

test("account controls stay disabled while a request is pending", async () => {
  let finish;
  const pending = new Promise(resolve => { finish = resolve; });
  const app = setup([() => pending]);
  app.save();
  for (const id of ["accountSelect", "accountName", "saveAccountButton", "deleteAccountButton", "queryButton", "token"]) {
    assert.equal(app.element(id).disabled, true, id);
  }
  app.save();
  assert.equal(app.calls.length, 1);
  finish(ok(available));
  await settle();
  assert.equal(app.element("accountSelect").disabled, false);
  assert.equal(app.saved().length, 1);
});

test("saving from another page preserves accounts added since this page opened", async () => {
  const storage = createStorage();
  const first = setup([ok(available)], { storage });
  const second = setup([ok({ ...available, user_id: 456 })], { storage, token: "second.token.value" });
  first.save();
  await settle();
  second.save();
  await settle();
  assert.deepEqual(second.saved().map(account => account.id), ["123", "456"]);
});
