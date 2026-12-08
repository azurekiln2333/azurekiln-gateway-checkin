> Historical preflight. Superseded on 2026-12-09: PR #7 merged as d6fa166 after all applicable checks passed; PR #6 then merged as d2b9d25 after PR 48123149646 and push 48123142695 passed. Main d6fa166 already published an anonymously pullable image. The records below retain their original fixed-source evidence, not current blockers.

# Read-only parity synchronization preflight — fixed c20c865

## 1. Result, authority and pins

**The next #7 synchronization is a bounded semantic union, not an Engine/Store replacement.** Keep parity's integrated secured Engine/context/structure routes and confirmed timeline; layer the already-approved notification hooks and one-FIFO save options onto those owners. Keep the notification scheduler unchanged unless the finally merged parity successor actually changes it. This is preparation only: no merge/rebase/merge-tree, product/test/spec/workflow edits or parity-checkout Git writes occurred.

User explicitly authorized this useful read-only continuation after standalone notification approval, restricted durable output to this existing task's research directory and asked not to make repetitive records-only pushes. p3 retains parity source/Git ownership. Coordinator is wA6:p9. All execution validation remains GitHub-hosted; local operations were Git object/text/metadata inspection and gh/Herdr coordination. No local tests/builds/analyzers/install, container/image pull, artifact download or real-account access.

| Pin | Full SHA / role | Evidence boundary |
| --- | --- | --- |
| N | `2cb74377022a6969d6ba0569b196a77ecd977580` | Independently approved notification product/test head; PR 48048431558 / push 48048419399 success, 197/197 each OS and 24/24 browser plus all applicable delivery jobs |
| NR | `912eaad4930716655b77ce78b31c9404fea69166` | Sole notification closeout, parent N; only three task records changed. PR 48049582331 / push 48049574159 success, again 197/197 and 24/24, syntax/build/smoke/Docker/package success; non-tag publication skipped |
| P | `c20c865976dd737fcb41dac4fd9d911833eb173b` | User-pinned parity integration source, parents `53c78cb0831adc6a828fe837bff70512019553ce` + `cb94d6f3052a00ab6f92fb06b35be5880e45feb5`; read with `git show`, never its moving worktree |
| B | `04e3b01ce8e61d020c05ffb57f48a33708ebbbea` | Actual N/P common ancestor; already integrated #3/#4/#5 |

All `P:path:line` anchors below mean the immutable P object, not current parity files. P itself has PR 48049273317 / push 48049263520 **failure**, 299 / 292 pass / 7 fail each OS, with downstream delivery jobs skipped. Failure metadata/log-failed identify base R05/R02 and detail/preview/one-off cases; p3 owns repairs. This record neither certifies P nor labels those failures old/no-op. PR #7 had already advanced to `c0fa65c20f9d9209770c32f036ab71bf4efbd410` when inspected; do not silently substitute that head into P's anchors or copy its active WIP. Re-pin the coordinator-approved final #7 main after its successful reviewed merge.

N's independent approval, historical N04/N05 approvals and approved stable-reason repair remain valid. A future merged P-successor+N tree needs its own exact-head audit/CI; preparation does not reopen or preapprove either.

## 2. Complete source/context read and actual overlap

Read the complete existing notification PRD/design/implement/progress/all research and updated independent final report; canonical takeover continuation/base context contract; P PRD/design/implement/continuation/account-verification spec; complete P Engine, Store, scheduler, routes (all 1187 lines), ephemeral-session module; relevant full context/pending/atomic/account-edit/timezone/ephemeral-redaction and extension protocol/widget sources/tests. Compared B→P adapter diffs and N→P shared files. No conflict simulator was used.

Actual ancestor B changed-path intersection is exactly:

- `.trellis/spec/backend/index.md`
- `docs/api.md`
- `server/engine.js`
- `server/index.js`
- `server/store.js`

