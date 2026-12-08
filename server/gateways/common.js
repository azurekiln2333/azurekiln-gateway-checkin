/**
 * Shared adapter contract.
 *
 * An adapter works on a mutable `session` object:
 *   { accessToken, refreshToken, cookies (CookieJar), expiresAt (ms|0),
 *     sessionId, userId, email, username }
 * plus read-only `creds` { authMode, username, password, totp, userId } and
 * `site` { baseUrl, info }. The engine persists whatever the adapter leaves in
 * the session after each call.
 */

export class GatewayError extends Error {
  /**
   * kind:
   *   auth      – credentials rejected or session gone; a re-login may help
   *   attention – needs a human (2FA without stored secret, Turnstile, passkey, banned)
   *   transient – network / rate limit / 5xx; try again later
   *   upstream  – any other upstream failure
   *   already   – already checked in for this period
   *   disabled  – check-in feature is off on this site
   */
  constructor(kind, message, extra = {}) {
    super(message);
    this.kind = kind;
    Object.assign(this, extra);
  }
}

export function fromUpstream(error) {
  if (error instanceof GatewayError) return error;
  if (error?.transient) return new GatewayError("transient", error.message);
  return new GatewayError("upstream", error?.message || "站点请求失败");
}

export function finiteNumber(value) {
  const number = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  return typeof number === "number" && Number.isFinite(number) ? number : null;
}

export function formatAmount(value, digits = 2) {
  const number = finiteNumber(value);
  if (number === null) return null;
  return new Intl.NumberFormat("zh-CN", { maximumFractionDigits: digits }).format(number);
}

export function isoOrNull(value) {
  if (value === null || value === undefined || value === "") return null;
  const date = typeof value === "number"
    ? new Date(value < 1e12 ? value * 1000 : value)
    : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}
