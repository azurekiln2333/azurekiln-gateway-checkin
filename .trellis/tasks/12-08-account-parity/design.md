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
| R16 | New API status staleness judged by the panel time zone | `web/src/state.js` (`freshStatus`, `displayStatus`, `checkedToday`) |
| R19 | Upstream cycle / check-in time / next reset not rendered | `web/src/components/AccountDetail.vue`, `server/engine.js` (`completePeriod`, upstream-only reset facts) |
| R20 | Narrow screen hides the only site edit entry | `web/src/styles.css` (`@media (max-width: 900px)` `.nav-item .edit`) |
| R21 | Import / export and duplicate policy missing | `GET /api/export`, `POST /api/import` in `server/index.js`, `web/src/components/TransferDialog.vue` |
| R22 | One-off “query / manual check-in without saving” removed | `POST /api/accounts/preview`, `POST /api/accounts/checkin-once` (API only; covered in `e2e/parity.spec.js`) |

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
   it. The adapter captures/clears it at the protected POST; the engine/route also
   resets it in `finally` on every success/error exit. No options.turnstile source.
3. **Adapter** — `server/gateways/newapi.js` captures the answer, registers it
   with the secret scope, clears `ctx.creds.turnstile`, then builds the upstream
   URL with `withTurnstile(path, answer)`, appending `?turnstile=<encoded>`
   (or `&turnstile=` when the path already has a query). This matches
   `middleware/turnstile-check.go`, which reads `c.Query("turnstile")`.
4. **Detection** — a `Turnstile`-shaped upstream failure raises
   `GatewayError("attention", …, { needTurnstile: true, turnstileKind: "login" | "checkin" })`.
   `engine.setAttention` stores `needTurnstile` / `turnstileKind`; `engine.view`
   exposes `needTurnstile`, `turnstileKind` (and `needCode` for 2FA).
5. **Frontend** — the existing `AccountDetail.vue` paste field remains a
   legacy/manual input. `HumanVerificationDialog` and the shared controller resume
   original saved/card/detail/status/refresh actions, first-created save IDs and
   bounded unsaved operations; 2FA/recovery continuation remains in the existing
   dialogs. The user-approved installed-browser helper renders an independent
   original-site widget, not a widget on an unauthorized panel hostname. Read
   `research/widget-continuation.md`; actual Cloudflare/cross-egress acceptance
   remains unverified and is never inferred from a synthetic returned answer.
6. **Never echoed** — the token appears in no response body, log line or
   `history` / `activity` entry; tests assert `GET /api/state` does not contain it.

## Boundaries

- **Storage.** New confirmed check-in timeline fields remain capped
  (`MAX_CHECKINS = 60`). Import fully validates before a structure lock, then takes
  stable-sorted account locks and recalculates live matches. Candidate arrays use
  detached sealed replacements and the actual live references for untouched IDs;
  only `await store.commitAccounts({sites,accounts})` may publish them, after
  durable rename. No swap-before-save fallback. The base owner implements that
  API with execution-time snapshot and same-ID reference preservation.
- **Secrets.** `GET /api/state` keeps returning only `has.*` booleans.
  `GET /api/export` is the single endpoint that returns plaintext credentials and
  only on explicit request. Turnstile answers, recovery codes and preview
  credentials are never persisted.
- **One-shot verification.** A Turnstile answer travels as the upstream
  `?turnstile=` query parameter (New API) or verified body field (Sub2API adapter
  ownership) for exactly one protected call. Five-minute / 64-slot process-local
  sessions continue unsaved login, 2FA and a separate check-in challenge, bound to
  authenticated caller/browser cookie + gateway/site + original credentials.
  Request-local pending never enters Engine.pending. Completion of one-off
  check-in discards the context; wrong-code retries retain an unexpired challenge.
- **Timezone authority.** Only a real upstream `nextResetAt` bounds freshness;
  unknown reset/period facts stay null. A site reset always wins; only when the
  site publishes no reset does the same panel day bound the reading. The server
  applies that rule in `Engine.currentStatus`, and the panel's display helpers
  reuse the resulting view instead of inventing a reset from panel midnight.
  The 60-second value is not the product query cycle: it is only a bounded
  client-side eligibility cache used by `freshStatus`, not a second source of
  truth. Detail/card/pending filter show the server-confirmed reading through
  `displayStatus`/`checkedToday`, so card, detail and summary agree for the whole
  period. Historical calendar facts stay visible and upstream/local marks are
  deduplicated by day.
