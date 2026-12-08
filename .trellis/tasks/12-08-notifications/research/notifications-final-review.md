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