These are independently changed paths, **not a prediction that all five will have textual conflicts**. P's `server/scheduler.js` is exactly B blob `fba0bf121b4bf8a5c5710275c0b051b616bfc4b4`; N/NR scheduler `4f51521` is therefore the only changed scheduler at these pins. Notification service/settings/new tests are N-owned and absent from P, while parity detail/transfer/context UI/tests are P-owned and absent from N. Keep the union.

P's main parent cb94d6f differs from B only in takeover continuation records (88 lines), not runtime/tests/UI/workflow. NR is not yet explicitly synchronized to that records-only main; later authorized #7 main merge naturally includes it. Do not perform a separate records-only baseline merge now.

## 3. Minimal Engine reconciliation

### 3.1 Start from P's secured parity context, not N's older feature context

Retain P `server/engine.js:83-162` in substance:

- Ephemeral site descriptor is detached (`:84-86`); pending holder is per-ephemeral context or Engine.pending for saved accounts (`:87-93`). `hasPending`/non-consuming `takePending`/success-only `clearPending` use this holder (`:124-135`).
- `collect` reads that exact holder and all starting/replaced/session/Turnstile values; protected fetch, SecretScope safeValue/safeError and checkpoint remain (`:137-161`). Preserve ctx.note append semantics.
- Ephemeral contexts register no Store scope and scrub no shared Store activity (`:148,156`); persist/checkpoint skip temporary or detached accounts (`:158,166`). Do not reintroduce N's global-pending/destructive-read/shared-site/ephemeral-scrub behavior by taking an entire old file.
- Keep same-ID account identity checks, sealed sessionId migration and mark-before-scrub (`:165-196`), plus checkpoint after the newly added pending-factor branch (`:219-223`). STORE_WRITE_FAILED never becomes authentication fallback.
- P finish clears one-shot Turnstile before persistence and clears secrets in finally (`:199-209`). Notifications do not replace or catch that finish.

N adds only constructor notifications reference and `captureNotification`/`notifyResult` helpers. Merge these additive pieces into P without replacing its context/ensure/persist/finish or code/turnstile option signatures.

### 3.2 Four attention exits

P anchors: status finally `:327-329`, login finally `:449-452`, renew finally `:474-476`, verifyUnlocked finally `:512-515`. Preserve each P `completePeriod` invocation, error/return behavior, options and cleanup. In each existing finally:

1. Retain necessary period mutation first (login/verify).
2. Capture detached safe attention outcome synchronously while ctx scope and current attention/needCode remain valid.
3. Await **the original P finish**.
4. Only on success call N notifyResult with that outcome; pass no sanitizer/ctx to delivery and never recapture a missing outcome.

Do not place the observer after a rethrow or outside the finally. Do not wrap finish in the notification isolation catch. Save failure still wins, clears the scope and leaves no enqueue/receipt. `verifyUnlocked` retains P's public `{ok,message,needCode,needTurnstile,turnstileKind}` projection and saves under the held lock without calling locking `verify` recursively.

### 3.3 Scheduled checkin and confirmed timeline

P `:334` has the required `checkin(id,source,{turnstile})` signature; keep it. Add N nominal schedule date snapshot **before** `exclusive` so a waiting scheduled occurrence cannot be relabeled. Retain P request-local turnstile setup and nested error/confirmation/checkpoint behavior. P inner cleanup clears turnstile and persists at `:396-400`; outer scope cleanup is `:410-412`.

Keep `completePeriod`/`confirmCheckin` at P `:402-403`, then lastRun/history mutation `:404-407`. Only then insert N safe detached capture and replace **that same original save at :408** with `save({notificationDaily:outcome?.daily})`; enqueue after success, retain outer clearSecrets. This ensures the daily aggregate and new confirmed timeline are durable together without a second account transaction or whole-account rollback.

