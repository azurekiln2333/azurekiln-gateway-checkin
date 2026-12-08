import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { totp, normalizeTotpSecret } from "../server/totp.js";
import { SecretBox } from "../server/crypto.js";
import { normalizeBaseUrl, CookieJar } from "../server/http.js";
import { nextRunAt, zonedToUtc, dayKey, parseClock } from "../server/scheduler.js";
import { encryptPassword } from "../server/gateways/newapi.js";

test("TOTP matches RFC 6238 SHA-1 vectors", () => {
  // RFC 6238 seed "12345678901234567890" in Base32.
  const secret = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
  assert.equal(totp(secret, 59 * 1000, 30, 8), "94287082");
  assert.equal(totp(secret, 1111111109 * 1000, 30, 8), "07081804");
  assert.equal(totp(secret, 1234567890 * 1000, 30, 8), "89005924");
  assert.equal(totp(secret, 59 * 1000).length, 6);
});

test("TOTP secrets accept otpauth links and spacing", () => {
  assert.equal(normalizeTotpSecret("gezd gnbv gy3t qojq"), "GEZDGNBVGY3TQOJQ");
  assert.equal(
    normalizeTotpSecret("otpauth://totp/Site:me?secret=GEZDGNBVGY3TQOJQ&issuer=Site"),
    "GEZDGNBVGY3TQOJQ",
  );
  assert.throws(() => normalizeTotpSecret("not-base32!"), /Base32/);
});

test("SecretBox seals and opens without leaking plaintext", () => {
  const box = new SecretBox(crypto.randomBytes(32));
  const sealed = box.seal("hunter2");
  assert.match(sealed, /^enc:v1:/);
  assert.ok(!sealed.includes("hunter2"));
  assert.equal(box.open(sealed), "hunter2");
  assert.equal(box.seal(""), "");
  const other = new SecretBox(crypto.randomBytes(32));
  assert.throws(() => other.open(sealed));
});

test("SecretBox persists a generated key", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gc-key-"));
  const first = SecretBox.load(dir);
  const second = SecretBox.load(dir);
  assert.equal(second.open(first.seal("x")), "x");
});

test("site URLs are normalized and unsafe ones rejected", () => {
  assert.equal(normalizeBaseUrl("ai.chatflowsai.com"), "https://ai.chatflowsai.com");
  assert.equal(normalizeBaseUrl("https://x.example.com/api/"), "https://x.example.com");
  assert.equal(normalizeBaseUrl("https://x.example.com/sub/api/v1"), "https://x.example.com/sub");
  assert.equal(normalizeBaseUrl("http://127.0.0.1:3000"), "http://127.0.0.1:3000");
  assert.throws(() => normalizeBaseUrl("http://example.com"), /HTTPS/);
  assert.throws(() => normalizeBaseUrl("https://user:pw@example.com"), /账号密码/);
});

test("cookie jar stores, replaces and expires cookies", () => {
  const jar = new CookieJar();
  const headers = (lines) => ({ getSetCookie: () => lines });
  jar.absorb(headers(["session=abc; Path=/; HttpOnly", "new_api_refresh=r1; Path=/api/user/auth"]));
  assert.equal(jar.get("session"), "abc");
  assert.equal(jar.header(), "session=abc; new_api_refresh=r1");
  jar.absorb(headers(["session=; Max-Age=0"]));
  assert.equal(jar.get("session"), "");
  assert.deepEqual(new CookieJar(jar.toJSON()).toJSON(), { new_api_refresh: "r1" });
});

test("daily schedule respects the configured time zone", () => {
  const tz = "Asia/Shanghai";
  const now = Date.parse("2026-12-08T00:30:00Z"); // 08:30 in Shanghai
  const later = nextRunAt("09:15", tz, now, 0);
  assert.equal(new Date(later).toISOString(), "2026-12-08T01:15:00.000Z");
  const tomorrow = nextRunAt("08:00", tz, now, 0);
  assert.equal(new Date(tomorrow).toISOString(), "2026-12-09T00:00:00.000Z");
  const jittered = nextRunAt("09:15", tz, now, 10, () => 0.99);
  assert.equal(new Date(jittered).toISOString(), "2026-12-08T01:25:00.000Z");
  assert.equal(zonedToUtc({ year: 2026, month: 7, day: 1, hour: 12, minute: 0 }, "America/New_York"),
    Date.parse("2026-07-01T16:00:00Z"));
  assert.equal(dayKey(now, tz), "2026-12-08");
  assert.equal(parseClock("24:00"), null);
});

test("New API password envelope decrypts with the reference scheme", () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const pem = publicKey.export({ type: "spki", format: "pem" });
  const { password_encrypted: envelope, encryption_key_id: kid } = encryptPassword("p@ss 密码", { kid: "k1", publicKey: pem });
  assert.equal(kid, "k1");
  const [version, wrapped, nonce, sealed] = envelope.split(".");
  assert.equal(version, "v2");
  const key = crypto.privateDecrypt({
    key: privateKey, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256", oaepLabel: Buffer.from("password-v2"),
  }, Buffer.from(wrapped, "base64"));
  const body = Buffer.from(sealed, "base64");
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(nonce, "base64"));
  decipher.setAAD(Buffer.from("password-v2:k1"));
  decipher.setAuthTag(body.subarray(body.length - 16));
  const plain = Buffer.concat([decipher.update(body.subarray(0, body.length - 16)), decipher.final()]).toString("utf8");
  assert.equal(plain, "p@ss 密码");
});
