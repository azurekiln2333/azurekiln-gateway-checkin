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
             refreshable: bool, lastRefreshAt: ISO|null, lastLoginAt: ISO|null },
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
check-in cycle. When the site omits the times, the server fills them from the local
confirmation time and the next midnight in `settings.timezone`, so the detail view always
has something to render (missing values are shown as `—` in the UI).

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
| POST | /api/accounts/:id/status | – | `{ account }` || POST | /api/accounts/:id/checkin | `{ turnstile? }` | `{ account }` |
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

`code` on `/api/accounts/:id/login` accepts a 6–8 digit authenticator code **or** an alphanumeric
recovery code (for example `ABCD-EF12`), matching the reference `VerifyTwoFactorCode()`. Anything
else is refused locally with `400` before reaching the site.

`POST /api/accounts/preview` checks credentials without storing anything: it builds an ephemeral
account, reads the live status and returns it. The account is never written to `state.json`, no
activity entry is recorded, and a rotated token is discarded with the request. `POST
/api/accounts/checkin-once` does the same for a single manual check-in: it reads the status, submits
one check-in when eligible, reports the reward, and still writes nothing. Together they cover the
“query / check in without saving” path the previous page offered.

## Import and export

`GET /api/export` is the only endpoint that returns plaintext credentials, and only when the user
explicitly asks for it. The response sets `Content-Disposition: attachment` and contains:```
{ format: "gateway-checkin-accounts", version: 2, exportedAt,
  accounts: [
    { provider: "chatflows", site: "https://ai.chatflowsai.com", id, name, email,
      token, refresh_token? },
    { provider: "newapi", site, id, name, email, username, password } ] }
```

`POST /api/import` validates the whole document before writing anything: `file` is the JSON text
(≤2 MiB, ≤1000 accounts). Any invalid record, wrong format/version, or duplicate identity returns
`400` and leaves the existing data untouched (neither memory nor `state.json` change). Mapping:
`provider: "chatflows"` is the Sub2API gateway label (its canonical site `https://ai.chatflowsai.com`
is used when a record omits `site`; explicit sites such as gogo/omniai are kept) and becomes a token
account (`token` → access token, `refresh_token` → refresh token); `provider: "newapi"` creates a
New API site per address and becomes an account-password account. Sites are created on demand and
reused by gateway + base URL. Duplicates are matched by **site + username/user ID**:
`policy: "skip"` (default) keeps the existing account, `policy: "replace"` overwrites it. Imported
accounts start with the scheduled check-in disabled.

`accounts[].id` is the upstream account ID when the account was verified, otherwise the local
account id; both are accepted on import, so an export always re-imports. Legacy records without a
`site` fall back to `https://ai.chatflowsai.com` for the `chatflows` provider.

AccountInput
```
{ label?, enabled?, authMode?, username?, userId?,
  password?, totp?, accessToken?, refreshToken?,   // omitted or "" keeps the stored value; null clears it
  schedule?: { enabled?, time?, jitter? },
  verify?: bool }                                  // default true: log in / validate right after saving
```
`verify = { ok: bool, message }` describes the post-save validation; the account is saved either way.
`totp` accepts a Base32 secret or an `otpauth://` URI.
