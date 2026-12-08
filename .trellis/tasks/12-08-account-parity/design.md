# Account parity — technical design

Scope: restore the legacy page (`37761be`, `public/index.html` + `app.js` +
`accounts.js` + `server.py`/`providers.py`) behaviour that the Node/Vue rewrite
dropped, without adding new product surface. Only the two gateways
(`sub2api`, `newapi`) and the fixed gateway → site → account hierarchy exist.

## Owned review items

| Item | Review finding | Where it is addressed |
| --- | --- | --- |
| R08 | New API one-shot Turnstile input and forwarding removed | `server/gateways/newapi.js` (`withTurnstile`, `turnstileRequired`), `server/index.js` (`turnstileValue`, `actionTurnstile`), `web/src/components/AccountDetail.vue` |
| R10 | Legacy browser accounts never migrated | `web/src/components/TransferDialog.vue` (`readLegacy`, `migrateLegacy`) reusing `POST /api/import` |
| R11 | Import / export and duplicate policy missing | `GET /api/export`, `POST /api/import` in `server/index.js`, `web/src/components/TransferDialog.vue` |
| R16 | New API status staleness judged by the panel time zone | `web/src/state.js` (`freshStatus`, `checkedToday`) |
| R19 | Sub2API fixed `amount` ignored while not checked in | `server/gateways/sub2api.js` (`status`) |
| R20 | Upstream cycle / check-in time / next reset not rendered | `web/src/components/AccountDetail.vue`, `server/engine.js` (`completePeriod`, `nextResetAt`) |
| R21 | Narrow screen hides the only site edit entry | `web/src/styles.css` (`@media (max-width: 900px)` `.nav-item .edit`) |
| R22 | One-off “query without saving” flow removed | `POST /api/accounts/preview`, `web/src/components/AccountDialog.vue` (`queryOnce`) |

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
