# Notification worker handoff and hosted evidence

## Authorized goal and ownership

Continue the approved `.trellis/tasks/12-08-notifications` task; do not recreate it or ask for implementation consent again. This worker is Herdr p4; coordinator is Codex **`wA6:p9`** (old p8 is closed; old w9P is invalid). Use only `E:/MyNewProjects/Temp/azurekiln-gateway-checkin-notify-20261208`, branch `feat/notifications`. Main checkout product files belong to p2. Do not overwrite another agent's changes or merge PRs. Final coordinator integration order is **adapters -> parity -> notifications**. Wait for base PRs #3/#4 to merge before updating this branch's baseline.

Scope remains encrypted write-only Webhook/Telegram/Bark configuration and saved tests; failure/attention six-hour deduplication; timezone daily scheduled summary; independent SettingsDialog notification component; API docs; node:test/Playwright. No unrelated UI/copy/default/interface changes and no feature deletion. Synthetic accounts/receivers only, no live login authorization.

## Execution policy

All syntax checking, builds, tests, analyzers, dependency installs, packaging and browser execution are GitHub-hosted Actions only. No local execution validation or artifact downloads. Local Git/source/text/metadata inspection and Herdr coordination are permitted. Commit each complete change with English Conventional Commit <=72 chars; inspect status and stage owned files only; push each commit. Preserve temporary material; do not delete files.

On stream loss/disconnect/429/100 turns, start `/new`, restore `newapi/gpt-6.1-sol` thinking max and redispatch this complete context. Preserve the original objective, approved decisions, ownership, SHA/CI evidence and remaining items across compaction/restart; read full files and call chains rather than fixing from log snippets.

## Shared contracts read

- Canonical checkout `.trellis/tasks/12-08-base-review-fixes/research/context-contract.md`.
- Parity worktree `.trellis/tasks/12-08-account-parity/design.md`.
- Preserve `ctx.note(kind, ok, message)`; p2 owns operation-local `safeMessage`, `rememberSecrets`, `checkpoint`, including rotated/one-time secrets. Notification hooks consume safe messages without changing return values/exceptions/check-in request counts.
- `ctx.creds.turnstile` is one operation only, every auth mode, never durable. Checkpoint persists only if `store.account(id) === account`; p2/parity own those changes, not p4.

## Commits and PR

- `30dcd06`: backend tests first.
- `dc904dc`: notification browser specs and fake receiver first.
- `e761e9836ad6c91d7e87b26bd13c2ee90eae5504`: backend, safe observer hooks, routes, private notification state, summaries, API/backend spec.
- `4c383c7bd55397519a02d66bc3ba39db088bb2be`: independent NotificationsSettings child; four small SettingsDialog connections; scoped styles and frontend spec.
- `1a8d200`: exact-label notification E2E correction; keep accessible remove buttons.
- PR #6: https://github.com/azurekiln2333/azurekiln-gateway-checkin/pull/6 (open; coordinator merges only after full green).

## Real hosted evidence

- Runs `47966731958` / `47967246073`: expected tests-first red (missing API/service).
- Backend `e761e98`, runs `47982183641` (push) and `47982190330` (PR): Linux/Windows syntax, node:test 20/20, Vue build, server smoke, Docker smoke all success. Existing 14 browser tests passed; 2 notification tests failed because notification details/forms were absent. Full failure job logs read before UI implementation.
- UI `4c383c7`, runs `47983032979` (push) and `47983038013` (PR): same backend/build/Docker successes and 14 existing browser successes. Two notification cases failed because substring `getByLabel("Webhook 地址")` matched both input and the new `aria-label="移除Webhook 地址"` button. Changed only notification test locators to exact matching in `1a8d200`. No functionality removed or label weakened.
- Current `1a8d200` CI pending at time of this note; use `gh run list/view --log-failed` to inspect actual next result. Do not report completion until all required jobs pass.

## Full-read repair findings already fixed