Keep P `confirmCheckin`/recentCheckins/batch detail additions (`:286-304,550-572,644-651`). Notification aggregate date is nominal scheduleRunDate; parity calendar uses its existing confirmed-time/upstream-period contract. They are different data sets: do not redefine the calendar around notification date or derive daily aggregates from capped checkins/history.

### 3.4 Stable reason compatibility already in N

The N service's exact three missing-code whitelist already includes P's pending guard `该账号开启了两步验证：请输入验证码` (`P:220`). Keep attention+needCode+exact-safe-message membership and stable tuple plus old message-hash aliases. P now has real needTurnstile/turnstileKind, but this is **not** permission to normalize all needCode or group different Turnstile/invalid-code/credential messages. Original failure/display messages remain unchanged.

A known test expectation needs precise integration adaptation: N `notifications.test.js` currently verifies the second actual prompt matches adapter `请输入一次验证码`; P ensure deliberately returns its guard `请输入验证码` before calling the adapter. When constructing the authorized merged tree, assert the correct exact new guard/approved synonym while retaining the original `deliveries.length === 1`, changed display-message evidence, repeat suppression and independent different-reason assertions. Do not treat that different expected prompt as proof of a new product dedup failure or remove the original count contract.

## 4. Minimal Store and scheduler reconciliation

P Store `:1-236` is the secured base spine plus MAX_CHECKINS; N has the same spine plus notification save options. Keep **all** base `#snapshotState(state,sourceState)`, source scopes, `#writeSnapshot`, `#captureCandidate`, `#materializeCandidate`, `#publishCollection`, encryption/migration/rejection semantics. Combine N's save options with P MAX_CHECKINS/markCheckin (`P:240-247`); do not take P's plain `save()` over N options or remove the timeline method to take N's entire Store.

One queue remains `this.writing`; capture submitted config/receipt/one daily record immediately, snapshot latest state at execution, call `#snapshotState(nextState,this.state)`, write/rename, then publish only supplied notification fields. `commitAccounts` still publishes only collections, preserving same-ID outer refs and service.state. No account-result/grant rollback, no separate notification writer, no nested queued save inside a queue callback. The approved seven mixed Store regressions now execute this contract and must remain intact when markCheckin lands.

At P there is **no scheduler delta** to reconcile. Preserve N's numeric/null nextRunAt projection/private `{at,date}`, scheduleRunDate before jitter/retry preservation/disabled clearing and immutable runningDates from dispatch through finally. Keep N ready's active-date check before future/disabled live-plan skip and real unrelated D+1 allowance. R14 due recheck/previous nominal filter and R15 DST rule remain exact. If final parity main changes scheduler later, inspect that explicit delta rather than assuming P's unchanged blob.

## 5. Routes, structural locking, UI and delivery wiring

Use P index as route owner. Preserve `structure -> sorted account locks -> Store FIFO` (`P:index:152-159`), detached validation/membership publication (`:215-332,617-738,790-864,962-1010`), pending clear only after successful candidate commit, same-value retry preservation, PUT public view after its own lock and user-owned import/export byte semantics. Notification configuration/receipts join Store FIFO without acquiring structural/account locks.

- Add NotificationService import/construction plus engine.notifications/notifications.scheduler to P initialization (`:143-160`), retaining ephemeralSessions and structural helpers.
- Add only existing authenticated notification GET/PUT/test routes alongside P settings. Preserve P timezone structuralWrite (`:770-778`), which fixes a detached account/import plan overwrite without waiting for all operation locks. Existing N04 real running scheduler/timezone summary test must still run concurrently and remain meaningful.
- Keep notification private state outside P public fullState settings/accounts/activity/batch (`:184-192`). Do not export private notification credentials in parity's account export (`:436-456,1055-1067`). Account export is explicitly secret-bearing on user request; notification config is still write-only.
- Keep one-off preview/checkin-once on P ephemeralOperation (`:411-434,865-961`), with no saved-account notification hook. They bypass saved Engine methods deliberately. A temporary error must not create notification daily/receipt/account/activity writes. Retain site cloning and pending binding.
- Keep server close ephemeral cleanup (`:1155`) and include notifications in the returned app DI shape without dropping any existing return field (`:1156`). Preserve shutdown rejection handling.
- Keep N SettingsDialog baseline/latest comparison, accurate toast and NotificationsSettings child; P does not change these files at the pins. Keep P detail/transfer/batch/one-off widgets, styles, freshStatus, exact username handling and E2E fast-batch behavior. Union backend index/API docs; no unrelated formatting/default changes.
- Adapter B→P changes are limited calendar/status projection and Sub2API user identity learning. Keep merged #5 protocol/encryption/login-grant/Turnstile consumption and success-only pending clear hooks. Do not copy old standalone adapter implementations.

