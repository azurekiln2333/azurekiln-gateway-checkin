import { test } from "node:test";
import assert from "node:assert/strict";
import { newapi } from "../server/gateways/newapi.js";
import { formatAmount } from "../server/gateways/common.js";
import { CookieJar } from "../server/http.js";

// Hosted Actions only: synthetic offline fixtures (no sockets, no real credentials).
// Guards the Alpine `icu-data-en` runtime, where en-CA's short date degrades to M/D/YYYY.

const YYYY_MM_DD = /^\d{4}-\d{2}-\d{2}$/;

function json(status, body, cookies = []) {
  const headers = new Headers({ "Content-Type": "application/json" });
  for (const cookie of cookies) headers.append("Set-Cookie", cookie);
  return new Response(JSON.stringify(body), { status, headers });
}

function fakeFetch(routes) {
  const calls = [];
  const fetchImpl = async (input, init = {}) => {
    const url = new URL(input);
    const key = `${init.method || "GET"} ${url.pathname}`;
    calls.push({ key, url });
    const handler = routes[key];
    return handler ? handler({ url }) : json(404, { success: false, message: "synthetic 404" });
  };
  return { fetchImpl, calls };
}

function context({ fetch, timezone = "Asia/Shanghai", now, mark = {}, info = {} }) {
  return {
    site: { baseUrl: "https://daykey.example.test", info: { quotaPerUnit: 500000, ...info } },
    timezone,
    now: () => now,
    timeoutMs: 5000,
    fetch,
    creds: {
      authMode: "password", username: "synthetic-user", password: "synthetic-password",
      totp: "", userId: "17", turnstile: "",
    },
    session: {
      accessToken: "synthetic-access", refreshToken: "", cookies: new CookieJar(),
      expiresAt: 0, issuedAt: 0, sessionId: "synthetic-session", userId: "17",
      email: "", username: "",
    },
    mark,
    note() {},
    setPending() {},
    takePending() { return null; },
    rememberSecrets() {},
    checkpoint: async () => {},
  };
}

// Login-as-check-in sites let a fresh login act as the check-in; the adapter stamps the
// mark with its `dayKey` and status only compares that persisted value. The quota is held
// constant so the grant rests on the site's `checked_in` flag, not on a quota delta.
const LOGIN_ROUTES = {
  "GET /api/user/self": () => json(200, { success: true, data: { id: 17, username: "synthetic-user", quota: 500000 } }),
  "GET /api/user/login/encryption-key": () => json(404, { success: false }),
  "POST /api/user/login": () => json(
    200,
    { success: true, data: { id: 17, username: "synthetic-user", quota: 500000, checked_in: true } },
    ["session=synthetic-new; Path=/; HttpOnly"],
  ),
};

// The standard family exercises the check-in route and the reward amount formatter.
const STANDARD_ROUTES = {
  "GET /api/user/checkin": () => json(200, {
    success: true,
    data: {
      enabled: true, min_quota: 500000, max_quota: 1500000,
      stats: { checked_in_today: true, records: [{ checkin_date: "2026-12-08", quota_awarded: 500000 }] },
    },
  }),
  "GET /api/user/self": () => json(200, { success: true, data: { id: 17, username: "synthetic-user", quota: 1000000 } }),
};

for (const timezone of ["Asia/Shanghai", "UTC", "America/New_York"]) {
  test(`New API day key stamps and reads back YYYY-MM-DD in ${timezone}`, async () => {
    // Noon UTC is 20:00 in Shanghai, 12:00 UTC itself and 07:00 in New York, so the
    // grant and the read share the calendar day 2026-12-08 in all three zones.
    const midday = Date.parse("2026-12-08T12:00:00Z");
    const { fetchImpl } = fakeFetch(LOGIN_ROUTES);
    const ctx = context({ fetch: fetchImpl, timezone, now: midday, info: { loginCheckin: true }, mark: {} });
    await newapi.checkin(ctx);
    assert.match(ctx.mark.day, YYYY_MM_DD);
    assert.equal(ctx.mark.day, "2026-12-08");
    const status = await newapi.status(ctx);
    assert.equal(status.checkedIn, true);
    assert.equal(status.periodKey, "2026-12-08");
    assert.equal(status.canCheckin, false);
  });

  test(`New API amount formatting is stable in ${timezone}`, async () => {
    const { fetchImpl } = fakeFetch(STANDARD_ROUTES);
    const status = await newapi.status(context({
      fetch: fetchImpl, timezone, now: Date.parse("2026-12-08T12:00:00Z"), info: { quotaDisplayType: "USD" },
    }));
    // formatAmount keeps maximumFractionDigits: 2 with no minimum, so whole amounts have
    // no trailing zeros; the values below must survive any ICU data change.
    assert.equal(status.balanceText, "$2");
    assert.equal(status.todayRewardText, "+$1");
    assert.equal(status.rewardRangeText, "$1 – $3");
    assert.deepEqual(status.monthRecords, [{ date: "2026-12-08", rewardText: "+$1" }]);
  });
}

