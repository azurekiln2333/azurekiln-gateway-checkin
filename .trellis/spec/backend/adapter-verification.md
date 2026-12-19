# Adapter verification and diagnostic boundaries

## 1. Scope / trigger

Applies to `server/gateways/newapi.js` and `sub2api.js` when forwarding a human
verification answer, exposing public widget metadata, or formatting an upstream
reason. The adapter owns consumption; Engine/routes own input validation,
operation lifetime, pending sessions and output redaction. These boundaries are
shared with the base and account-parity branches.

## 2. Signatures

- Input: `ctx.creds.turnstile?: string` is the **only** mutable answer field.
- Optional hooks: `ctx.rememberSecrets?.(...values)`, `ctx.safeMessage?.(text)`.
- New API: `POST /api/user/login`, `/api/user/login/2fa`,
  `/api/user/login/verify`, `/api/user/checkin` use encoded `?turnstile=`.
- Sub2API: `POST /api/v1/auth/login` uses optional JSON `turnstile_token`.
  `telegramStart(ctx)` may additionally read the public embed page on
  `https://oauth.telegram.org` (TLS verified, redirects refused, credential-free)
  to resolve numeric `bot_id`; `POST /api/v1/auth/telegram/login` consumes the
  one-shot `ctx.creds.telegram` and clears it synchronously before posting.
- Public metadata: `site.info.turnstileSiteKey` is a trimmed string, at most 256
  characters; missing/non-string upstream `turnstile_site_key` becomes `""`.
- Action metadata: `GatewayError('attention', message,
  {needTurnstile: true, turnstileKind: 'login'|'checkin'})`.

## 3. Contracts

Capture immediately at the protected POST construction, register the complete
answer, clear the shared input synchronously, and use only the captured local:

```js
const answer = turnstileOf(ctx); // read only; no hidden consumption state
ctx.rememberSecrets?.(answer);
ctx.creds.turnstile = "";
const path = withTurnstile("/api/user/checkin", answer);
```

Do not add `turnstileLogin`, consumption flags, a second options input, or an
Engine pre-clear before `authed`/status. GETs and refresh do not consume. A login
answer cannot be reused for an inline 2FA/flow POST or later check-in. A later
call may use a fresh answer on the same session/pending challenge. Sub2API omits
`turnstile_token` entirely when empty, retaining the legacy body shape.

Save a newly issued New API flow/legacy or Sub2API `temp_token` pending
challenge **before** an inline 2FA POST even when a code or stored TOTP is already
available. That POST may reject a wrong OTP, or correctly require a second answer
B after New API login consumed A. Keep the same flow/token/cookie and original
expiry for retry. The parity context reads pending without deleting and expires
it at the original deadline. Both adapters clear pending only after successful
`adopt`, covering internal login consumers too; never clear in failure/finally.
Prefer `ctx.clearPending()` when available. The pre-parity context has no clear
hook and its `takePending()` consumes on read, so call that existing operation as
the success-only compatibility fallback. Leaving a spent inline challenge there
makes later intentional login/automatic re-login reuse an obsolete factor instead
of a fresh password login. Do not replace the parity non-consuming read or its
explicit clear hook with this fallback. A pending request uses current
`code || totp(ctx.creds.totp)` without another password login. Missing manual code
returns `needCode` without an upstream request or answer consumption; a
New API second-factor Turnstile refusal also sets `needCode:true` when no stored
seed exists, so UI supplies the current code plus fresh B. Never store the code.
Old no-code-only registration loses this continuation.

For unknown Sub2API user-route check-in `reason`, call `ctx.safeMessage` on the
**full** string, then `cleanMessage`, then `.slice(0, 80)`. Shortening first can
expose a partial secret that the operation registry cannot identify. Retain
existing duplicate, `OK` and `claimed_today` behavior.

Sub2API `redeem` uses GET/POST `/api/v1/redeem/checkin`, the existing Bearer and
`X-User-UI-Request: 1` headers, and no POST body. Discover only with GET. Require
Boolean `checked_in`, finite nonnegative `reward`, and valid optional date/balance;
zero reward disables eligibility. Preserve upstream date without inventing a
reset timestamp. Previously stored null capability may recheck this new GET;
HTTP 404/405 mean absent even with a JSON error body, preserving external-only
status and safe route fallback.
Never retry a duplicate, unconfirmed or uncertain POST, or change auth/checkpoint
semantics to support this route.

