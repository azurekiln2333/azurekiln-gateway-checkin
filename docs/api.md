# Local HTTP API contract

The Node server (`server/`) serves the built Vue app (`web/dist`) and this JSON API.
All bodies are JSON (`Content-Type: application/json`). Errors use HTTP status plus
`{ "error": { "code": "STRING_CODE", "message": "中文说明" } }`.
Secrets (password, TOTP secret, access/refresh tokens, cookies) are write-only: the API
never returns them, only `has.*` booleans.

## Types

Site
```
{ id, gateway: "sub2api" | "newapi", name, baseUrl, createdAt,
  info: { systemName?, turnstile?: bool, passwordLogin?: bool, encryption?: bool, quotaPerUnit?: number } }
```

Account
```
{ id, siteId, label, enabled: bool, createdAt,
  authMode: "password" | "token",
  username,                      // sub2api: email; newapi: username; "" in token mode
  userId,                        // newapi token mode input; otherwise verified identity id or ""
  has: { password, totp, accessToken, refreshToken, cookies },   // booleans
  session: { state: "valid" | "expiring" | "expired" | "none", expiresAt: ISO|null,
             autoRenew: "refresh"|"password"|"refresh+password"|null,
             lastRefreshAt: ISO|null, lastLoginAt: ISO|null },
  schedule: { enabled: bool, time: "HH:MM", jitter: 0..120 },     // minutes of random delay
  nextRunAt: ISO|null,
  identity: { userId, email, username } | null,
  status: Status | null, statusAt: ISO|null,
  lastRun: { at, result: "success"|"already"|"unavailable"|"failed"|"attention",
             message, rewardText: string|null, source: "manual"|"schedule"|"batch" } | null,
  attention: string | null,      // needs human action (2FA without secret, wrong password)
  needCode: boolean,             // a stashed 2FA challenge is still pending
  needTurnstile: boolean,        // the site demands a one-shot Turnstile check
  turnstileKind: "login"|"checkin"|null,
  busy: boolean,                 // a serialized action is running for this account
  history: [ { at, kind: "checkin"|"login"|"refresh"|"status", ok: bool, message } ],  // newest first, ≤30
  checkins: [ { at, day: "YYYY-MM-DD", periodKey, rewardText: string|null } ],  // confirmed, newest first, ≤30
  lastCheckedInAt: ISO|null
}
```

Status
```
{ checkedIn: bool, canCheckin: bool, enabled: bool,
  balanceText: string|null, todayRewardText: string|null, rewardRangeText: string|null,
  periodKey: string|null, checkedInAt: ISO|null, nextResetAt: ISO|null, message: string|null,
  monthRecords: [ { date: "YYYY-MM-DD", rewardText: string|null } ],  // site-published month, newest first
  lastCheckinDate: "YYYY-MM-DD"|null }
```

`status.periodKey`, `status.checkedInAt` and `status.nextResetAt` describe the current
check-in cycle. Only an observed successful check-in supplies a local `checkedInAt`
when the site omits it. Unknown `periodKey` / `nextResetAt` stay `null` and render
as `—`; panel midnight is never presented as an upstream reset. A real upstream
reset bounds status freshness. Without it, the UI treats current eligibility as a
60-second cache and refreshes stale details; upstream day keys remain historical
facts rather than a declaration of the site's timezone.

Activity event: `{ id, at, accountId, siteId, kind, ok, message }` (newest first, ≤200).

## Endpoints

