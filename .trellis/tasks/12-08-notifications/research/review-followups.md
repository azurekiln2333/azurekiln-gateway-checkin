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
- Local work so far is source/spec/Git inspection only. Hosted validation pending at this checkpoint; no claim that new tests pass yet.
- Retrospective (B/D/E): the earlier date snapshot fixed result attribution but assumed the live plan still identified running work; its test changed the date only at capture, not while `ready` executed. Prevent recurrence with occurrence-owned runtime evidence and real cross-layer interleaving coverage, not a blanket busy gate or a larger scheduler rewrite. Notification spec now codifies this order.

## Verification / handoff breakpoints

1. N04-C1 independent commit/push, inspect exact-head hosted tests/build/browser/Docker/package.
2. N05-C1 independent commit/push, inspect exact-head hosted tests/build/browser/Docker/package; read complete failing job logs before fixes.
3. Record exact SHAs/run IDs/results here and in progress; update PR #6 description. Request final read-only `review_notify` through coordinator. Keep task in progress and branch/worktree intact.