## 6. Necessary actual merged-head gates

These are future GitHub-hosted assertions, not executable work applied by this preflight.

| Gate | Retain / extend actual path |
| --- | --- |
| P1 all approved N slices | 197 standalone tests plus existing N04/N05/F01/F02/F03/R14/R15 cases unchanged in meaning, including all ten real secret/finish cases and seven mixed Store cases. Exact pending-hint expectation may follow section 3.4, not lower counts. |
| P2 real saved challenge continuation | Real route + actual adapter: initial manual-code hint -> P guard -> wrong code -> fresh success; stable reason once/6h, wrong-code reason independent, original pending retained until successful adoption and checkpoint. No extra password POST or reused answer. |
| P3 one-use cleanup/notifications | Saved login/renew/checkin/save-time verify with real Turnstile old/short/Unicode/code echoes, capture while scope alive, zero raw secret in public/daily/payload/log/disk, only detached outcome after finish; failed final save no enqueue and later commitAccounts cannot revive daily. Keep header/cookie response-secret coverage. |
| P4 actual structural routes + candidates | Block FIFO -> real PUT/import -> concurrent config/daily/receipt -> actual timezone route; final plan/scheduleRunDate reflect final timezone, same-ID refs and service.state survive, no lost account/config/receipt. Extend existing P timezone tests to assert nominal date when present. No nested lock or whole-state rollback. |
| P5 running occurrence vs timezone/disable | Existing real blocked scheduled retry -> actual timezone route/rescheduleAll -> summary tick -> final capture/restart, plus actual unrelated D+1 work. P structural settings must not acquire every account lock and break this allowed overlap. |
| P6 timeline plus aggregate durability | Successful/uncertain-confirmed scheduled checkin records confirmed history/calendar and captured nominal daily in the same original save. Failed final rename leaves prior daily intact while existing live result/calendar/grants remain base/parity-owned semantics; subsequent account candidate cannot resurrect rejected daily. |
| P7 unsaved non-notification boundary | Real preview/checkin-once continuation/fallback with notifications enabled: no Store.save/record/notification enqueue/receipt/daily/global pending, no shared site mutation; both caller bindings isolated and successful once discarded. |
| P8 source/API/UI/delivery union | Preserve dedicated notification auth/origin/write-only API, import/export/details/batch/verification and settings browser tests together. p3-owned installed-extension E2E must stay in workflow/package gates; no browser engine in runtime. |
| P9 actual evidence | Final P successor alone reviewed/all-green -> coordinator #7 merge/main run -> notified N sync -> exact resulting PR/push all applicable success plus fixed shared-delta review. Then only coordinator merges #6 and validates final main. Never certify this future tree using P/NR ancestors. |

## 7. Next owner action

No baseline sync is authorized by this read-only record. Keep NR clean except these new research notes, do not push another records-only head. Wait for coordinator's reviewed/all-green #7-main notice; re-pin that exact SHA, compare it against P to incorporate p3's real repairs/extension changes, then perform the separately authorized minimal merge in the notification checkout only. Preserve all prior approvals and report new evidence rather than rewriting historical red/green claims.

## 8. Current five-file union audit — fixed P `238efb4` / NR `912eaad` (2026-12-08)