| Method | Path | Body | Response |
| --- | --- | --- | --- |
| GET | /api/health | – | `{ ok: true }` |
| GET | /api/state | – | `{ meta, settings, sites, accounts, activity, batch }` |
| POST | /api/auth/login | `{ password }` | `{ ok: true }` (sets HttpOnly cookie) |
| POST | /api/auth/logout | – | `{ ok: true }` |
| PUT | /api/settings | `{ timezone }` | `{ settings }` |
| POST | /api/sites/probe | `{ gateway, baseUrl }` | `{ baseUrl, name, info }` |
| POST | /api/sites | `{ gateway, baseUrl, name? }` | `{ site }` |
| PUT | /api/sites/:id | `{ name?, baseUrl? }` | `{ site }` |
| DELETE | /api/sites/:id | – | `{ ok: true }` (also deletes its accounts) |
| POST | /api/accounts | AccountInput + `{ siteId }` | `{ account, verify }` |
| POST | /api/accounts/preview | AccountInput + `{ siteId }` | `{ status, ok, message, needCode, needTurnstile, turnstileKind }` |
| POST | /api/accounts/checkin-once | AccountInput + `{ siteId }` | `{ status, ok, message, rewardText, checkedInAt, needCode, needTurnstile, turnstileKind }` |
| PUT | /api/accounts/:id | AccountInput (partial) | `{ account, verify }` |
| DELETE | /api/accounts/:id | – | `{ ok: true }` |
| POST | /api/accounts/:id/status | – | `{ account, ok, message }` |
| POST | /api/accounts/:id/checkin | `{ turnstile? }` | `{ account }` |
| POST | /api/accounts/:id/login | `{ code?, turnstile? }` | `{ account }` |
| POST | /api/accounts/:id/refresh | `{ turnstile? }` | `{ account }` |
| POST | /api/checkin-all | – | `202 { batch }` (runs in background) |
| GET | /api/export | – | account file (see below) |
| POST | /api/import | `{ file, policy? }` | `{ added, updated, skipped, total }` |

`meta = { version, now, timezone, authRequired, authed }`. When `authRequired && !authed`,
every other endpoint answers 401 `AUTH_REQUIRED` and `/api/state` returns only `{ meta }`.

`settings = { timezone }` (IANA name, default `Asia/Shanghai`).

`batch = { running: bool, total, done, startedAt, finishedAt, results: [{ accountId, siteId, label, siteName, gateway, currentLabel, result, message, rewardText: string|null, at }] }`.
Each account appends one result as it is processed, which the UI shows as an expandable list.

`turnstile` is forwarded for **every** auth mode, including `token`. The New API
check-in middleware guards check-in as well as login, so a token account still
needs a human result; refusing it would drop a capability the previous page had.

`code` on save, preview, checkin-once and `/api/accounts/:id/login` accepts an
authenticator code or an alphanumeric recovery code (for example `ABCD-EF12`).
After trim it must match `[A-Za-z0-9][A-Za-z0-9-]{3,62}`; non-string or malformed
input returns `400` before state/upstream changes. The upstream decides whether
the supplied code is valid. Wrong codes preserve a still-live pending challenge.

`turnstile` is optional on save, login, refresh, check-in and the unsaved endpoints.
After trim it is at most 4096 characters, without whitespace or control characters;
invalid values return `400` before saving. It travels only as `ctx.creds.turnstile`
and is cleared after the operation; each protected adapter POST consumes it once.
Login and check-in require separate fresh answers. There is no second login-answer
field. A real interactive Web dialog is **not yet integrated**: hostname
sitekey authorization or a legitimate original-site return-window protocol must
be established first. The existing paste field does not meet that acceptance.

`POST /api/accounts/preview` and `/api/accounts/checkin-once` operate without
writing an account, Store notes, activity or state.json. They retain a bounded
process-local session for at most five minutes (64 slots) to continue 2FA and
separate login/check-in human challenges. The binding includes authenticated
caller, gateway, normalized site and original credentials; without a management
password an HttpOnly SameSite=Strict `gc_ephemeral` browser cookie separates
caller. The cookie is refreshed per request without extending a context's absolute
five-minute lifetime; completing one credential-bound operation does not erase
another context's browser identity. Transient code/turnstile values are excluded from the binding. Reuse the
same original credential body to continue; wrong codes may retry the pending
challenge without re-submitting the password. Successful preview can feed the
one-off check-in. A completed one-off check-in discards its context; expiration,
server shutdown or a changed caller/site/credential binding cannot reuse it.

