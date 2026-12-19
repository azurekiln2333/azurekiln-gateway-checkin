import { test } from "node:test";
import assert from "node:assert/strict";
import {
  BOT_USERNAME,
  TELEGRAM_ORIGIN,
  botIdFromEmbed,
  parseTelegramAuth,
  telegramAuthUrl,
  telegramEmbedUrl,
  telegramSecrets,
} from "../server/telegram-auth.js";

const NOW = Date.parse("2026-12-20T00:00:00.000Z");
const AUTH_DATE = Math.floor(NOW / 1000) - 60;
const VALID_HASH = "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90";

function samplePayload(overrides = {}) {
  return {
    id: 123456789,
    first_name: "Alice",
    last_name: "Tester",
    username: "alice_tg",
    photo_url: "https://t.me/i/userpic/320/alice.jpg",
    auth_date: AUTH_DATE,
    hash: VALID_HASH,
    ...overrides,
  };
}

function encodeBase64Url(obj, { pad = false } = {}) {
  const b64 = Buffer.from(JSON.stringify(obj), "utf8").toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
  return pad ? b64 : b64.replace(/=+$/, "");
}

test("parseTelegramAuth accepts URL fragment, query, bare base64url (padded/unpadded) and JSON", () => {
  const payload = samplePayload({ extra_unknown: "drop-me", id: "123456789", auth_date: String(AUTH_DATE) });
  const encoded = encodeBase64Url(payload);
  const padded = encodeBase64Url(payload, { pad: true });

  const expected = {
    id: 123456789,
    first_name: "Alice",
    last_name: "Tester",
    username: "alice_tg",
    photo_url: "https://t.me/i/userpic/320/alice.jpg",
    auth_date: AUTH_DATE,
    hash: VALID_HASH,
  };

  for (const input of [
    `https://chatflows.example.invalid/robots.txt#tgAuthResult=${encoded}`,
    `https://chatflows.example.invalid/api/v1/settings/public?tgAuthResult=${encoded}`,
    `https://chatflows.example.invalid/callback?foo=1&tgAuthResult=${padded}`,
    encoded,
    padded,
    JSON.stringify(payload),
    `  ${JSON.stringify(payload)}  `,
  ]) {
    const parsed = parseTelegramAuth(input, { now: NOW });
    assert.deepEqual(parsed, expected, `form failed: ${input.slice(0, 32)}`);
    assert.equal(Object.hasOwn(parsed, "extra_unknown"), false);
  }
});

test("parseTelegramAuth omits absent or empty optional fields", () => {
  const minimal = { id: 42, first_name: "Bob", last_name: "", username: null, auth_date: AUTH_DATE, hash: VALID_HASH };
  const parsed = parseTelegramAuth(JSON.stringify(minimal), { now: NOW });
  assert.deepEqual(parsed, { id: 42, first_name: "Bob", auth_date: AUTH_DATE, hash: VALID_HASH });
});

test("parseTelegramAuth rejects invalid, oversized, future and expired inputs without echoing input", () => {
  const secretMarker = "SECRET_MARKER_998877665544332211";
  const cases = [
    null,
    42,
    "",
    "   ",
    "x".repeat(8193),
    `not-valid-base64-${secretMarker}!`,
    "[]",
    JSON.stringify({ ...samplePayload(), id: 0 }),
    JSON.stringify({ ...samplePayload(), id: -5 }),
    JSON.stringify({ ...samplePayload(), id: "abc" }),
    JSON.stringify({ ...samplePayload(), first_name: "" }),
    JSON.stringify({ ...samplePayload(), first_name: "a\nb" }),
    JSON.stringify({ ...samplePayload(), username: "bad-name!" }),
    JSON.stringify({ ...samplePayload(), photo_url: "http://t.me/insecure.jpg" }),
    JSON.stringify({ ...samplePayload(), photo_url: "javascript:alert(1)" }),
    JSON.stringify({ ...samplePayload(), hash: "short-hash" }),
    JSON.stringify({ ...samplePayload(), hash: VALID_HASH.toUpperCase() }),
    JSON.stringify({ ...samplePayload(), auth_date: Math.floor(NOW / 1000) + 600 }),
  ];

  for (const bad of cases) {
    assert.throws(
      () => parseTelegramAuth(bad, { now: NOW }),
      (error) => {
        assert.ok(error instanceof TypeError);
        assert.equal(error.message.includes(secretMarker), false);
        assert.equal(error.message.includes(VALID_HASH), false);
        return true;
      },
      `should reject: ${String(bad).slice(0, 40)}`,
    );
  }

  const expired = JSON.stringify(samplePayload({ auth_date: Math.floor(NOW / 1000) - 25 * 3600 }));
  assert.throws(
    () => parseTelegramAuth(expired, { now: NOW }),
    /Telegram 授权结果已过期，请重新授权/,
  );
});

test("telegramSecrets returns raw input, encoded parameter, hash and serialized payload", () => {
  const payload = samplePayload();
  const encoded = encodeBase64Url(payload);
  const raw = `https://chatflows.example.invalid/robots.txt#tgAuthResult=${encoded}`;
  const parsed = parseTelegramAuth(raw, { now: NOW });
  const secrets = telegramSecrets(raw, parsed);
  assert.ok(secrets.includes(raw));
  assert.ok(secrets.includes(encoded));
  assert.ok(secrets.includes(VALID_HASH));
  assert.ok(secrets.includes(JSON.stringify(parsed)));
});

test("URL builders and botIdFromEmbed handle valid and rejected Telegram embed responses", () => {
  assert.equal(BOT_USERNAME.test("chatuserfl_bot"), true);
  assert.equal(BOT_USERNAME.test("bad-bot"), false);

  const embed = telegramEmbedUrl({ botUsername: "chatuserfl_bot", siteOrigin: "https://chatflows.example.invalid" });
  const embedUrl = new URL(embed);
  assert.equal(embedUrl.origin, TELEGRAM_ORIGIN);
  assert.equal(embedUrl.pathname, "/embed/chatuserfl_bot");
  assert.equal(embedUrl.searchParams.get("origin"), "https://chatflows.example.invalid");
  assert.equal(embedUrl.searchParams.get("request_access"), "write");

  const auth = telegramAuthUrl({
    botId: "8123456789",
    siteOrigin: "https://chatflows.example.invalid",
    returnTo: "https://chatflows.example.invalid/robots.txt",
  });
  const authUrl = new URL(auth);
  assert.equal(authUrl.origin, TELEGRAM_ORIGIN);
  assert.equal(authUrl.pathname, "/auth");
  assert.equal(authUrl.searchParams.get("bot_id"), "8123456789");
  assert.equal(authUrl.searchParams.get("origin"), "https://chatflows.example.invalid");
  assert.equal(authUrl.searchParams.get("request_access"), "write");
  assert.equal(authUrl.searchParams.get("return_to"), "https://chatflows.example.invalid/robots.txt");

  assert.equal(
    botIdFromEmbed("<script>TWidgetLogin.init('widget_login', 8123456789, {\"origin\":\"https://x\"});</script>"),
    "8123456789",
  );
  assert.equal(
    botIdFromEmbed('<script>TWidgetLogin.init("widget_login", 99887766, {});</script>'),
    "99887766",
  );
  assert.equal(botIdFromEmbed("<html><body>Bot domain invalid</body></html>"), null);
  assert.equal(botIdFromEmbed(null), null);
});