Old uncommitted backend WIP had a missing scheduler class brace, unreachable login/renew notification hooks after rethrow, and repeated summary-ready branches that skipped retry/running gates. Fixed at real owners: existing operation persistence finally blocks, post-scheduler hook and NotificationService. Engine diff is additive observer-only; adapter implementations are untouched. Private dedup hash/attempts persist before delivery; failures never echo transport URL/body/stack. Configuration patch replaces only channels/events, not in-flight private receipts.

## Pending review and integration

Coordinator assigned native `review_e2e` to read-only full review of `4c383c7` / backend `e761e98`; focus queue isolation, ctx.safeMessage/secret consumption, private receipt persistence, summary readiness/timezone and settings compatibility. Findings N01-N05 and F01-F03 are in the full Temp review reports. Keep the branch baseline unchanged until coordinator's gate, then update only after #3/#4 and follow adapters/parity integration to retest complete shared context. Update PR description with final full SHA and CI IDs. Report milestones/blockers/final SHA + PR + CI to `herdr agent prompt wA6:p9`.

## Resumed 2026-12-08: boundaries and breakpoint

- Restored `newapi/gpt-6.1-sol` / max after stream-loss `/new`; task remains authorized and in_progress. Active runtime context: `pi-notify-01a25490-0acf-75a6-8d30-07be8fa5b44c` (set TRELLIS_CONTEXT_ID for task commands). This is the notification implementation worker: implement/check directly, do not spawn recursive workers.
- Start HEAD `7ca5f130ea2cbb9078db8f2ef73597af9d1cd624`, PR #6; N02 `6a1a565`, N01 `5d79c89`, N03 `7ca5f13`. gh rechecked exact-head PR run **47986104893** success (push 47986097335 success); publication is correctly skipped for non-tags. This evidence does not certify later WIP.
- All eight inherited WIP paths retained: frontend notification spec, notification E2E, engine, service, backend notification tests, NotificationsSettings, SettingsDialog, this progress record. WIP contains duplicate F03 tests; consolidate them into deterministic coverage without dropping the behavior tested.
- Full reads completed: both AGENTS; before-dev skill and all backend/frontend specs/shared guides; notification PRD/design/implement/manifests/progress; canonical shared context-contract and takeover continuation; Temp notifications-review.md and notifications-followup.md; Store/service/engine/routes/HTTP/adapters and UI/API/state/browser fixtures.
- Smallest gaps: F01 background polling makes an untouched timezone appear dirty; F02 toast claims a timezone PUT when skipped; F03 missing credentials consume receipts without HTTP; N05 queued outcome capture is lost behind slow transport; N04 completion-time aggregation loses prior nominal dates across jitter/retries/restart.
- Expected owned changes only: settings parent/child and notification E2E/spec for F01/F02; service/backend tests/spec/API docs for F03; engine observer hooks plus service/tests/spec for N05; notification-branch scheduler metadata and service/engine/tests/docs for N04. No canonical product writes, adapter changes, p2/p3/p5 file edits, unrelated UI/layout/default/copy/feature changes, PR merges, or baseline rebase before coordinator notice.
- Minimal scheduler contract sent to **wA6:p9**: persist account.scheduleRunDate as the nominal local YYYY-MM-DD selected before jitter; preserve across retries, replace only with a newly selected occurrence, clear when disabled. Engine snapshots it when scheduled work starts. Keep nextRunAt number/null API, base previousRunAt suppression, R14 overlapping-tick due recheck and R15 DST gap/fold mapping unchanged. Implement only in notification branch; base scheduler remains its owner's file.

## Completed follow-ups before N04