Unsaved responses contain only public status/attention facts, never upstream
access/refresh/cookie/flow/session material. Same-binding operations serialize;
capacity exhaustion returns `503 EPHEMERAL_CAPACITY`. The single check-in POST is
not repeated after an uncertain timeout: a status read confirms the result.

## Import and export

`GET /api/export` is the only endpoint that returns plaintext credentials, and only when the user
explicitly asks for it. The response sets `Content-Disposition: attachment` and contains:
```
{ format: "gateway-checkin-accounts", version: 2, exportedAt,
  accounts: [
    { provider: "chatflows"|"newapi", site, id, name, email, username,
      auth_mode: "password"|"token", user_id?, password?, token?, refresh_token?, totp? } ] }
```

The v2 extension preserves both gateways' primary auth mode and every configured
password/TOTP/access/refresh credential (including password fallback on token
accounts). Cookies, pending challenges and session IDs are not portable inputs.
The original legacy v2 provider-specific records are still accepted: omitted
`auth_mode` means password for New API with a password, token for New API with
only a token, and token for Chatflows. Sub2API refresh-only token accounts are
supported; New API token mode also requires its numeric `user_id` or numeric id.
Passwords and legacy New API usernames retain exact bytes (1–8192 characters,
including spaces), and labels retain the legacy 60-character limit. TOTP is
normalized as on account input. Successful v1 browser migration leaves
`chatflows-checkin.accounts.v1` byte-for-byte unchanged as the rollback backup;
successful v2 browser-copy cleanup retains its existing behavior.

`POST /api/import` validates the whole document before writing anything: `file` is the JSON text
(≤2 MiB, ≤1000 accounts). Any invalid record, wrong format/version, or duplicate identity returns
`400` and leaves the existing data untouched (neither memory nor `state.json` change). Mapping:
`provider: "chatflows"` is the Sub2API gateway label (its canonical site `https://ai.chatflowsai.com`
is used when a record omits `site`; explicit sites such as gogo/omniai are kept).
Legacy Chatflows records map `token` / `refresh_token` to token credentials and
legacy New API records map username/password to password credentials. Explicit
`auth_mode` and the extended credential fields above preserve current supported
modes. Sites are created on demand and reused by gateway + base URL. Duplicate matching prefers a known upstream ID
across auth modes; conflicting known IDs remain distinct even if usernames match.
Without that fact, matching falls back to compatible username/local export ID.
`policy: "skip"` (default) keeps existing objects and retry/nextRunAt unchanged;
`replace` clears old verified identity/session while preserving the existing
schedule/retry deadline. Only new imported accounts start with scheduling disabled.

The import parses/validates the complete document, acquires a structure-write lock,
then stable-sorted account locks and recalculates matches from live objects. It
submits detached sealed replacements and unchanged live references through
`Store.commitAccounts({sites,accounts})`; successful durable rename precedes live
publication and same-ID objects retain identity. A failed candidate submission
publishes no live arrays/objects or pending-state changes. Account create/update/
delete and site structural writes share that serialization boundary. This requires
the base Store candidate API; there is no unsafe swap-before-save fallback.

`accounts[].id` is the upstream account ID when the account was verified, otherwise the local
account id; both are accepted on import, so an export always re-imports. Legacy records without a
`site` fall back to `https://ai.chatflowsai.com` for the `chatflows` provider.

AccountInput
```
{ label?, enabled?, authMode?, username?, userId?,
  password?, totp?, accessToken?, refreshToken?,   // omitted or "" keeps the stored value; null clears it
  code?, turnstile?,                               // transient verification inputs; never stored
  schedule?: { enabled?, time?, jitter? },
  verify?: bool }                                  // default true: log in / validate right after saving
```
`verify = { ok: bool, message, needCode?, needTurnstile?, turnstileKind? }` describes
post-save validation; a successful durable save is kept even when upstream
verification fails. Save routes already holding the account lock use
`engine.verifyUnlocked`; standalone `verify` acquires the lock itself.
`totp` accepts a Base32 secret or an `otpauth://` URI.
