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
  attention: string | null,      // needs human action (2FA without secret, Turnstile, wrong password)
  history: [ { at, kind: "checkin"|"login"|"refresh"|"status", ok: bool, message } ]  // newest first, ≤30
}
```

Status
```
{ checkedIn: bool, canCheckin: bool, enabled: bool,
  balanceText: string|null, todayRewardText: string|null, rewardRangeText: string|null,
  periodKey: string|null, checkedInAt: ISO|null, nextResetAt: ISO|null, message: string|null }
```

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
| PUT | /api/accounts/:id | AccountInput (partial) | `{ account, verify }` |
| DELETE | /api/accounts/:id | – | `{ ok: true }` |
| POST | /api/accounts/:id/status | – | `{ account }` |
| POST | /api/accounts/:id/checkin | – | `{ account }` |
| POST | /api/accounts/:id/login | – | `{ account }` (password re-login; token mode refreshes) |
| POST | /api/accounts/:id/refresh | – | `{ account }` |
| POST | /api/checkin-all | – | `202 { batch }` (runs in background) |

`meta = { version, now, timezone, authRequired, authed }`. When `authRequired && !authed`,
every other endpoint answers 401 `AUTH_REQUIRED` and `/api/state` returns only `{ meta }`.

`settings = { timezone }` (IANA name, default `Asia/Shanghai`).

`batch = { running: bool, total, done, startedAt, finishedAt, results: [{ accountId, result, message }] }`.

AccountInput
```
{ label?, enabled?, authMode?, username?, userId?,
  password?, totp?, accessToken?, refreshToken?,   // omitted or "" keeps the stored value; null clears it
  schedule?: { enabled?, time?, jitter? },
  verify?: bool }                                  // default true: log in / validate right after saving
```
`verify = { ok: bool, message }` describes the post-save validation; the account is saved either way.
`totp` accepts a Base32 secret or an `otpauth://` URI.
