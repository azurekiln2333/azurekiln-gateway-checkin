# Authorized N04-C1 / N05-C1 continuation

## Authority, ownership and reset checkpoint

- User explicitly authorized immediate repair of independent review findings N04-C1 and N05-C1 on 2026-12-08. Continue the existing in-progress task; no new task or repeated creation/implementation consent. This is notification implementation worker **wA6:p4**, not a new coordinator or recursive worker.
- Exclusive checkout: `E:/MyNewProjects/Temp/azurekiln-gateway-checkin-notify-20261208`, branch `feat/notifications`, open PR [#6](https://github.com/azurekiln2333/azurekiln-gateway-checkin/pull/6). Clean starting HEAD **535f1002463088e90bb824b7864d2c2db4cd08bd**. Current runtime pointer: `pi-notify-01a254e4-5b88-75a6-8d30-07c3c7ad084c` (set `TRELLIS_CONTEXT_ID` for task commands). Confirmed model `newapi/gpt-6.1-sol`, thinking `max`.
- Coordinator **wA6:p9**; p2 owns canonical Engine/HTTP/Store/routes and base PR #3, p3 parity #7, p5 adapters #5. Never write/stage their checkouts or changes. No merge, rebase, cleanup or task archive in this repair. Final handoff goes to coordinator and independent `review_notify`.
- Preserve every existing feature. Scope only these two notification repairs and necessary regressions/spec/records. All builds, tests, syntax checks, analyzers, dependency installation, packaging and browser execution are **GitHub-hosted Actions only**. No local execution validation, live account access or artifact downloads. Inspect status, stage own paths only, English imperative Conventional Commit <=72 chars without attribution, push each completed repair independently and inspect all applicable CI jobs/logs.
- Existing evidence for starting HEAD: PR run **48018313648**, push run **48018302643**, both success: node tests 32/32 per OS, browser 18/18, builds/smoke/Docker/package success; non-tag publication skipped. These do not validate later changes.

## Full context read

Read both AGENTS, Trellis workflow/continue/before-dev, every existing notification task artifact/manifests/progress, all backend notification/shared guides, full service/Store/Engine/scheduler/routes and backend tests/workflow. Read complete reports `notifications-review.md`, `notifications-followup.md`, **`notifications-final-review.md`**, and `e2e-integration-readiness.md` from the approved Temp review checkout. Read canonical base `research/context-contract.md`, `verification.md`, takeover `research/continuation.md`, current Store candidate implementation, parity design, and migration handoff. The full final review is retained beside this file as `notifications-final-review.md`; do not substitute short messages for it on reset.

E2E review is already delivered read-only. Its `busy:true` PUT response finding belongs to p2; do not change routes/browser assertions for it here. Canonical advanced to `dc2cf32` (R02); its newer CI is coordinator-owned, not notification integration evidence. Integration remains **#3 -> #4 -> #5 -> #7 -> #6**, with no baseline update authorized during this repair.

## Smallest behavior gaps and implementation boundary

### N04-C1

A scheduled D occurrence remains running while timezone `rescheduleAll` changes the live account plan to D+1. `NotificationService.ready` skips the future live plan before checking that D occurrence, so the D receipt can be reserved before its final capture. Keep an occurrence-specific running date in the notification-branch scheduler from entry through its finally cleanup. Check that marker before skipping a future/disabled live plan. Do not reconstruct the running date from the rescheduled live date, block genuinely unrelated D+1 work, change numeric/null `nextRunAt`, or disturb base R14 previous-run filtering/overlapping-tick due recheck and R15 DST gap/fold conversion.

Owned files expected: scheduler (runtime marker), service (`ready`), notification backend tests (real running scheduler + blocked synthetic upstream -> actual timezone route/rescheduleAll -> summary tick -> final capture; unrelated actual next-day work), backend notification spec and task records. No adapter/base/UI change.

### N05-C1

Synchronous capture currently writes the new `notifications.daily` record live before the original awaited account save. If that save fails, a later unrelated save or tick can publish the rejected aggregate. Capture a detached safe notification daily candidate **before** the original save, pass it to that same save, and publish it only after atomic rename. Keep account save outside notification isolation: `STORE_WRITE_FAILED` propagates and no delivery is enqueued. Do not roll back existing live `lastRun`, history/activity or any rotated credentials; later successful saves may persist those pre-existing account-result semantics. Do not rewrite Engine or use account replacement as this notification boundary.

Owned files expected: service (detached candidate and direct-enqueue compatibility), Store (narrow `notificationDaily` option using existing queue), Engine (original awaited save carries candidate), notification tests (fail -> unrelated successful save -> reload -> tick, preserving old account/credential semantics; candidate detachment/merge/failure), spec/records. No canonical writes, no prerequisite on p2's unmerged account API.

## Minimal p2 compatibility contract confirmed

Sent through Herdr to **wA6:p2** and coordinator **wA6:p9**; p2 explicitly confirmed the contract in the resumed conversation: no conflict with canonical `commitAccounts`, shared FIFO `this.writing`, execution-time latest live snapshots, same notification object identity, narrow date/account publication only after rename, no account/history/activity/rotated-credential rollback. Approved additive API:

```js
await store.save({
  notificationConfig,   // existing channels/events candidate, optional
  notificationReceipt,  // existing {kind,key,at} receipt, optional
  notificationDaily: { date, accountId, record }, // new optional single record
});
```

Clone each supplied candidate at call time. On the common write queue, snapshot latest live state at execution; merge only the nominated daily date/account with the latest committed records/config/receipts. Atomically replace disk, then publish only supplied notification fields into the **existing** `state.notifications` object. Failure publishes none and rejects. Ordinary saves and `commitAccounts({sites,accounts})` use the same queue and preserve latest unrelated notification fields; neither needs to learn notification candidates before integration. Existing same-ID account identities, credential protection and account-result persistence remain p2-owned. p4 adapts the notification save options when the coordinator later integrates the branches.

## N04-C1 implementation checkpoint

- Scheduler retains a separate runtime `runningDates` map from dispatch through finally cleanup, alongside the unchanged `running` set. Live timezone/plan edits cannot replace this occurrence marker.
- `ready` checks the active date before disabled/future live-plan skips. Unknown active dates conservatively block; known later occurrences do not block earlier summaries. No change to date generation, jitter/retry behavior or R14/R15 time conversion/due filtering.
- Regression uses a real failed scheduler run, blocks its actual retry inside injected upstream fetch, calls the real PUT settings timezone route (Shanghai -> Auckland) to move the live date to tomorrow, ticks the summary and asserts no receipt/delivery, then releases work and asserts final original-date capture and one completed summary across restart. Existing unrelated-next-day test now runs actual blocked scheduler/Engine work rather than manually adding a busy set entry. Existing DST/overlap test also asserts marker cleanup.
- Local work is source/spec/Git inspection only; new hosted N04-C1 evidence below is exact-commit evidence, not a local validation claim.
- Retrospective (B/D/E): the earlier date snapshot fixed result attribution but assumed the live plan still identified running work; its test changed the date only at capture, not while `ready` executed. Prevent recurrence with occurrence-owned runtime evidence and real cross-layer interleaving coverage, not a blanket busy gate or a larger scheduler rewrite. Notification spec now codifies this order.

## N05-C1 implementation checkpoint

- Capture now returns safe detached `daily:{date,accountId,record}` instead of mutating `notifications.daily`. Engine's **same original** awaited account save carries that candidate and remains outside notification isolation; no extra account transaction/rollback and no changed upstream operation flow. Delivery reuses the already-committed outcome. Direct `enqueueResult` calls without an outcome commit their own daily candidate before sending.
- Store clones `notificationDaily` at call time, merges only its one date/account into the execution-time snapshot and publishes it into the existing notifications object only after successful rename. Existing config and receipt candidates/queue behavior remain. No edits to canonical or its `commitAccounts` implementation.
- Regressions cover real rename failure both without a prior record and with an earlier committed attempt; inspect candidate temp snapshot and live state during rename; propagate STORE_WRITE_FAILED; then unrelated successful save -> reload -> summary tick/restart. Assert failed aggregate stays absent/prior committed value stays intact while existing live account success/history and a synthetic rotated access grant are allowed to persist in the later save. Separate FIFO candidate test queues ordinary/config/receipt/another-account writes, mutates supplied candidates after submission, retains unrelated runtime records, and checks disk plus live notification/daily/sent identities. Capture-order and blocked-transport durability regressions remain.
- Retrospective (B/D/E): prior N05 fixed queue timing but assumed the original save would succeed, and its failure test inspected only the immediate disk file. Candidate isolation, rather than whole-account rollback, makes later successful writes structurally unable to publish the rejected notification record. The spec now distinguishes notification publication from base account mutation.

## Verification / handoff breakpoints

- **N04-C1 commit `0721a626c366d4d680382a1f882d23113ffc3695`** pushed independently. PR run **48028251146** and push run **48028238548** both **success**: Linux/Windows node tests **33/33**, including actual reschedule interleaving, unrelated next-day work and DST/overlapping ticks; builds/smoke, browser **18/18**, Docker/package success; non-tag publication skipped as expected. Read both OS test logs with gh. No subsequent push cancelled this checkpoint.
- **N05-C1 commit `333117f7a14fce62428d11d5021b26858ea57de6`** pushed independently after N04 completed. PR run **48029660116** and push run **48029653430** both **success**: Linux/Windows syntax, node tests **35/35**, Vue build/server smoke, browser **18/18**, Docker and runnable package all success; non-tag publication correctly skipped. Both OS test logs, browser results and every job state inspected through gh; `--log-failed` empty for both. No local execution validation/artifact download.
- Independent **review_notify** completed the exact `333117f` source/hosted follow-up and cleared **both N04-C1 and N05-C1**, with no new actionable source finding. Read the entire updated `notifications-final-review.md` again; synchronized the retained report byte-for-byte (SHA-256 `3D5318230DF6C608C88C9B96B3DD7A82301C6CDD11AFDBB15079C9640D9869CA`). That report's former pending language is historical; its final N05 section is the current review conclusion.
- Full-scope final text review checked the entire affected scheduler -> Engine capture -> Store FIFO -> notification enqueue/summary chain and shared upstream HTTP/adapter/route contracts. Since `535f100`, Engine changes only the same save call's daily option; scheduler changes only runtime occurrence ownership. No UI, adapter, unrelated route, dependency, workflow or baseline changes.
- Update PR #6 with these exact checkpoints; hand off to **wA6:p9**, which has already dispatched/read the independent review. Leave task **in_progress**, PR **open** and owned worktree/branch intact, without merge/rebase/archive. Actual integrated base/parity/adapters/notifications source reconciliation and full hosted CI remain coordinator-owned; do not certify them from this feature branch's green runs.
