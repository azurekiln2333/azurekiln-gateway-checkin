# Notification delivery contract

## 1. Scope / trigger

`server/notifications.js` owns the additive unattended-notification feature. Keep private notification state separate from `settings`, which `/api/state` exposes. Do not change gateway operations, authentication checkpoints or check-in request counts to deliver alerts.

## 2. Signatures

- Authenticated `GET /api/notifications` -> `{ channels, events }`.
- Authenticated `PUT /api/notifications` with a partial `{ channels?, events? }` -> the public projection.
- Authenticated `POST /api/notifications/test` with `{ channel: "webhook" | "telegram" | "bark" }` -> `{ ok, channel, message }`.
- `captureResult(account, result, source, { message, safeMessage, scheduleRunDate })` synchronously sanitizes the outcome and updates private scheduled aggregates before the existing awaited account save. `enqueueResult(account, result, source, { outcome, message, safeMessage })` queues only outbound work, reusing that capture. `safeMessage` consumes the operation-context secret registry; do not change `ctx.note(kind, ok, message)`.
- `await notifications.tick(now)` follows scheduler work. `await notifications.flush()` observes the isolated queue in tests.

## 3. Contracts

- `state.notifications.channels` seals Webhook URL/headers, Telegram botToken/chatId, and Bark deviceKey using Store's SecretBox. Bark serverUrl is public and cannot contain a query or embedded credentials.
- Secret omitted/empty preserves; `null` clears. Header `{}` preserves. Validate patches inside the configuration queue against the latest committed configuration. `Store.save({ notificationConfig })` deep-copies only channels/events; every save snapshots live state at execution, not enqueue time. Publish those fields into the existing notification object only after rename succeeds. A failed candidate must never be visible to GET, transport, an unrelated save or restart; private receipts/daily aggregates remain attached.
- Public fields are Webhook `enabled/hasUrl/hasHeaders`, Telegram `enabled/hasBotToken/hasChatId`, Bark `enabled/serverUrl/hasDeviceKey`, and `events.failure/attention/dailySummary/summaryTime`.
- Outbound JSON POST uses `requestJson`, the configured timeout, manual redirects and normal HTTPS verification. Telegram origin is fixed. No raw upstream failure body/URL/stack reaches API messages or notification logs.
- Private deduplication keys are SHA-256 of channel/account/safe reason. `Store.save({ notificationReceipt: { kind: "dedup" | "sent", key, at } })` writes a local detached reservation and publishes it only after rename, retaining the notification object and all other fields. A failed reservation starts no HTTP and leaves no in-memory/disk suppression. A durable reservation suppresses the same reason for six hours (daily sent: once/date), including restart and uncertain network failure.
- Automatic alert and summary delivery calls `prepareChannel(channel)` before any reservation. Missing Webhook URL, either Telegram token/chat ID, or Bark server/device key leaves both receipt maps untouched and starts no HTTP. Keep the prepared configuration for the subsequent request, even across the awaited durable reservation; a request that actually starts retains its reservation on rejection/timeout/network failure.
- Record the scheduled aggregate before `await store.save()`; enqueue delivery only after that save succeeds. The aggregate is durable with the account result, independently of any earlier blocked HTTP. Keep the account save outside notification isolation catches: `STORE_WRITE_FAILED` still rejects the operation and never starts delivery for that outcome.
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

## 5. Good / base / bad cases

- Good: save a Webhook and an encrypted Authorization header, reload public flags, test the saved channel, and verify a synthetic receiver's JSON.
- Base: no notifications key in a version-1 state -> lazy disabled-channel defaults; existing account operations continue.
- Bad: PUT disables Webhook and supplies an invalid summaryTime -> reject both changes, not just the time.

## 6. Required tests

`test/notifications.test.js`: encryption/restart/public projections; three outbound URLs/bodies/headers; auth/origin and atomic input validation; fixed safe transport errors; six-hour reason/account deduplication across restart; attention preserving thrown gateway errors; scheduled summary counts/reasons/timezone and waiting for running/retry work. Real scheduler regressions block synthetic upstream work, call the actual timezone route/rescheduleAll, tick a prior summary while the live date is future, then complete/capture and verify one final summary across restart; independently run actual unrelated next-day work and verify it does not block the prior summary. `e2e/notifications.spec.js`: Settings-only save/test, empty post-save secret inputs, and real fake-upstream receipt. Run all tests/build/browser/Docker/package jobs only on GitHub-hosted Actions.

## 7. Wrong vs correct

Wrong: append the hook after `throw error` or after a finally block that rethrows; attention from renewal is never delivered. Correct: enqueue in the existing persistence finally after save, catching notification failures separately while preserving the original exception.

Wrong: `if (daily[date][id]) continue` before checking retries. Correct: scheduler running/busy/retry and same-day nextRunAt block a summary even when an earlier attempt already has a record.

Wrong: skip a future live `scheduleRunDate` before checking the actual running occurrence, or move a blanket busy check ahead of that skip. Correct: check immutable runtime `runningDates` first, so a rescheduled D run blocks D but genuinely unrelated D+1 work leaves D eligible.