This is the current read-only preparation record requested before #7 merges. No parity sync, merge, rebase, product edit, test edit, or Git write was performed. The immutable comparison uses `git show` for P `238efb4be8ef37d040f434c1eec14ff2c8744dfb` and NR `912eaad4930716655b77ce78b31c9404fea69166`, with common ancestor B `04e3b01ce8e61d020c05ffb57f48a33708ebbbea`. The exact changed-path intersection is five files: `.trellis/spec/backend/index.md`, `docs/api.md`, `server/engine.js`, `server/index.js`, and `server/store.js`.

| Shared path | Minimal union decision |
| --- | --- |
| `.trellis/spec/backend/index.md` | Keep the union. P owns account verification, ephemeral continuation, extension and secret-boundary guidance; NR owns notification delivery, write-only configuration and daily-summary guidance. Both additions are additive; do not replace one section with the other. |
| `docs/api.md` | Use P as the account/API content owner and retain its import/export, detail, batch, preview/checkin-once and verification contracts. Add NR's notification GET/PUT/test endpoints, private `has*` response fields, six-hour receipts and daily-summary semantics. Do not copy either whole document over the other or expose notification secrets through account export/state. |
| `server/engine.js` | Use P's secured Engine/context as the owner: detached ephemeral site, per-context pending, non-replay check-in, `retryAuth:false`, checkpoint/clearSecrets boundaries, confirmed `markCheckin` timeline and batch/detail behavior. Add only NR's notification reference, detached `captureNotification`/`notifyResult`, four attention hooks, and scheduled nominal-date/daily-candidate flow. Capture safe attention while the scope is alive, await the unchanged P finish, then enqueue the detached outcome only after finish succeeds. The scheduled check-in must capture its daily candidate before the same original save and enqueue after that save; never transplant NR's older context/finish implementation. |
| `server/index.js` | Use P as the route owner. Preserve structure-lock ordering, sorted account locks, detached candidate import/export, preview/checkin-once ephemeral routes, body limits, timezone structural writes and ephemeral-session shutdown. Add NR's NotificationService construction/wiring, authenticated notification routes and returned DI field. Do not restore NR's older mutable account routes, and do not add notification hooks to one-off ephemeral operations. |
| `server/store.js` | Use P's secured Store/candidate spine and add NR's optional notification save fields to the same `this.writing` FIFO. Retain P `commitAccounts`, SecretScope/sanitizer, publish-after-rename, same-ID live references, `MAX_CHECKINS` and `markCheckin`. Clone config/receipt/daily candidates at submission, merge against latest execution-time state, publish only supplied notification fields after rename, and keep `state.notifications` identity. No separate notification writer, whole-state replacement, swallowed rejection, or account-result/history/credential rollback. |

Cross-cutting invariants for the later authorized sync:

- Preserve the ephemeral disposer and zero Store/activity/notification/global-pending writes, detached site metadata and bound continuation state for preview/checkin-once.
- Preserve saved capture → original awaited finish/save → detached enqueue ordering. A failed final save must not enqueue or revive a rejected daily record through a later `commitAccounts` or ordinary save.
- Preserve one shared Store FIFO and the P `markCheckin` timeline; notification config, receipt and daily candidates must not create a second persistence queue.
- `server/scheduler.js` is outside this exact five-file overlap. Keep NR's occurrence-owned `runningDates`, nominal-date and summary readiness behavior; do not reintroduce it by replacing P's secured Engine/Store files wholesale.
- The installed-extension fixture remains coordinator-owned and unchanged; this record does not certify or alter its current `SESSION_LOST` stage.

All validation for the eventual merged tree remains hosted-only. The next action is to wait for the coordinator's explicit post-merge #7 SHA, re-pin it, and repeat this five-path semantic audit before any authorized notification-branch sync.

## 9. Existing regression evidence and minimum mixed additions — P `4301704` / NR `912eaad` (2026-12-08)

