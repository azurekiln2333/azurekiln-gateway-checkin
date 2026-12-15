import { test } from "node:test";
import assert from "node:assert/strict";
import { sub2api } from "../server/gateways/sub2api.js";

/**
 * Public login capability detection (`GET /api/v1/settings/public`).
 *
 * Two providers are recorded as plain, non-secret booleans on `site.info`:
 *
 * - `telegram: { enabled, botUsername }` — the ChatFlows-style fork fields
 *   `tg_login_enabled` / `tg_bot_username`. The username is kept only when it is
 *   a syntactically valid Telegram bot username; an enabled site without a valid
 *   one still reports `enabled: true` with an empty username, because the start
 *   route re-reads the live settings and decides what to do.
 * - `linuxdo: { enabled }` — the stock Sub2API `linuxdo_oauth_enabled` flag.
 *
 * Detection is anonymous and adds no request beyond the public settings read.
 */

const BASE = "https://providers.example.invalid";

function json(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const ok = (data) => json(200, { code: 0, message: "success", data });

/** A site whose check-in routes are all absent, so probe stops after detection. */
function fixture(settings, { checkin } = {}) {
  const calls = [];
  const fetchImpl = async (input, init = {}) => {
    const url = new URL(input);
    const key = `${init.method || "GET"} ${url.pathname}`;
    calls.push({ key, headers: new Headers(init.headers), url });
    if (key === "GET /api/v1/settings/public") return settings();
    return json(404, null);
  };
  const ctx = {
    site: { baseUrl: BASE, info: checkin === undefined ? {} : { checkin } },
    timeoutMs: 5000, fetch: fetchImpl, creds: {}, session: {}, mark: {}, note() {},
  };
  return { ctx, calls };
}

test("a fork site records Telegram and LinuxDO capabilities from public settings", async () => {
  const h = fixture(() => ok({
    site_name: "ChatflowsAI", version: "0.2.18",
    tg_login_enabled: true, tg_bot_username: "chatuserfl_bot",
    linuxdo_oauth_enabled: true,
    github_oauth_enabled: false, google_oauth_enabled: false,
    turnstile_enabled: false,
  }));
  const { name, info } = await sub2api.probe(h.ctx);
  assert.equal(name, "ChatflowsAI");
  assert.deepEqual(info.telegram, { enabled: true, botUsername: "chatuserfl_bot" });
  assert.deepEqual(info.linuxdo, { enabled: true });
  // Exactly one anonymous public read plus one GET per check-in route family.
  assert.deepEqual(h.calls.map((call) => call.key), [
    "GET /api/v1/settings/public",
    "GET /api/checkin/status",
    "GET /api/v1/check-in/status",
    "GET /api/v1/user/checkin",
    "GET /api/v1/redeem/checkin",
  ], "capability detection issues no extra request");
  assert.equal(h.calls[0].key, "GET /api/v1/settings/public", "the public settings read comes first");
  assert.equal(h.calls.some((call) => call.headers.has("authorization")), false, "detection stays anonymous");
});

test("capabilities are strictly boolean and never leak other settings fields", async () => {
  // Only a real JSON boolean enables a provider; strings and numbers do not.
  for (const [tg, lx, tgExpected, lxExpected] of [
    ["true", true, false, true],
    [true, "true", true, false],
    [1, 1, false, false],
    ["yes", "yes", false, false],
    [true, true, true, true],
    [false, false, false, false],
  ]) {
    const h = fixture(() => ok({ tg_login_enabled: tg, tg_bot_username: "chatuserfl_bot", linuxdo_oauth_enabled: lx }));
    const { info } = await sub2api.probe(h.ctx);
    assert.equal(info.telegram.enabled, tgExpected, `tg_login_enabled ${JSON.stringify(tg)}`);
    assert.equal(info.linuxdo.enabled, lxExpected, `linuxdo_oauth_enabled ${JSON.stringify(lx)}`);
    assert.equal(info.telegram.botUsername, tgExpected ? "chatuserfl_bot" : "",
      "a disabled provider exposes no username");
  }
  const h = fixture(() => ok({ tg_login_enabled: true, tg_bot_username: "chatuserfl_bot", linuxdo_oauth_enabled: true,
    turnstile_enabled: false, invitation_code_enabled: true, captcha_provider: "none", github_oauth_enabled: true }));
  const { info } = await sub2api.probe(h.ctx);
  assert.deepEqual(Object.keys(info).sort(), ["checkin", "linuxdo", "systemName", "telegram", "turnstile", "turnstileSiteKey"],
    "the probe result keeps its existing shape and adds only the two provider facts");
  assert.equal(JSON.stringify(info).includes("invitation_code_enabled"), false);
});

test("a site without the fork fields reports both providers disabled", async () => {
  const h = fixture(() => ok({ site_name: "Stock", turnstile_enabled: false }));
  const { info } = await sub2api.probe(h.ctx);
  assert.deepEqual(info.telegram, { enabled: false, botUsername: "" });
  assert.deepEqual(info.linuxdo, { enabled: false });
});

test("an enabled Telegram site keeps its username only when it is a valid bot username", async () => {
  const valid = ["chatuserfl_bot", "a123", "Bot_1", "x".repeat(31) + "y"];
  for (const username of valid) {
    const h = fixture(() => ok({ tg_login_enabled: true, tg_bot_username: username }));
    const { info } = await sub2api.probe(h.ctx);
    assert.deepEqual(info.telegram, { enabled: true, botUsername: username }, `${username} is a valid bot username`);
  }
  const invalid = ["", "  ", "chatuserfl-bot", "1bot", "_bot", "bot!", "abc", "x".repeat(40), null, 42, true];
  for (const username of invalid) {
    const h = fixture(() => ok({ tg_login_enabled: true, tg_bot_username: username }));
    const { info } = await sub2api.probe(h.ctx);
    assert.deepEqual(info.telegram, { enabled: true, botUsername: "" },
      `${JSON.stringify(username)} is not a valid bot username, but the provider stays enabled`);
  }
  const trimmed = fixture(() => ok({ tg_login_enabled: true, tg_bot_username: "  chatuserfl_bot  " }));
  assert.deepEqual((await sub2api.probe(trimmed.ctx)).info.telegram,
    { enabled: true, botUsername: "chatuserfl_bot" }, "surrounding whitespace is trimmed");
});

test("a disabled Telegram site drops a supplied username and LinuxDO keeps working independently", async () => {
  const off = fixture(() => ok({ tg_login_enabled: false, tg_bot_username: "chatuserfl_bot", linuxdo_oauth_enabled: true }));
  const first = await sub2api.probe(off.ctx);
  assert.deepEqual(first.info.telegram, { enabled: false, botUsername: "", });
  assert.equal(first.info.telegram.botUsername, "", "a disabled provider never advertises a bot");
  assert.deepEqual(first.info.linuxdo, { enabled: true });

  const lxOnly = fixture(() => ok({ linuxdo_oauth_enabled: true }));
  assert.deepEqual((await sub2api.probe(lxOnly.ctx)).info.telegram, { enabled: false, botUsername: "" });

  const tgOnly = fixture(() => ok({ tg_login_enabled: true, tg_bot_username: "chatuserfl_bot" }));
  assert.deepEqual((await sub2api.probe(tgOnly.ctx)).info.linuxdo, { enabled: false });
});

test("detection rejects non-site settings without inventing capabilities", async () => {
  const notSite = fixture(() => json(200, { code: 1, message: "unauthorized" }));
  await assert.rejects(() => sub2api.probe(notSite.ctx), (error) => error.kind === "upstream");

  const empty = fixture(() => ok({}));
  const { info } = await sub2api.probe(empty.ctx);
  assert.deepEqual(info.telegram, { enabled: false, botUsername: "" });
  assert.deepEqual(info.linuxdo, { enabled: false });
  assert.equal(info.systemName, "");
});

test("detection never mutates the site info a caller is reading", async () => {
  const h = fixture(() => ok({ tg_login_enabled: true, tg_bot_username: "chatuserfl_bot", linuxdo_oauth_enabled: true }));
  const before = structuredClone(h.ctx.site.info);
  const { info } = await sub2api.probe(h.ctx);
  assert.deepEqual(h.ctx.site.info, before, "probe returns new facts instead of writing during detection");
  assert.deepEqual(info.telegram, { enabled: true, botUsername: "chatuserfl_bot" });
});
