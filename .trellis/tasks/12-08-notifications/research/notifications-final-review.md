# Notifications final source review — 535f100

Reviewed checkout `E:/MyNewProjects/Temp/azurekiln-gateway-checkin-notify-20261208` at `535f1002463088e90bb824b7864d2c2db4cd08bd`.

Hosted evidence is complete for this head: PR run `48018313648` and push run `48018302643` both succeeded. Their Ubuntu and Windows node jobs each report 32 tests, 32 pass, 0 fail; browser jobs report 18 passed; Docker and runnable-package jobs succeeded; tagged publication was skipped as expected.

The fixed head correctly implements the reviewed N04/N05/F03 behavior in the ordinary path: nominal schedule dates are carried separately from jittered `nextRunAt`, retries retain the date, the Engine snapshots the date before the account lock, scheduled outcomes are captured before the account save, delivery is enqueued only after that save, and incomplete channels are preflighted before receipt reservation.

## Findings requiring integration follow-up

### N04-C1 — a reschedule can hide a running prior occurrence from `ready`

Severity: medium. `server/notifications.js:306-317` checks `runDate > date` and immediately continues at line 312. It checks `scheduler.running`, `engine.isBusy`, and `account.busy` only after that branch at line 313.

Reproduction:

1. A scheduled account starts its nominal occurrence for date D. `engine.checkin` has captured D at `server/engine.js:253-255`, and the scheduler has added the account to `running` at `server/scheduler.js:145`.
2. Before the upstream operation finishes, a timezone/settings update calls `scheduler.rescheduleAll`; `server/scheduler.js:133-135` changes the live account's `scheduleRunDate` to D+1 while the old operation is still running.
3. A summary tick for D reaches `ready(D, now)`. The account's live `runDate` is D+1, so line 312 continues without checking the running/busy state.
4. `ready` returns true and `tick` reserves/sends the D summary at `server/notifications.js:294-298`, even though the D operation has not produced its final result. The later Engine capture correctly writes the outcome under its pre-lock D snapshot, but the summary receipt already suppresses the final summary.

The existing test at `test/notifications.test.js:476-495` covers mutation of `scheduleRunDate` inside upstream work while the captured date is used for aggregation; it does not cover `ready` while the live date is moved to a later date and the scheduler is still running. Retain an occurrence-specific in-flight marker or equivalent evidence of the actual active occurrence date. Do not derive the old occurrence from the mutated live date. A blanket busy check before the future-date skip is insufficient: the approved contract and `test/notifications.test.js:497-515` require genuinely unrelated D+1 work to leave a completed D summary eligible.

### N05-C1 — failed account save leaves the captured aggregate live for a later unrelated save

Severity: medium. `server/engine.js:315-317` calls `captureNotification`, then awaits `store.save`, then enqueues. `server/notifications.js:212-218` mutates `this.state.daily` synchronously before that save. If the account save rejects with `STORE_WRITE_FAILED`, the operation correctly does not enqueue, but the in-memory daily entry remains. A later unrelated `Store.save()` serializes the whole live state and can persist that aggregate even though the account result that it describes was never durably saved.

The current regression at `test/notifications.test.js:733-754` verifies the immediate disk file and enqueue ordering, but does not perform an unrelated successful save after the injected failure. Add an integration regression that fails the account save, performs a later ordinary save, reloads, and asserts that the failed notification capture does not become a committed daily aggregate or trigger summary delivery. Notification code must preserve capture-before-save ordering and still propagate `STORE_WRITE_FAILED`.

Scope clarification from existing base semantics: `7ca5f13:server/engine.js` already changed the live account's `lastRun`, history and activity before awaiting `Store.save`; the canonical base at review time still does so at `server/engine.js:339-343`. R03 requires rejection, unchanged disk at failure and recovery of later saves. R07's no-mutation rule covers rejected input, not a general rollback of executed upstream operations. Therefore this notification repair must not add whole-account rollback, remove freshly rotated credentials, or assert that the old live account result can never appear in a later successful save. The added notification aggregate is the minimal publication boundary to isolate; all existing account-result and credential semantics remain with p2's base contract.

## Reviewed contracts with no additional finding

