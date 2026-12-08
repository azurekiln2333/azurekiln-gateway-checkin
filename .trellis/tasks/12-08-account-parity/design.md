# Account parity — technical design

Scope: restore the legacy page (`37761be`, `public/index.html` + `app.js` +
`accounts.js` + `server.py`/`providers.py`) behaviour that the Node/Vue rewrite
dropped, without adding new product surface. Only the two gateways
(`sub2api`, `newapi`) and the fixed gateway → site → account hierarchy exist.

## Owned review items

| Item | Review finding | Where it is addressed |
| --- | --- | --- |
| R08 | Legacy browser accounts never migrated | `web/src/components/TransferDialog.vue` (`readLegacy`, `migrateLegacy`) reusing `POST /api/import` |
| R10 | New API one-shot Turnstile input and forwarding removed | `server/gateways/newapi.js` (`withTurnstile`, `turnstileRequired`), `server/index.js` (`turnstileValue`, `actionTurnstile`), `web/src/components/AccountDetail.vue` |
| R11 | Recovery code rejected before reaching the site | `server/index.js` (`/api/accounts/:id/login` code validation), `web/src/components/CodeDialog.vue` |
| R16 | New API status staleness judged by the panel time zone | `web/src/state.js` (`freshStatus`, `checkedToday`) |
| R19 | Upstream cycle / check-in time / next reset not rendered | `web/src/components/AccountDetail.vue`, `server/engine.js` (`completePeriod`, `nextResetAt`) |
| R20 | Narrow screen hides the only site edit entry | `web/src/styles.css` (`@media (max-width: 900px)` `.nav-item .edit`) |
| R21 | Import / export and duplicate policy missing | `GET /api/export`, `POST /api/import` in `server/index.js`, `web/src/components/TransferDialog.vue` |
| R22 | One-off “query / manual check-in without saving” removed | `POST /api/accounts/preview`, `POST /api/accounts/checkin-once`, `web/src/components/AccountDialog.vue` (`queryOnce`, `checkinOnce`) |

Out of scope by ownership: R09, R17, R18 belong to p5; the
`server/gateways/sub2api.js` reward-text hunk was withdrawn from this branch.
The Turnstile contract below is the agreed cross-branch interface.

## Turnstile contract (shared with p5 and the reviewer)

One canonical path, so no branch invents a second shape:

1. **Route body** — `turnstile?: string` on `POST /api/accounts/:id/login`,
   `POST /api/accounts/:id/checkin`, `POST /api/accounts/:id/refresh`, the
   save-time `POST`/`PUT /api/accounts`, and the one-off `preview` /
   `checkin-once` endpoints. Validated by `turnstileValue()`: optional, `≤4096`
   chars after trim, no whitespace and no control characters; `400 BAD_REQUEST`
   otherwise.
   The value is forwarded for **every** auth mode. The New API check-in
   middleware guards check-in as well as login, so a `token`-mode account still
   needs a human result; refusing it would remove a capability the legacy page had.
2. **Engine context** — the value is written to `ctx.creds.turnstile` right after
   `engine.context(account)`. It lives only inside that operation; `engine.persist`
   never copies it, so it is absent from `state.json` and from `engine.view`.
   `ctx.rememberSecrets(...)` includes the answer so base message redaction covers
   it, and the field is reset when the operation ends.
3. **Adapter** — `server/gateways/newapi.js` builds the upstream URL with
   `withTurnstile(path, ctx.creds.turnstile)`, appending `?turnstile=<encoded>`
   (or `&turnstile=` when the path already has a query). This matches
   `middleware/turnstile-check.go`, which reads `c.Query("turnstile")`.
4. **Detection** — a `Turnstile`-shaped upstream failure raises
   `GatewayError("attention", …, { needTurnstile: true, turnstileKind: "login" | "checkin" })`.
   `engine.setAttention` stores `needTurnstile` / `turnstileKind`; `engine.view`
   exposes `needTurnstile`, `turnstileKind` (and `needCode` for 2FA).
5. **Frontend** — `AccountDetail.vue` shows the paste field only while
   `account.needTurnstile` is true and sends `{ turnstile }` to the operation named
   by `turnstileKind`. The value is cleared from the input after the call.
6. **Never echoed** — the token appears in no response body, log line or
   `history` / `activity` entry; tests assert `GET /api/state` does not contain it.

## Boundaries

- **Storage.** No new persisted fields beyond `account.checkins` and
  `account.lastCheckedInAt`; both are capped (`MAX_CHECKINS = 60`). Import writes
  through one `store.save()` after the whole document validated, so a rejected
  file changes neither memory nor `state.json`.
- **Secrets.** `GET /api/state` keeps returning only `has.*` booleans.
  `GET /api/export` is the single endpoint that returns plaintext credentials and
  only on explicit request. Turnstile answers, recovery codes and preview
  credentials are never persisted.
- **One-shot verification.** A Turnstile answer travels as the upstream
  `?turnstile=` query parameter for exactly one call. It is not stored on the
  account, so a retry needs a fresh value. The preview endpoint deliberately
  discards the rotated credentials it obtains.
- **Timezone authority.** The upstream site owns “today”. When it publishes
  `nextResetAt`, that instant decides freshness; otherwise its day keys
  (`lastCheckinDate` / `periodKey`) are compared against the read time, so a
  panel time zone ahead of the site cannot extend a stale “already checked in”.
- **No interface regressions.** `docs/api.md` is updated with every added field
  and endpoint; existing shapes only gain optional keys.

## Data flow

```
legacy browser key ──► readLegacy() ──► POST /api/import { file, policy }
                                            │
                                            ▼
                              parseTransfer  (whole-document validation)
                                            │
                                            ▼
                              applyTransfer  (sites on demand, one save)
                                            │
                                            ▼
                                   store.state  ──► GET /api/state

site status ──► gateway.status() ──► engine.readStatus ──► engine.view()
                                            │                    │
                                            ▼                    ▼
                              completePeriod (periodKey,    AccountCard
                              checkedInAt, nextResetAt)     AccountDetail drawer
```

## Trade-offs

- The legacy export format is kept verbatim (`provider: chatflows | newapi`) so
  an old file imports unchanged, accepting that the wire vocabulary differs from
  the internal `gateway` naming. A small mapping layer absorbs the difference.
- Duplicate detection uses site + username/user ID rather than the local account
  id, because the legacy file has no local id and must not create duplicates on
  re-import.
- The preview endpoint duplicates a little of `engine.status` instead of adding a
  `persist: false` flag everywhere; the duplication is confined to one handler and
  keeps the persisted path untouched.

## Rollback

Every change is additive or a small behavioural correction behind existing
endpoints. Reverting the merge commit restores the previous state; `state.json`
gains only optional keys (`checkins`, `lastCheckedInAt`), which older code ignores.
