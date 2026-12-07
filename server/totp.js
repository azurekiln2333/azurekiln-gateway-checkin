import crypto from "node:crypto";

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

/** Accept a Base32 secret or an otpauth:// URI; return the normalized Base32 secret. */
export function normalizeTotpSecret(input) {
  let value = String(input ?? "").trim();
  if (!value) return "";
  if (/^otpauth:\/\//i.test(value)) {
    let url;
    try {
      url = new URL(value);
    } catch {
      throw new TypeError("两步验证链接格式不正确");
    }
    value = url.searchParams.get("secret") || "";
  }
  value = value.replace(/[\s-]/g, "").replace(/=+$/, "").toUpperCase();
  if (!value || !/^[A-Z2-7]+$/.test(value) || value.length < 16) {
    throw new TypeError("两步验证密钥应为 Base32 字符串（至少 16 位）或 otpauth:// 链接");
  }
  return value;
}

function base32Decode(secret) {
  let bits = 0;
  let value = 0;
  const out = [];
  for (const char of secret) {
    value = (value << 5) | ALPHABET.indexOf(char);
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** RFC 6238 TOTP, SHA-1, 6 digits, 30-second step (the authenticator-app default). */
export function totp(secret, now = Date.now(), step = 30, digits = 6) {
  const key = base32Decode(normalizeTotpSecret(secret));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(now / 1000 / step)));
  const hmac = crypto.createHmac("sha1", key).update(counter).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const code = (hmac.readUInt32BE(offset) & 0x7fffffff) % 10 ** digits;
  return String(code).padStart(digits, "0");
}