- **F01/N02** `44c28915b983d07bae99c3d9317e2acedee72c0e`: dialog-open timezoneBaseline plus latest-global-state comparison; regression exercises external settings PUT followed by the real background poll, unchanged plan and no stale timezone write, plus a locally changed selection already equal to latest state.
- **F02** `c53df091e5377aefec150af7d29252965272bf41`: generic saved toast unless a timezone PUT really occurred, with original detailed message retained for actual rescheduling.
- `75beadb80a6496776b7aa8b2ae64fa3392352358`: read complete failed browser job for PR run **48013420968** (17/18 pass, only the new polling wait timed out: 10-second default vs actual 15-second poll). Increase only those waits to 25 seconds. No product behavior change or artifact download.
- **F03** `4ffe05406a60ad107fd76ee9ea526e3dcd71250a`: prepare required fields before reserving receipts; preserve exact prepared config until HTTP. Synthetic regressions independently clear Webhook URL, both/each Telegram credential and both/each Bark field, verify no receipt/request before repair including restart, then verify genuine uncertain network failures stay suppressed across restart. Duplicate inherited tests consolidated into this fixed-clock matrix.
- **N05** `24847fda9e8e5e73aea5d29018a431dab3afe7ae`: synchronous safe outcome capture and daily aggregation -> original awaited account save -> asynchronous delivery. Slow first transport cannot delay another account's persisted daily result. Save-failure regression asserts capture/save order, propagated STORE_WRITE_FAILED and no enqueue/HTTP.
- Exact cumulative head **24847fd**: PR run **48014750638** and push run **48014742421** both **success**. Linux/Windows syntax/node:test/build, real browser E2E (18 tests), Docker smoke and package success; non-tag publication skipped correctly. This is the latest certified revision before N04, not a claim for uncommitted code.

## N04 approved implementation / next checkpoint

- User confirmed the minimal date contract in this restored session: scheduleRunDate is original nominal local date at candidate generation, retries preserve, no plan clears, Engine scheduled entry captures, public nextRunAt and base R14/R15 unchanged. This is now in existing `design.md`; no new task or repeated consent.
- Notification-branch `server/scheduler.js` privately carries `{at,date}` alongside the existing numeric nextRunAt projection. It carries forward the approved base R14/R15 behavior and awaited persistence/rejection handling only in this worktree. Canonical scheduler remains untouched and p2 is not asked to implement metadata early.
- Service records under the captured nominal date and considers due retained prior dates, separating prior-day readiness from unrelated next-day busy/retry work. Tests cover two cross-midnight retry restarts, final prior-date success and one receipt, jitter-to-next-day restart/next-evening preservation, entry/async snapshot mutation, unrelated later work, exact DST valid/gap/fold cases and overlapping tick due recheck.
- N04 committed/pushed as **6ec7bd5cce0f7e278962f0b3074c7759d4b2aa7c** with this existing progress/design contract and its five regression scenarios. Exact-head PR run **48016380373** and push run **48016375225** both **success**: Linux/Windows syntax, node:test 32/32, Vue build/server smoke, 18/18 real browser E2E, Docker and package. Non-tag publication skipped correctly.
- Final inherited child placeholder guard committed separately as **113e366b7d646ac8aff347bfb64344d7a9e8ca19**, with its scoped spec/browser assertion; the public Bark URL does not acquire a saved-secret placeholder. Exact-head PR run **48017091033** and push run **48017084510** both **success**, again 32/32 per OS, 18/18 browser and all build/Docker/package jobs. No inherited product WIP remains.
- Full-scope source self-review checked the complete notifications/Store/Engine/scheduler/routes/HTTP/adapters and settings/state/API/browser call chains, plus baseline-to-head path ownership. Shared operation contract remains additive and base-owned safeMessage/checkpoint fixes are not transplanted into this feature branch. Independent final review is coordinator-owned; no certification beyond the recorded source review/hosted evidence is implied.
- Keep task in_progress and PR #6 open. Do not archive or clean worktrees before integration. No merge/rebase; await **wA6:p9**'s #3/#4 baseline gate and final **#3 -> #4 -> #5 -> parity -> #6** integration. At that point resolve shared Engine/Store/scheduler integration against the full contract and rerun all hosted jobs before merge.

## Authorized independent-review repairs completed — N04-C1 / N05-C1

