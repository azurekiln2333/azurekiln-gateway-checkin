# Account parity — execution plan

Ordered checklist reconstructed from the existing PRD and the landed
implementation. Acceptance is checked against the legacy page inventory, not
against new ideas.

## 1. Transfer (R21, R08)

- [x] `GET /api/export` — legacy `gateway-checkin-accounts` v2 document,
  `Content-Disposition: attachment`, upstream account id preferred.
- [x] `POST /api/import` — `{ file, policy }`, whole-document validation,
  1000-account / 2 MiB limits, sites created on demand, duplicate policy by
  site + username/user ID.
- [x] Legacy provider mapping: `chatflows` → Sub2API token account (`token`,
  `refresh_token`), `newapi` → New API account-password account.
- [x] Browser migration: `readLegacy()` normalizes the actual v1 Chatflows
  records before importing through the existing route. The original
  `chatflows-checkin.accounts.v1` value remains a rollback backup even after
  success; only the successful-v2 browser-copy cleanup remains unchanged.
- [x] Tests: `test/transfer.test.js`, `e2e/detail.spec.js`, `e2e/parity.spec.js`.

## 2. Account detail (R19)

- [x] `engine.completePeriod` fills missing `checkedInAt` only from an observed
  confirmation; unknown `periodKey` / `nextResetAt` remain null. It never invents
  upstream reset or cycle facts from the panel time zone. Card/detail/summary show
  `displayStatus` over the server view: a site reset always wins, and only an
  unpublished reset falls back to the same panel day. Eligibility is decided only
  by the server (`Engine.currentStatus`); `freshStatus` is a bounded 60-second
  client cache, not a query cycle and not a second eligibility rule.
- [x] Background queries follow the period, not a timer: one `daily` status read per
  panel day (or again after a real reset) for enabled, interrupt-free accounts that
  hold a session and are not confirmed checked in. A confirmed check-in ends that
  period’s automatic querying; a failed read keeps the prior reading and is not
  retried within the period. Scheduled check-in, manual status/login/renew and batch
  behaviour are unchanged.
- [x] `store.markCheckin` keeps a capped confirmed timeline; `engine.recentCheckins`
  exposes the last 30 days.
- [x] Drawer: 30-day calendar, history timeline, credential detail, balance,
  manual actions, cycle facts, `—` for missing values.
- [x] Tests: `test/detail.test.js`, `e2e/detail.spec.js`.

## 3. Batch results

- [x] `engine.checkinAll` records label, site, gateway, reward and time per account.
- [x] `BatchResults.vue` lists per-account outcomes with expand/collapse.
- [x] Tests: `test/detail.test.js`, `e2e/detail.spec.js`.

## 4. Verification flows (R10, R22)

- [x] Turnstile: optional `turnstile` on login / check-in / refresh / save and the
  one-off endpoints, written to `ctx.creds.turnstile`, forwarded as upstream
  `?turnstile=` for every auth mode (token included), never persisted.
- [x] Recovery codes (R11): `/login` accepts 6–8 digits or an alphanumeric
  recovery code.
- [x] One-off flows (R22): `POST /api/accounts/preview` and
  `POST /api/accounts/checkin-once` remain available only as APIs. They use five-minute / 64-slot,
  caller/site/original credential-bound process memory and make no
  Store.save/account/activity/state writes. The account dialog footer keeps only
  two buttons, “取消” and “保存”. Saving does not invoke the one-off endpoints.
- [x] Shared dialog/controller resumes original saved actions, first-created save
  IDs and unsaved operations with fresh one-use answers, preserving code/recovery
  continuation and the existing detail manual-input fallback.
- [x] The installed-browser MV3 helper requires two trusted toolbar approvals,
  exact top-level document/account/action/origin/nonce binding and an absolute
  120-second deadline. It renders only its own callback/container without
  original submit, credentials/storage access, extra permissions or browser core.
- [x] Runanytime `kind:checkin` is permitted only for original `checkin` and
  `checkin-once` on `https://runanytime.hxi.me`; Xingchi check-in remains closed.
  The server's bounded real proof worker uses the retained session and a fresh
  challenge per explicit protected call; auth failure cannot replay its callback.
- [x] Saved credential adoption checkpoints before dependent upstream reads;
  account/site/import edits use durable `Store.commitAccounts` publication and
  same-ID references. These are multiple explicit durability boundaries, not a
  single outer save. Temporary contexts skip all checkpoints and final saves.
- [x] Source tests include `test/detail.test.js`, `test/parity.test.js`,
  `test/browser-extension-*.test.js`, `test/browser-verification-controller.test.js`,
  `e2e/parity.spec.js`, the unchanged 14-case `e2e/verification-panel.spec.js`,
  and five `e2e/runanytime-checkin.spec.js` card/detail/one-off/cancel scenarios.
- [x] Obtain hosted panel evidence for the new gate and five-case source:
  `238efb4` PR browser job `147555218548` and `58ea246` PR browser job
  `147562599427` each passed 58/58, including the five new cases. This does not
  certify either whole run or the installed-extension gate.
- [x] Obtain a complete successful exact-head hosted run including packaging:
  `8c37fb2` PR `48118440489` and push `48118424771`, both OS suites 448/448,
  browser 58/58, installed Chrome 2/2, Docker and packaging all successful.
- [x] Complete installed-extension validation after the serialized bridge
  key-order repair; keep two trusted approvals and every strong assertion.
- [ ] Obtain actual user-completed Cloudflare and cross-egress/session redemption
  acceptance. Synthetic helper/widget tests do not meet this separate gate.

## 5. Regressions called out in review

- [x] R16 upstream calendar decides status freshness (`web/src/state.js`).
- [x] R20 site edit entry stays reachable at ≤900px.

Out of scope by ownership: R09, R17, R18 belong to p5.

## Validation

All validation runs on GitHub-hosted Actions only; nothing is built or executed
locally.

```
npm test                 # node --test test/*.test.js
npm run build            # vite build
npx playwright test      # browser flows against the real app and mock upstreams
```

Gates:

1. Preserve the recorded red/green regression evidence; do not rerun locally.
2. The coordinator independently commits/pushes each handed-back source slice.
   Applicable `verify` (Ubuntu + Windows), `docker`, panel `e2e`, installed-browser
   extension tests and `package` jobs must pass on that exact PR head.
3. Keep `docs/api.md`, extension documentation and task/spec contracts aligned.
   PR #7 precedes notification integration #6; publishing/deployment is not
   complete merely because a hosted image-size smoke test passed.

## Rollback points

Each step above is an independent commit; reverting a single commit removes one
feature without touching the rest. `state.json` only gains optional keys, so a
rollback leaves existing data readable.

## Console and activity follow-up, 2026-12-13

1. Replace the nested-list assertion and add hosted tests for event identity,
   details, layout, navigation and the metadata footer. Verify a red run first.
2. Split the UI across four Pi workers for the console frame and sites,
   summary and account cards, activity and account history, and dialogs/login.
   The coordinator owns shared styles, event projection, integration and tests.
3. Review preserved actions, filters and data boundaries. Run node tests, Vue
   build, Playwright, extension checks, Docker and packaging on GitHub Actions.
4. Merge a successful PR and check the main image digest and anonymous pull.
   Follow the existing rollback procedure for UI regressions.