test("New API day key never falls back to a locale short date", async () => {
  const { fetchImpl } = fakeFetch(LOGIN_ROUTES);
  const ctx = context({ fetch: fetchImpl, timezone: "UTC", now: Date.parse("2026-12-08T12:00:00Z"), info: { loginCheckin: true } });
  await newapi.checkin(ctx);
  assert.match(ctx.mark.day, YYYY_MM_DD);
  // A fallback to en-CA's short date would read "12/8/2026" instead.
  assert.doesNotMatch(ctx.mark.day, /\//);
});

test("New API day key survives an en-CA runtime without full ICU data", async () => {
  const OriginalDateTimeFormat = Intl.DateTimeFormat;
  const requested = [];
  Intl.DateTimeFormat = function patched(locale, options) {
    requested.push(String(locale));
    // Emulate Alpine's `icu-data-en` build: `en-CA` resolves to the en-US short date.
    if (locale === "en-CA") return new OriginalDateTimeFormat("en-US", options);
    return new OriginalDateTimeFormat(locale, options);
  };
  try {
    const { fetchImpl } = fakeFetch(LOGIN_ROUTES);
    // A timezone untouched by earlier cases, so this formatter is built while patched.
    const ctx = context({
      fetch: fetchImpl, timezone: "Europe/Berlin", now: Date.parse("2026-12-08T16:01:00Z"), info: { loginCheckin: true },
    });
    await newapi.checkin(ctx);
    assert.equal(ctx.mark.day, "2026-12-08");
    // The adapter must no longer lean on en-CA's date pattern at all.
    assert.ok(requested.length > 0, "no Intl.DateTimeFormat was constructed while patched");
    assert.ok(!requested.includes("en-CA"), `en-CA format requested: ${requested.join(", ")}`);
  } finally {
    Intl.DateTimeFormat = OriginalDateTimeFormat;
  }
});

test("New API day key rolls over at Shanghai midnight", async () => {
  const { fetchImpl } = fakeFetch(LOGIN_ROUTES);
  // Two minutes apart, straddling Shanghai's midnight at 16:00 UTC.
  const before = Date.parse("2026-12-08T15:59:00Z"); // 23:59 Shanghai on 2026-12-08
  const after = Date.parse("2026-12-08T16:01:00Z"); // 00:01 Shanghai on 2026-12-09
  const marked = context({ fetch: fetchImpl, timezone: "Asia/Shanghai", now: before, info: { loginCheckin: true } });
  await newapi.checkin(marked);
  assert.equal(marked.mark.day, "2026-12-08");
  assert.equal((await newapi.status(marked)).checkedIn, true);
  const rolled = { ...marked, now: () => after };
  const status = await newapi.status(rolled);
  assert.equal(status.checkedIn, false);
  assert.equal(status.periodKey, null);
  assert.equal(status.todayRewardText, null);
});

test("New API day key falls back to Asia/Shanghai when no timezone is set", async () => {
  const { fetchImpl } = fakeFetch(LOGIN_ROUTES);
  const at = Date.parse("2026-12-08T16:01:00Z");
  const unset = context({ fetch: fetchImpl, timezone: "", now: at, info: { loginCheckin: true } });
  const shanghai = context({ fetch: fetchImpl, timezone: "Asia/Shanghai", now: at, info: { loginCheckin: true } });
  await newapi.checkin(unset);
  await newapi.checkin(shanghai);
  assert.equal(unset.mark.day, "2026-12-09");
  assert.equal(shanghai.mark.day, "2026-12-09");
  assert.equal((await newapi.status(unset)).checkedIn, true);
  // One minute earlier is still 2026-12-08 in Shanghai, so the fallback must not drift.
  const earlier = context({ fetch: fetchImpl, timezone: "", now: Date.parse("2026-12-08T15:59:00Z"), info: { loginCheckin: true } });
  await newapi.checkin(earlier);
  assert.equal(earlier.mark.day, "2026-12-08");
});

test("New API day key handles zones far from the fixture date", async () => {
  const { fetchImpl } = fakeFetch(LOGIN_ROUTES);
  const ahead = context({
    fetch: fetchImpl, timezone: "Pacific/Kiritimati", now: Date.parse("2026-12-08T12:00:00Z"), info: { loginCheckin: true },
  });
  const behind = context({
    fetch: fetchImpl, timezone: "Pacific/Niue", now: Date.parse("2026-12-08T05:00:00Z"), info: { loginCheckin: true },
  });
  await newapi.checkin(ahead);
  await newapi.checkin(behind);
  // 12:00 UTC is already 2026-12-09 at UTC+14; 05:00 UTC is still 2026-12-07 at UTC-11.
  assert.equal(ahead.mark.day, "2026-12-09");
  assert.equal(behind.mark.day, "2026-12-07");
});

test("New API amount formatting handles zero and large rewards", async () => {
  const { fetchImpl } = fakeFetch({
    "GET /api/user/self": () => json(200, { success: true, data: { id: 17, username: "synthetic-user", quota: 123456789 } }),
    "GET /api/user/checkin": () => json(200, {
      success: true,
      data: {
        enabled: true, min_quota: 0, max_quota: 0,
        stats: {
          checked_in_today: true,
          records: [{ checkin_date: "2026-12-08", quota_awarded: 0 }, { checkin_date: "2026-12-07", quota_awarded: 123456789 }],
        },
      },
    }),
  });
  const status = await newapi.status(context({
    fetch: fetchImpl, timezone: "UTC", now: Date.parse("2026-12-08T12:00:00Z"), info: { quotaDisplayType: "USD" },
  }));
  assert.equal(status.balanceText, "$246.91");
  assert.equal(status.todayRewardText, "+$0");
  assert.equal(status.rewardRangeText, "$0");
  assert.deepEqual(status.monthRecords.map((entry) => entry.rewardText), ["+$0", "+$246.91"]);
});

test("formatAmount keeps grouping and bounded digits without locale fallback", () => {
  assert.equal(formatAmount(123456789), "123,456,789");
  assert.equal(formatAmount(1500000, 0), "1,500,000");
  assert.equal(formatAmount(1000000), "1,000,000");
  assert.equal(formatAmount(0), "0");
  assert.equal(formatAmount(null), null);
  assert.equal(formatAmount("not-a-number"), null);
});