- `server/scheduler.js:72-88,123-130,138-171` preserves the public `nextRunAt` shape, nominal date selection before jitter, retry date retention, disabled-plan clearing, R14 previous-run filtering and overlapping-tick due recheck, and R15 gap/fold conversion.
- `server/engine.js:251-317` snapshots scheduled dates before waiting, records outcomes synchronously, awaits the account save, and queues delivery afterward.
- `server/notifications.js:184-190,224-239,276-325` preflights incomplete channel configuration, reserves receipts only after the preflight, considers retained prior dates, and keeps durable sent/dedup suppression across restart.
- `server/store.js:34-65` writes notification candidates and receipts from execution-time state and publishes those fields only after atomic rename. This remains compatible with the branch's notification candidate contract; the later base `commitAccounts` integration must preserve the same publish-after-rename rule.
- `web/src/components/SettingsDialog.vue:16-29` preserves the dialog-open timezone baseline and does not emit a timezone write for notification-only changes after polling.

This report is read-only. No product files, tests, commits, branches, PRs, or worktrees were changed by the review.

## N04-C1 follow-up — 0721a62

Reviewed the fixed commit `0721a626c366d4d680382a1f882d23113ffc3695` with `git show`, excluding p4's subsequent uncommitted N05 work. N04-C1 is fixed within the approved scope.

- `server/scheduler.js:100,148,166` adds `runningDates`, captures the actual occurrence before calling Engine, and clears it in `finally` alongside the running marker.
- `server/notifications.js:308-309` checks the active occurrence date before consulting disabled state or the mutable future plan. Known D work waits for D's completion even when the live plan becomes D+1. A genuinely active D+1 occurrence still passes the old-D readiness check.
- `test/notifications.test.js:497-565` blocks the actual synthetic upstream, uses the real `PUT /api/settings` route to replace the plan while the prior occurrence is running, checks that neither HTTP nor a sent receipt appears early, then verifies the final D success is summarized once across restart. The following test at line 566 exercises genuinely active next-day work, not just a manually inserted busy flag, and keeps old-D summary delivery eligible. Existing overlapping-tick cleanup now checks `runningDates` is empty.
- Exact-head PR run `48028251146` and push run `48028238548` both completed with `success`: Ubuntu/Windows verification and builds, browser E2E, Docker smoke and runnable packaging succeeded; non-tag publication was skipped.

N05-C1 remains a separately owned in-progress repair pending its fixed commit and hosted evidence. This follow-up does not certify integration with the later base/parity/adapters branches.

## N05-C1 follow-up — 333117f

Reviewed fixed source `333117f7a14fce62428d11d5021b26858ea57de6`, including the complete existing `research/review-followups.md`, retained original review and the full affected Store/service/Engine paths. N05-C1 is fixed in the notification branch; no new actionable source finding was identified within this fixed-head review. Both N04-C1 and N05-C1 are now cleared for the coordinator's baseline integration.

- `server/notifications.js:201-216` captures a safe detached `{date,accountId,record}` and does not mutate the live daily map.
- `server/engine.js:315-317` passes that candidate to the same original awaited account save, then enqueues only after the save succeeds. It does not add whole-account rollback or change existing live result/history/rotated-credential semantics.
- `server/store.js:35-73` clones the candidate at call time, merges only its nominated date/account into execution-time live state on the existing recovering FIFO, performs write/rename, then publishes that one record into the existing notification/daily objects. Config/receipt candidates and ordinary saves retain their execution-time snapshots and existing identity. Failure throws before candidate publication.
- `server/notifications.js:219-240` distinguishes an Engine-provided committed outcome from a direct enqueue call: direct scheduled enqueues durably commit their own daily candidate before delivery; committed Engine outcomes are not recaptured into the queue.
- `test/notifications.test.js:821-870` covers candidate input detachment, multiple queued account records, ordinary/config/receipt interleaving, retained unrelated state and notification/daily/sent object identity. `:872-942` forces actual rename failure with and without a prior committed daily record, checks the temp snapshot and live state at rename, then ordinary save -> reload -> summary tick -> second restart. It also explicitly preserves the base Engine's live account result and synthetic rotated credential. `:944-969` retains ordering/rejection/no-enqueue coverage, and `:792-818` retains blocked-transport result durability.
- Exact-head PR run `48029660116` and push run `48029653430` both completed with **success**. PR logs confirm Ubuntu and Windows each **35 tests / 35 pass / 0 fail**, browser **18 passed**, and all applicable build/server smoke/Docker/package jobs succeeded. Non-tag publication was skipped.

The branch's shared Store boundary is structurally compatible with the agreed base `commitAccounts` direction: retain one FIFO, execute against latest unrelated notification state, preserve same-ID account identities and publish supplied notification fields only after rename. The actual merged base/parity/adapters/notifications revision still needs its own source reconciliation and full hosted CI before main integration. This is approval of the reviewed notification repairs, not a claim that an unconstructed merged revision is verified or that real CAPTCHA flows passed.
