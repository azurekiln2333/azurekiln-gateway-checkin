import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const PREFIX = "enc:v1:";

/**
 * AES-256-GCM field encryption. Every stored secret (passwords, TOTP secrets,
 * tokens, cookies) goes through seal/open so data/state.json never holds plaintext.
 */
export class SecretBox {
  constructor(key) {
    if (!Buffer.isBuffer(key) || key.length !== 32) throw new Error("secret key must be 32 bytes");
    this.key = key;
  }

  static load(dataDir, configured = "") {
    if (configured) {
      const key = Buffer.from(configured, "base64");
      if (key.length !== 32) throw new Error("APP_SECRET must be a base64 encoded 32-byte key");
      return new SecretBox(key);
    }
    const file = path.join(dataDir, "secret.key");
    if (fs.existsSync(file)) {
      const key = Buffer.from(fs.readFileSync(file, "utf8").trim(), "base64");
      if (key.length !== 32) throw new Error(`${file} is not a base64 encoded 32-byte key`);
      return new SecretBox(key);
    }
    fs.mkdirSync(dataDir, { recursive: true });
    const key = crypto.randomBytes(32);
    fs.writeFileSync(file, `${key.toString("base64")}\n`, { mode: 0o600 });
    return new SecretBox(key);
  }

  seal(value) {
    if (value === null || value === undefined || value === "") return "";
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", this.key, iv);
    const body = Buffer.concat([cipher.update(String(value), "utf8"), cipher.final()]);
    return PREFIX + Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64");
  }

  open(sealed) {
    if (!sealed) return "";
    if (!String(sealed).startsWith(PREFIX)) throw new Error("unsupported secret format");
    const raw = Buffer.from(String(sealed).slice(PREFIX.length), "base64");
    const decipher = crypto.createDecipheriv("aes-256-gcm", this.key, raw.subarray(0, 12));
    decipher.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("utf8");
  }
}

export function randomId(prefix) {
  return `${prefix}_${crypto.randomBytes(6).toString("hex")}`;
}

export function constantTimeEqual(a, b) {
  const left = crypto.createHash("sha256").update(String(a)).digest();
  const right = crypto.createHash("sha256").update(String(b)).digest();
  return crypto.timingSafeEqual(left, right);
}