This section supersedes the earlier pending follow-up statements. Resumed in the same notification worktree from clean `535f1002463088e90bb824b7864d2c2db4cd08bd`, restored session pointer `pi-notify-01a254e4-5b88-75a6-8d30-07c3c7ad084c`, confirmed `newapi/gpt-6.1-sol` / max. User explicitly authorized immediate repair without a new task or repeated permission. Ownership remains p4 in notify worktree/`feat/notifications`/PR #6 only; canonical and its WIP belong to p2. No merge, rebase or other-worker writes occurred.

- Full records and retained independent report: `research/review-followups.md`, `research/notifications-final-review.md`. Read the full original review/follow-up/final and E2E reports, current notification task/spec/source call chains, canonical operation/commitAccounts contract and takeover continuation before editing. E2E `busy:true` remains p2's issue, not notification scope.
- **N04-C1**: `0721a626c366d4d680382a1f882d23113ffc3695` (`fix(notifications): wait for active occurrences after rescheduling`). Immutable runtime `Scheduler.runningDates` owns the active occurrence from dispatch to finally cleanup; readiness checks it before disabled/future live-plan skips. True D+1 busy/retry work still does not block D. Actual blocked scheduler retry -> real timezone PUT/rescheduleAll -> summary tick -> final original-date capture/restart regression added, with real unrelated-next-day work and existing R14/R15 coverage retained. PR **48028251146** / push **48028238548** both **success**: **33/33** node per OS, **18/18** browser, builds/smoke/Docker/package; non-tag publication skipped.
- **N05-C1**: `333117f7a14fce62428d11d5021b26858ea57de6` (`fix(notifications): publish daily captures only after durable saves`). `captureResult` synchronously creates safe detached `{date,accountId,record}`, and the same original Engine save carries `notificationDaily`; Store snapshots execution-time live state, merges only the specified record and publishes after rename. Failure propagates `STORE_WRITE_FAILED`, never enqueues and cannot leave a daily record for later unrelated saves/ticks. No whole-account/history/activity/rotated-credential rollback. Direct enqueue callers commit their own candidate; Engine outcomes are not recaptured. PR **48029660116** / push **48029653430** both **success**: **35/35** node per OS, **18/18** browser, syntax/build/server smoke/Docker/package; publication correctly skipped. Read all job outcomes and both OS Test logs through gh, no failed logs.
- N05 regressions force a real rename failure with both absent and previously committed daily data, then unrelated successful save -> reload -> tick -> restart, retaining old committed aggregate and explicitly allowing later persistence of base live account result/history and a synthetic rotated grant. Candidate detachment/FIFO interleaving with config/receipt/another-account saves and object identity also covered. Existing blocked-HTTP durability and capture-before-save/rejection assertions stay green.
- **p2 confirmed the minimal API in full:** `save({notificationConfig?,notificationReceipt?,notificationDaily?:{date,accountId,record}})` and `commitAccounts({sites,accounts})` share FIFO `this.writing`; execute against latest unrelated live state, publish only owned fields after rename, retain `state.notifications` identity. p4 implements no canonical changes or account-result rollback. Compatibility acknowledgment and contract are persisted in research/design/spec, not just messages.
- **Independent review_notify has cleared both N04-C1 and N05-C1 at fixed product `333117f`, with no new actionable source finding.** The complete report including both follow-up sections was re-read and retained byte-identically (SHA-256 `3D5318230DF6C608C88C9B96B3DD7A82301C6CDD11AFDBB15079C9640D9869CA`). Coordinator **wA6:p9** received exact SHAs/run evidence and requested the review; PR #6 evidence is updated during records closeout.
- Task stays **in_progress**, PR **open**, branch/worktree retained for coordinator integration **#3 -> #4 -> #5 -> #7 -> #6**. No feature deletion, unrelated UI/API/default changes, local validation/install/artifact download, live credential access or worktree cleanup. Feature-head success does not certify an unconstructed merged tree; integration still needs source reconciliation and exact integrated hosted CI.

