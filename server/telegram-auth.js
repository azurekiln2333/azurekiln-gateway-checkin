/**
 * Telegram Login helpers for Sub2API forks that accept the Telegram Login Widget
 * result at `POST /api/v1/auth/telegram/login` (e.g. ChatflowsAI).
 *
 * Telegram's redirect mode returns to `return_to#tgAuthResult=<base64url JSON>`
 * (see telegram-widget.js `haveTgAuthResult`). The result is signed by Telegram
 * and carries no upstream cookie/state binding, so the panel can submit it
 * itself and receive its own token pair. It is a short-lived bearer credential:
 * callers must treat it like a password and never persist or echo it.
 *
 * Pure module: no I/O.
 */

export const TELEGRAM_ORIGIN = "https://oauth.telegram.org";
export const BOT_USERNAME = /^[A-Za-z][A-Za-z0-9_]{3,31}$/;

const MAX_INPUT = 8192;
const MAX_AGE_MS = 24 * 3600 * 1000;
const MAX_SKEW_MS = 5 * 60 * 1000;
const RESULT_PARAM = /[#?&]tgAuthResult=([A-Za-z0-9_=-]+)/;
const BASE64URL = /^[A-Za-z0-9_-]+={0,2}$/;
const HASH = /^[0-9a-f]{64}$/;
const USERNAME = /^[A-Za-z0-9_]{1,64}$/;
const BOT_ID = /TWidgetLogin\.init\(\s*['"]widget_login['"]\s*,\s*(\d{4,20})\s*,/;

const INVALID = "Telegram 授权结果格式不正确：请粘贴授权后浏览器地址栏的完整网址";

function invalid(message = INVALID) {
  return new TypeError(message);
}

function decodeResult(encoded) {
  if (!BASE64URL.test(encoded)) throw invalid();
  const normalized = encoded.replace(/=+$/, "").replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
  let parsed;
  try {
    parsed = JSON.parse(Buffer.from(padded, "base64").toString("utf8"));
  } catch {
    throw invalid();
  }
  return parsed;
}

function integerField(value) {
  if (typeof value === "number" && Number.isSafeInteger(value)) return value;
  if (typeof value === "string" && /^\d{1,16}$/.test(value)) {
    const number = Number(value);
    if (Number.isSafeInteger(number)) return number;
  }
  return null;
}

function optionalText(value, max) {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string" || value.length > max || /[\u0000-\u001f\u007f]/.test(value)) throw invalid();
  return value;
}

/**
 * Parse a pasted Telegram result: the full returned address, the bare
 * base64url `tgAuthResult` value, or the decoded JSON object text.
 * Returns only the fields the upstream SPA forwards. Errors never echo input.
 */
export function parseTelegramAuth(input, { now = Date.now() } = {}) {
  if (typeof input !== "string") throw invalid();
  const raw = input.trim();
  if (!raw || raw.length > MAX_INPUT) throw invalid();
  let data;
  if (raw.startsWith("{")) {
    try {
      data = JSON.parse(raw);
    } catch {
      throw invalid();
    }
  } else {
    const match = raw.match(RESULT_PARAM);
    data = decodeResult(match ? match[1] : raw);
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) throw invalid();

  const id = integerField(data.id);
  const authDate = integerField(data.auth_date);
  if (id === null || id <= 0 || authDate === null || authDate <= 0) throw invalid();
  if (typeof data.hash !== "string" || !HASH.test(data.hash)) throw invalid();
  const firstName = optionalText(data.first_name, 256);
  if (!firstName) throw invalid();
  const lastName = optionalText(data.last_name, 512);
  const username = optionalText(data.username, 64);
  if (username !== undefined && !USERNAME.test(username)) throw invalid();
  const photoUrl = optionalText(data.photo_url, 512);
  if (photoUrl !== undefined) {
    let url;
    try {
      url = new URL(photoUrl);
    } catch {
      throw invalid();
    }
    if (url.protocol !== "https:") throw invalid();
  }
  const authMs = authDate * 1000;
  if (authMs - now > MAX_SKEW_MS) throw invalid();
  if (now - authMs > MAX_AGE_MS) throw invalid("Telegram 授权结果已过期，请重新授权");

  const result = { id, first_name: firstName };
  if (lastName !== undefined) result.last_name = lastName;
  if (username !== undefined) result.username = username;
  if (photoUrl !== undefined) result.photo_url = photoUrl;
  result.auth_date = authDate;
  result.hash = data.hash;
  return result;
}

/** Every string a parsed result or its raw input could leak through. */
export function telegramSecrets(raw, auth) {
  const values = [typeof raw === "string" ? raw.trim() : ""];
  if (auth) {
    values.push(auth.hash, JSON.stringify(auth));
    const match = typeof raw === "string" ? raw.match(RESULT_PARAM) : null;
    if (match) values.push(match[1]);
  }
  return values.filter(Boolean);
}

export function telegramEmbedUrl({ botUsername, siteOrigin, origin = TELEGRAM_ORIGIN }) {
  const url = new URL(`/embed/${encodeURIComponent(botUsername)}`, origin);
  url.searchParams.set("origin", siteOrigin);
  url.searchParams.set("request_access", "write");
  return url.toString();
}

export function telegramAuthUrl({ botId, siteOrigin, returnTo, origin = TELEGRAM_ORIGIN }) {
  const url = new URL("/auth", origin);
  url.searchParams.set("bot_id", String(botId));
  url.searchParams.set("origin", siteOrigin);
  url.searchParams.set("request_access", "write");
  url.searchParams.set("return_to", returnTo);
  return url.toString();
}

/** Numeric bot id from Telegram's public embed page, or null (domain rejected / layout changed). */
export function botIdFromEmbed(html) {
  if (typeof html !== "string") return null;
  const match = html.match(BOT_ID);
  return match ? match[1] : null;
}
