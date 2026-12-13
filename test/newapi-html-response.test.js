import { test } from "node:test";
import assert from "node:assert/strict";
import { newapi } from "../server/gateways/newapi.js";
import { CookieJar } from "../server/http.js";

// Hosted Actions only: synthetic responses, no sockets, no live sites or credentials.
const CHECKIN = "GET /api/user/checkin";
const PROFILE = "GET /api/user/self";
const CHECKIN_POST = "POST /api/user/checkin";
const HINT = "站点返回了 HTML 页面（HTTP 200），请在浏览器中确认站点是否要求登录或验证";

function page(body, { status = 200, type = "text/html; charset=utf-8" } = {}) {
  const headers = type ? { "Content-Type": type } : {};
  return new Response(body, { status, headers });
}

function json(status, body) {
  return new Response(JSON.stringify(body), {
    status, headers: { "Content-Type": "application/json" },
  });
}

function adapterContext(fetchImpl, { info = {} } = {}) {
  return {
    site: { baseUrl: "https://html.example.test", info: { quotaPerUnit: 500000, ...info } },
    timezone: "UTC",
    timeoutMs: 5000,
    fetch: fetchImpl,
    creds: {
      authMode: "password", username: "synthetic-user", password: "synthetic-password",
      totp: "", turnstile: "",
    },
    session: {
      accessToken: "synthetic-access", refreshToken: "", cookies: new CookieJar(),
      expiresAt: 0, issuedAt: 0, sessionId: "synthetic-session", userId: "17",
      email: "", username: "",
    },
    mark: {},
    note() {},
    setPending() {},
    takePending() {
      return null;
    },
  };
}

function routes(overrides) {
  return async (input, init = {}) => {
    const url = new URL(input);
    const key = `${init.method || "GET"} ${url.pathname}`;
    const handler = overrides[key];
    if (!handler) throw new TypeError(`Unexpected synthetic route ${key}`);
    return handler({ url, headers: new Headers(init.headers) });
  };
}

test("New API names an HTML page instead of a generic non-JSON failure", async () => {
  const fetchImpl = routes({
    [CHECKIN]: () => page("<!DOCTYPE html><html><head><title>Sign in</title></head>"
      + "<body>account=synthetic-user token=synthetic-secret-42</body></html>"),
  });
  await assert.rejects(() => newapi.status(adapterContext(fetchImpl)), (error) => {
    assert.equal(error.kind, "upstream");
    assert.ok(error.message.includes(HINT), error.message);
    assert.match(error.message, /查询签到状态失败/);
    assert.ok(!error.message.includes("synthetic-secret-42"), "no response body may leak");
    assert.ok(!error.message.includes("synthetic-user"), "no response body may leak");
    assert.doesNotMatch(error.message, /站点没有返回 JSON/);
    assert.ok(error.message.length < 200, "the hint stays a fixed sentence");
    return true;
  });
});

for (const { label, type, body } of [
  { label: "no content type", type: "", body: "\uFEFF  <!doctype HTML>\n<html><body>x</body></html>" },
  { label: "plain-text wrapper", type: "text/plain; charset=utf-8", body: "<html lang=\"zh\"><body>x</body></html>" },
  { label: "xhtml", type: "application/xhtml+xml", body: "<?xml version=\"1.0\"?><html xmlns=\"http://www.w3.org/1999/xhtml\"><body>x</body></html>" },
]) {
  test(`New API detects an HTML page by its markup prefix: ${label}`, async () => {
    const fetchImpl = routes({ [CHECKIN]: () => page(body, { type }) });
    await assert.rejects(() => newapi.status(adapterContext(fetchImpl)), (error) => {
      assert.equal(error.kind, "upstream");
      assert.ok(error.message.includes(HINT), error.message);
      return true;
    });
  });
}

for (const { label, body } of [
  { label: "plain text", body: "upstream exploded" },
  { label: "markup that is not a page", body: "Error: <nil> cannot parse upstream answer" },
  { label: "truncated tag", body: "<htmlish is not html" },
]) {
  test(`New API keeps the generic non-JSON message for ${label}`, async () => {
    const fetchImpl = routes({ [CHECKIN]: () => page(body, { type: "text/plain" }) });
    await assert.rejects(() => newapi.status(adapterContext(fetchImpl)), (error) => {
      assert.equal(error.kind, "upstream");
      assert.ok(error.message.includes("站点没有返回 JSON（HTTP 200）"), error.message);
      assert.ok(!error.message.includes("HTML 页面"), error.message);
      return true;
    });
  });
}

test("New API trusts parseable JSON even when the content type claims HTML", async () => {
  const fetchImpl = routes({
    [CHECKIN]: () => page(JSON.stringify({
      success: true,
      data: { enabled: true, min_quota: 500000, max_quota: 500000, stats: { checked_in_today: true, records: [] } },
    }), { type: "text/html" }),
    [PROFILE]: () => json(200, { success: true, data: { id: 17, quota: 1000000 } }),
  });
  const status = await newapi.status(adapterContext(fetchImpl));
  assert.equal(status.checkedIn, true);
  assert.equal(status.balanceText, "$2");
});

test("New API keeps its auth answer for a JSON denial served as HTML", async () => {
  const fetchImpl = routes({
    [CHECKIN]: () => page(JSON.stringify({ success: false, message: "无权进行此操作，权限不足" }), { type: "text/html" }),
  });
  await assert.rejects(() => newapi.status(adapterContext(fetchImpl)), (error) => {
    assert.equal(error.kind, "auth", "a JSON error body wins over its content type");
    assert.doesNotMatch(error.message, /HTML 页面/);
    return true;
  });
});

test("New API keeps a missing check-in endpoint disabled even for an HTML 404", async () => {
  const context = adapterContext(routes({
    [CHECKIN]: () => page("<html>Not Found</html>", { status: 404 }),
    [PROFILE]: () => json(200, { success: true, data: { id: 17, quota: 1000000 } }),
  }));
  const status = await newapi.status(context);
  assert.equal(status.enabled, false);
  assert.equal(status.message, "该站点版本没有签到功能");
});

for (const { label, status, kind } of [
  { label: "HTTP 401", status: 401, kind: "auth" },
  { label: "HTTP 429", status: 429, kind: "transient" },
  { label: "HTTP 503", status: 503, kind: "transient" },
  { label: "HTTP 500", status: 500, kind: "transient" },
]) {
  test(`New API preserves the ${label} category for an HTML answer`, async () => {
    const fetchImpl = routes({ [CHECKIN]: () => page("<html><body>gate</body></html>", { status }) });
    await assert.rejects(() => newapi.status(adapterContext(fetchImpl)), (error) => {
      assert.equal(error.kind, kind);
      return true;
    });
  });
}

test("New API reports an HTML page on the check-in POST and keeps the flow closed", async () => {
  const context = adapterContext(routes({
    [CHECKIN_POST]: () => page("<html><body>verify your session</body></html>"),
  }));
  context.creds.turnstile = "synthetic-one-shot-answer";
  await assert.rejects(() => newapi.checkin(context), (error) => {
    assert.equal(error.kind, "upstream");
    assert.ok(error.message.includes("站点返回了 HTML 页面（HTTP 200）"), error.message);
    assert.ok(!error.message.includes("verify your session"), "no response body may leak");
    return true;
  });
  assert.equal(context.creds.turnstile, "", "the one-shot answer is still consumed");
});
