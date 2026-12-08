# Account parity — execution plan

Ordered checklist reconstructed from the existing PRD and the landed
implementation. Acceptance is checked against the legacy page inventory, not
against new ideas.

## 1. Transfer (R11, R10)

- [x] `GET /api/export` — legacy `gateway-checkin-accounts` v2 document,
  `Content-Disposition: attachment`, upstream account id preferred.
- [x] `POST /api/import` — `{ file, policy }`, whole-document validation,
  1000-account / 2 MiB limits, sites created on demand, duplicate policy by
  site + username/user ID.
- [x] Legacy provider mapping: `chatflows` → Sub2API token account (`token`,
  `refresh_token`), `newapi` → New API account-password account.
- [x] Browser migration: `ReadLegacy()` over `gateway-checkin.accounts.v2` and
  `chatflows-checkin.accounts.v1`, offered in the transfer dialog, browser copy
  removed only after a successful import.
- [x] Tests: `test/transfer.test.js`, `e2e/detail.spec.js`, `e2e/parity.spec.js`.

## 2. Account detail (R20)

- [x] `engine.completePeriod` fills `periodKey` / `checkedInAt` / `nextResetAt`
  from local confirmation plus the configured time zone when the site omits them.
- [x] `store.markCheckin` keeps a capped confirmed timeline; `engine.recentCheckins`
  exposes the last 30 days.
- [x] Drawer: 30-day calendar, history timeline, credential detail, balance,
  manual actions, cycle facts, `—` for missing values.
- [x] Tests: `test/detail.test.js`, `e2e/detail.spec.js`.

## 3. Batch results

- [x] `engine.checkinAll` records label, site, gateway, reward and time per account.
- [x] `BatchResults.vue` lists per-account outcomes with expand/collapse.
- [x] Tests: `test/detail.test.js`, `e2e/detail.spec.js`.

## 4. Verification flows (R08, R22)

- [x] Turnstile: optional `turnstile` on login / check-in / refresh, forwarded as
  upstream `?turnstile=`, refused for token accounts, never persisted.
- [x] Recovery codes: `/login` accepts 6–8 digits or an alphanumeric recovery code.
- [x] One-off query: `POST /api/accounts/preview` stores nothing; the account
  dialog exposes “仅查询，不保存”.
- [x] Tests: `test/detail.test.js`, `test/parity.test.js`, `e2e/parity.spec.js`.

## 5. Regressions called out in review

- [x] R16 upstream calendar decides status freshness (`web/src/state.js`).
- [x] R19 fixed `amount` becomes the reward text while not checked in.
- [x] R21 site edit entry stays reachable at ≤900px.

## Validation

All validation runs on GitHub-hosted Actions only; nothing is built or executed
locally.

```
npm test                 # node --test test/*.test.js
npm run build            # vite build
npx playwright test      # browser flows against the real app and mock upstreams
```

Gates:

1. Test-only commit pushed first and observed failing for the new behaviour.
2. Implementation commit; `verify` (ubuntu + windows), `docker`, `e2e` and
   `package` jobs green.
3. `docs/api.md` updated in the same commit as any interface change.

## Rollback points

Each step above is an independent commit; reverting a single commit removes one
feature without touching the rest. `state.json` only gains optional keys, so a
rollback leaves existing data readable.
