# Notification delivery contract

## 1. Scope / trigger

`server/notifications.js` owns the additive unattended-notification feature. Keep private notification state separate from `settings`, which `/api/state` exposes. Do not change gateway operations, authentication checkpoints or check-in request counts to deliver alerts.

## 2. Signatures

- Authenticated `GET /api/notifications` -> `{ channels, events }`.
- Authenticated `PUT /api/notifications` with a partial `{ channels?, events? }` -> the public projection.
- Authenticated `POST /api/notifications/test` with `{ channel: "webhook" | "telegram" | "bark" }` -> `{ ok, channel, message }`.
- `captureResult(account, result, source, { message, safeMessage, scheduleRunDate })` synchronously sanitizes the outcome and returns `{ at, event, payload, daily, dedupReason, legacyReasons }`; `daily` is a detached `{ date, accountId, record }` for scheduled work, otherwise null. Capture never changes live `notifications.daily`. `enqueueResult(account, result, source, { outcome, message, safeMessage })` queues outbound work, reusing an Engine-provided already-committed capture. Direct callers without `outcome` have their captured daily candidate committed before delivery on the notification queue. `safeMessage` consumes the operation-context secret registry; do not change `ctx.note(kind, ok, message)`. Engine attention finally blocks capture before `finish(account, ctx)` clears that registry, await the original finish without notification catches, then enqueue only the detached captured outcome after successful persistence; enqueue never re-reads the cleared context.
- `await notifications.tick(now)` follows scheduler work. `await notifications.flush()` observes the isolated queue in tests.

## 3. Contracts

- `state.notifications.channels` seals Webhook URL/headers, Telegram botToken/chatId, and Bark deviceKey using Store's SecretBox. Bark serverUrl is public and cannot contain a query or embedded credentials.
- Secret omitted/empty preserves; `null` clears. Header `{}` preserves. Validate patches inside the configuration queue against the latest committed configuration. `Store.save({ notificationConfig })` deep-copies only channels/events; every save snapshots live state at execution, not enqueue time. Publish those fields into the existing notification object only after rename succeeds. A failed candidate must never be visible to GET, transport, an unrelated save or restart; private receipts/daily aggregates remain attached.
- Public fields are Webhook `enabled/hasUrl/hasHeaders`, Telegram `enabled/hasBotToken/hasChatId`, Bark `enabled/serverUrl/hasDeviceKey`, and `events.failure/attention/dailySummary/summaryTime`.
- Outbound JSON POST uses `requestJson`, the configured timeout, manual redirects and normal HTTPS verification. Telegram origin is fixed. No raw upstream failure body/URL/stack reaches API messages or notification logs.
- Private deduplication keys are SHA-256 of channel/account/safe reason. Only `attention && account.needCode` with one of the three exact built-in missing-code hints (initial 2FA setup, adapter pending-code hint, parity pending-code guard) captures the stable private `["attention", "two-factor-code-required"]` reason. Keep the original displayed message and error unchanged. Rejected/expired codes, Turnstile and credential failures are not in that whitelist and retain their own safe-message keys; no assumed account errorCode/needTurnstile fields or broad attention grouping. Read all three prior message-hash aliases before reserving the stable key so existing six-hour receipts still suppress synonymous hints across restart without rewriting or extending them. The detached capture owns that classification; enqueue never reads mutable attention flags. `Store.save({ notificationReceipt: { kind: "dedup" | "sent", key, at } })` writes a local detached reservation and publishes it only after rename, retaining the notification object and all other fields. A failed reservation starts no HTTP and leaves no in-memory/disk suppression. A durable reservation suppresses the same reason for six hours (daily sent: once/date), including restart and uncertain network failure.
- Automatic alert and summary delivery calls `prepareChannel(channel)` before any reservation. Missing Webhook URL, either Telegram token/chat ID, or Bark server/device key leaves both receipt maps untouched and starts no HTTP. Keep the prepared configuration for the subsequent request, even across the awaited durable reservation; a request that actually starts retains its reservation on rejection/timeout/network failure.
- Capture the scheduled candidate before the existing account save, then `await store.save({ notificationDaily: outcome?.daily })`; enqueue delivery only after that save succeeds. `notificationDaily` contains `{ date, accountId, record: { result, reason, label, at } }`. Store clones the candidate at submission, reads latest live state when its FIFO write executes, merges only this date/account into its disk snapshot, then publishes the record into the existing notification object after successful rename. A failed candidate is neither live nor persisted by later unrelated saves/ticks; an earlier committed daily record remains unchanged. The aggregate is durable with the account result independently of earlier blocked HTTP. Keep the account save outside notification isolation catches: `STORE_WRITE_FAILED` still rejects the operation and never starts delivery for that outcome. Do not roll back existing live account results/history/activity or rotated credentials; ordinary later saves retain base Engine semantics. `commitAccounts({sites,accounts})` shares the Store FIFO, snapshots unrelated live notification state at execution and publishes only its own collections, preserving `state.notifications` identity.
- Daily aggregates retain the latest **scheduled** result per account/nominal local date, independent of activity/history caps. `account.scheduleRunDate` is selected before jitter from the normal nominal candidate, preserved across retries/restart, cleared without a plan, and snapshotted at scheduled Engine entry. Scheduler also retains runtime `runningDates: Map<accountId, date|null>` from dispatch through finally cleanup: timezone/reschedule/disable changes to the live plan must not relabel an active occurrence. `ready(date, now)` checks this marker before skipping a future or disabled live plan; a known active date at/before the summary blocks it (unknown active date conservatively blocks), but an actual unrelated later-date run does not. Manual/batch runs cannot replace aggregates. Attention/unavailable count as failed. Summary ticks consider retained prior dates and today; wait for unfinished occurrences at/before that date, then send once per channel/date after its local HH:MM (all prior dates are already due). Unrelated later-date runs/retries do not delay it. Retain eight dates.
- Preserve `nextRunAt`'s number/null API and base R14/R15 semantics while attaching date metadata: `previousRunAt` nominal filtering, overlapping-tick due recheck, DST valid/gap/fold conversion all remain. Deriving the occurrence date from completion/retry/jittered due time is forbidden.