### What the existing suites already prove

- **Ephemeral zero-write boundary, without notifications:** parity `test/parity.test.js:102-125` (preview), `:211-256` (checkin-once), `:299-325` (same-caller continuation), and `:338-388` (cross-binding isolation) assert no saved accounts, activity, saved pending and unchanged `state.json`. `test/parity-ephemeral-redaction.test.js:84-121` additionally counts `Store.save`, checks no accounts/activity/pending and verifies bounded secret disposal. These are real HTTP `POST /api/accounts/preview` and `POST /api/accounts/checkin-once` entries, but the fixed P tree has no NotificationService, so they do **not** prove zero notification daily/receipt/dedup writes or zero notification enqueue/delivery after #6 composition.
- **Saved capture → finish/save → enqueue:** notification `test/notifications-integration.test.js:84-224` runs the real Engine entries for `status`, `login`, `renew`, `verify` and scheduled `checkin`, with success and rename-failure variants. `:109-116` captures while the context is live; `:118-123` observes `finish`; `:124-132` observes the original save (including the scheduled `notificationDaily` candidate); `:134-145` observes detached enqueue; `:159-160` proves no delivery before persistence; `:181-188` proves failed persistence rejects and never enqueues; `:200-202` asserts capture/finish/enqueue order. This is strong direct Engine evidence, but it must run unchanged against P's secured Engine/Store owner after composition; it is not proof that parity's ephemeral routes or `markCheckin` timeline survived.
- **Mixed Store FIFO and failure recovery:** `test/notifications-store-integration.test.js:57-179` covers `commitAccounts` interleaved with notification daily/config/receipt candidates, live object identity and execution-time state; `:185-279` covers failed account/notification candidates and later cross-API writes/reload. It does not assert P's `markCheckin`/`lastCheckedInAt` timeline in the same mixed write.

### Minimum additions after authorized #7 sync

1. **Extend `test/parity-ephemeral-redaction.test.js`** with one notification-enabled HTTP case that exercises both real one-off endpoints: `POST /api/accounts/preview` followed by the same-bound `POST /api/accounts/checkin-once` continuation. Configure a synthetic webhook receiver, snapshot `app.store.state.notifications` and the on-disk bytes, and spy `app.notifications.enqueueResult` plus outbound delivery. Assert: zero new `Store.save` calls after the baseline setup; zero enqueue and zero receiver requests; notification object/daily/sent/dedup unchanged; `state.accounts`, `state.activity` and saved `engine.pending` unchanged; disk bytes unchanged; and the shared live site's `info` unchanged. Keep the existing redaction, caller binding and disposer assertions. This is the missing post-parity **ephemeral → no notification side effect** gate.
2. **Extend `test/notifications-store-integration.test.js`** with one successful mixed candidate case using the same FIFO: call P's real `store.markCheckin(liveAccount, { at, periodKey, rewardText })`, submit a detached `commitAccounts({ sites, accounts })` replacement and a detached `save({ notificationDaily })` candidate, mutate caller inputs after submission, then reload. Assert: the surviving same-ID account reference is retained; `checkins[0]`, `lastCheckedInAt`, period/reward and the notification daily record all persist after rename; unrelated notification config/receipt and latest live activity/credentials survive; and the notification object identity remains stable. Reuse the existing `:57-179` ordering and `:185-279` failure-recovery matrix rather than adding another Store abstraction. This is the missing **P timeline + N daily candidate** gate.
3. **Do not add a duplicate capture-order test.** Keep `test/notifications-integration.test.js:84-224` unchanged in meaning and run it on the merged P owner. If the integration changes only placement, its existing capture/finish/save/enqueue spies are the authoritative regression; add no new feature or route wrapper solely to repeat those assertions.

These are two new mixed regressions plus one existing full-suite gate. No notification behavior, parity product code, fixture, scheduler contract or public API should be changed merely to satisfy this checklist.