- **Query cycle.** An account is queried by the background only when it is due:
  once per panel day, or again after a real upstream reset, and never when the
  account is disabled, waiting for a human, has an operation in flight, or is
  already confirmed checked in for that day. A successful check-in therefore
  ends automatic querying for that period instead of polling afterwards, and a
  failed read keeps the previous reading with one attempt per period rather than
  retrying in a loop. Manual status, login, renew and check-in keep their
  explicit upstream behaviour.
- **Installed-browser helper.** MV3 `activeTab` + `scripting`, without
  `host_permissions`, storage/cookie access or browser-core packaging. A normal
  upstream `/login` window preserves the second trusted toolbar approval. Nine
  exact primitive request fields bind panel/site origin/key, page/request nonce,
  account, original action and challenge kind. The 120-second lifetime is not
  renewed. Only Runanytime check-in/checkin-once may use `kind:checkin`; Xingchi
  check-in stays closed. Owned widget IPC never invokes the original callback,
  submits its form or starts its automatic check-in/PoW path.
- **PoW and no replay.** The New API adapter obtains a fresh challenge using the
  retained server CookieJar, solves the inspected prefix+eight-hex-nonce SHA-256
  protocol in the bounded real worker, and sends each challenge at most once.
  `retryAuth:false` applies to saved/unsaved check-in callbacks; status reads keep
  their ordinary retry behavior. Synthetic public `replace` metadata does not
  establish the live server's Turnstile/PoW or cross-IP redemption policy.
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
                              applyTransfer (structure → account locks)
                                            │
                                            ▼
                              commitAccounts (durable candidate → live)
                                            │
                                            ▼
                                   store.state ──► GET /api/state

site status ──► gateway.status() ──► engine.readStatus ──► engine.view()
                                            │                    │
                                            ▼                    ▼
                              completePeriod (only       AccountCard/detail share
                              observed confirmation)     displayStatus (period)
                                                         eligibility: server currentStatus
                                                         (site reset, else same day)
```

## Trade-offs

- The legacy export format is kept verbatim (`provider: chatflows | newapi`) so
  an old file imports unchanged, accepting that the wire vocabulary differs from
  the internal `gateway` naming. A small mapping layer absorbs the difference.
- Portable v2 retains legacy provider names while adding explicit `auth_mode`,
  username/password, token/refresh/TOTP capability fields for both gateways.
  Cookies/session/challenge material stays nonportable.
- Duplicate detection prefers stable upstream IDs across auth modes, rejects
  conflicting known IDs as matches, then uses compatible username/local export
  fallback. Existing same-ID object references survive durable replacement.
- The preview endpoint duplicates a little of `engine.status` instead of adding a
  `persist: false` flag everywhere; the duplication is confined to one handler and
  keeps the persisted path untouched.

## Rollback

Every change is additive or a small behavioural correction behind existing
endpoints. Reverting the merge commit restores the previous state; `state.json`
gains only optional keys (`checkins`, `lastCheckedInAt`), which older code ignores.

## Console and activity follow-up, 2026-12-13

`App.vue` owns the header, sidebar and white scrolling main area. Put the
version footer in normal flow inside main using `state.meta.version`, the same
value as Settings. Use the project's CSS token names with the blue-white
console palette and retain system dark mode. Keep the existing Vue controls,
site groups, keyboard focus outlines, operator feedback and disabled states.
Let cards wrap across the available width. Put the single activity feed beside
the account grid on wide screens and below it on small screens.

`/api/state` returns the latest 60 events and a separate in-memory batch. Join
only batch check-ins for the same account in the current batch interval. Keep
independent manual, scheduled and earlier events. Supply unmatched batch
results in the same timeline. Preserve the recorded name, outcome, reward and
summary on drill-down. Use a shared fixed-height button for the feed and the
account timeline with a separate detail dialog. Clear open detail on workspace
change. Keep server, API, data and scheduling behavior unchanged. Reverting the
UI merge restores the old presentation without a data migration.