A public sitekey is not a hostname allowlist or a credential. Do not claim a
working panel widget without upstream hostname authorization/verification
compatibility or a supported original-site return handshake. The user-approved
lightweight installed-browser extension may render its independent widget on the
original site, with narrow bound result IPC; it must not activate the upstream
callback/submit, read credentials/cookies/storage or bundle a browser engine.
Actual cross-IP/session redemption remains an acceptance gate. Pasted answers
and synthetic widgets are not evidence of a real user-completed challenge.

## 4. Validation and error matrix

| Condition | Required behavior |
| --- | --- |
| Ordinary GET / refresh | Leave answer available; do not append it. |
| Encryption capability fails before login POST | No POST; do not consume answer. |
| Protected POST constructed | Remember full answer before clearing; fetch sees empty input. |
| POST rejected / 401 / network failure | Answer stays consumed; never restore/replay it. |
| Inline 2FA after password POST | Store pending first; second POST has no old answer and can request B without losing the challenge. |
| Later pending-2FA call with new answer | Use same pending record/expiry/cookie and new answer, not another password login; consumer clears only after success. |
| Successful adoption under legacy destructive pending context | Fall back to `takePending()` only when no clear hook exists; a later intentional login starts one fresh password flow. |
| Standard check-in lacks answer | Current adapter sends one no-answer POST; upstream Turnstile rejection becomes attention. Do not weaken no-reuse assertions. |
| Unknown reason includes a short/non-ASCII/long secret | Full-string sanitizer sees it before cleanup/limits; output remains bounded. |
| Sitekey missing or not a string | Public empty string, never arbitrary object coercion. |

## 5. Good / base / bad cases

- Good: login consumes A, GET status preserves the authenticated session,
  check-in requests a fresh answer, later B finishes check-in with no extra login.
- Base: legacy contexts lack optional hooks; ordinary no-answer requests keep
  their original URL/body and behavior.
- Bad: reusing A across login and check-in; clearing before a status-triggered
  login can use it; showing a third-party widget under an unauthorized hostname;
  redacting only `reason.slice(0, 80)`.

## 6. Required tests

- `test/adapter-contracts.test.js`: all four New API POSTs, optional hooks,
  rejection/401/network outcomes, special-character encoding, GET/refresh
  preservation, inline and pending 2FA, password/token sessions and no extra login.
- Same file: complete reason reaches `safeMessage`; short/non-ASCII secrets cross
  the 80-character boundary, long tokens cross 200; compatibility cases unchanged.
- `test/adapter-auth-continuation.test.js`: actual missing-B rejection followed by
  fresh-B success for both families and explicit/TOTP codes; password count one,
  same flow/cookie/expiry, no A reuse, missing-code zero-request preservation of B,
  current TOTP re-evaluation and adapter success-only pending cleanup in both
  gateways. Initial Sub2API password-to-inline-OTP rejection must preserve its
  issued `temp_token`, not just a challenge supplied at test setup. Three legacy
  destructive-context cases cover success cleanup and a fresh second login for
  New API flow/legacy and Sub2API; the original integrated Sub2API automatic
  re-login regression must remain green.
- `test/sub2api-turnstile.test.js`: JSON single consumption, absent-field
  compatibility, fresh retry, non-echoing attention metadata, pending 2FA and
  typed public sitekey projection for both gateways.
- Integration must preserve the Alice/Bob identity-mark regression. Base account
  credential replacement owns that repair; do not skip it or patch another
  worker's Engine/index in the adapter branch.
- Run every executable validation only on GitHub-hosted Actions; inspect with
  `gh`. No local tests/builds/analyzers/installs/package or artifact downloads.

## 7. Wrong vs correct

```js
// Wrong: retains a reusable input and loses full secret identity before masking.
withTurnstile(path, ctx.creds.turnstile);
cleanMessage(reason.slice(0, 80));

// Correct: capture, remember, clear, then construct; sanitize before shortening.
const answer = turnstileOf(ctx);
ctx.rememberSecrets?.(answer);
ctx.creds.turnstile = "";
withTurnstile(path, answer);
const safeReason = ctx.safeMessage?.(reason) ?? reason;
cleanMessage(safeReason).slice(0, 80);
```