## 4. Validation / error matrix

| Condition | Result |
| --- | --- |
| Missing management session when required | 401 AUTH_REQUIRED |
| Foreign Origin on a write | 403 ORIGIN_FORBIDDEN |
| Unknown channel/field, wrong type, bad HH:MM/token/header/URL | 400 BAD_REQUEST; no partial configuration mutation |
| Public HTTP URL, URL credentials/fragment, Bark query | 400; HTTPS required except HTTP loopback fixtures |
| Redirect, timeout, TLS, HTTP rejection, Telegram ok:false, Bark non-200 code | Test returns ok:false with fixed safe message; no credential echo |
| Notification enqueue/delivery failure | Account result/exception and upstream request count unchanged |
| Account save/rename failure with notificationDaily | STORE_WRITE_FAILED propagates; no aggregate publication or delivery; later ordinary save/tick cannot revive the candidate; prior committed aggregate stays intact |

## 5. Good / base / bad cases

- Good: save a Webhook and an encrypted Authorization header, reload public flags, test the saved channel, and verify a synthetic receiver's JSON.
- Base: no notifications key in a version-1 state -> lazy disabled-channel defaults; existing account operations continue.
- Bad: PUT disables Webhook and supplies an invalid summaryTime -> reject both changes, not just the time.
- Daily candidate cases: good -> original account save commits its captured record even behind blocked HTTP; base -> manual work has no daily candidate; bad -> rename fails, unrelated save/reload persists existing live account results/grants but not the rejected daily record.

## 6. Required tests

`test/notifications.test.js`: encryption/restart/public projections; three outbound URLs/bodies/headers; auth/origin and atomic input validation; fixed safe transport errors; six-hour reason/account deduplication across restart (including all three missing-code synonyms, retained legacy message receipts, exact expiry and independently delivered invalid-code/Turnstile/credential reasons); attention preserving thrown gateway errors; scheduled summary counts/reasons/timezone and waiting for running/retry work. Real scheduler regressions block synthetic upstream work, call the actual timezone route/rescheduleAll, tick a prior summary while the live date is future, then complete/capture and verify one final summary across restart; independently run actual unrelated next-day work and verify it does not block the prior summary. Daily-candidate regressions must assert capture-before-save/no enqueue on rejection, failed real rename -> unrelated successful save -> reload -> summary tick (with both no prior record and a committed prior attempt), preserved rotated credentials/base live results, candidate detachment, FIFO concurrent config/receipt/other-account merges and unchanged notification object identity. `e2e/notifications.spec.js`: Settings-only save/test, empty post-save secret inputs, and real fake-upstream receipt. Run all tests/build/browser/Docker/package jobs only on GitHub-hosted Actions.

## 7. Wrong vs correct

Wrong: append the hook after `throw error` or after a finally block that rethrows; attention from renewal is never delivered. Correct: enqueue in the existing persistence finally after save, catching notification failures separately while preserving the original exception.

Wrong: `if (daily[date][id]) continue` before checking retries. Correct: scheduler running/busy/retry and same-day nextRunAt block a summary even when an earlier attempt already has a record.

Wrong: skip a future live `scheduleRunDate` before checking the actual running occurrence, or move a blanket busy check ahead of that skip. Correct: check immutable runtime `runningDates` first, so a rescheduled D run blocks D but genuinely unrelated D+1 work leaves D eligible.

Wrong: mutate live `daily` before a save and only suppress enqueue when it rejects, or roll back the entire executed account operation. Correct: capture a detached daily candidate before save; commit/publish it after rename with the unchanged base live account semantics.
