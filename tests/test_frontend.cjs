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

function setup(responses) {
  const elements = new Map();
  const calls = [];
  function element(id) {
    if (!elements.has(id)) elements.set(id, {
      value: "", textContent: "", className: "", disabled: false, listeners: {}, attributes: {},
      addEventListener(name, callback) { this.listeners[name] = callback; },
      setAttribute(name, value) { this.attributes[name] = value; },
      fire(name) { this.listeners[name]?.({ preventDefault() {} }); },
    });
    return elements.get(id);
  }
  vm.runInNewContext(source, {
    document: { getElementById: element }, Intl, Date, AbortController, setTimeout, clearTimeout,
    fetch: async (url, options) => {
      calls.push({ url, ...options });
      assert.ok(responses.length, `Unexpected request to ${url}`);
      const next = responses.shift();
      return typeof next === "function" ? next() : next;
    },
  });
  element("token").value = "Authorization: Bearer test.token.value";
  element("token").fire("input");
  return { element, calls, query: () => element("tokenForm").fire("submit"), checkin: () => element("checkinButton").fire("click") };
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
