# Account parity source review

**Conclusion: do not merge the reviewed revision.**

- Reviewed baseline: `63d6466c300826d5cf9c2ceed5c6bd950f258c55` on `feat/account-parity`.
- Checkout: `E:/MyNewProjects/Temp/azurekiln-gateway-checkin-parity-20261208`.
- Date: 2026-12-08. Source-only independent review; no product or test files changed.
- All anchors below refer to that baseline, including files currently edited by p3. They are not claims about later fixes.
- Inputs: base task check context and shared credential contract; takeover PRD/design/implementation; parity PRD/design/implementation; legacy `37761be:public/accounts.js` and `public/app.js`; local New API protocol source.

## P01 — v1 browser migration never normalizes v1 records

**Severity: high; R08.** `web/src/components/TransferDialog.vue:22–47` reads either legacy key and wraps its account array directly in a v2 export document. `server/index.js:373–375` rejects a record without `provider`. The real v1 format permits missing provider/site; legacy `37761be:public/accounts.js`, `parseLegacyDocument`, explicitly inserts `provider: chatflows` and the fixed Chatflows site before validation.

- Trigger: populate only `chatflows-checkin.accounts.v1` with `{version:1,accounts:[{id:'42',name:'old',email:'a@example.test',token:'valid-token'}]}`.
- Result: migration returns 400 unsupported provider and restores no accounts.
- Minimal regression: browser test with the actual versioned v1 shape and missing provider/site, assert imported account, correct site and preservation of browser data on an invalid record. The existing browser test uses an unversioned v2 array and does not cover this path.
- Recommendation: normalize the selected v1 document using the old conversion rules before invoking the existing import endpoint.

## P02 — export drops credentials and cannot round-trip supported account modes

**Severity: high; R21.** `server/index.js:317–336` serializes every New API account as username/password and every Sub2API account as token/refresh token. It drops auth mode, New API access tokens, password credentials for Sub2API, and TOTP for both. `transferEntry:404–411` requires a password for New API and an access token for Sub2API.

- Trigger: create a valid New API token account (`userId=7`, access token, no password), export, import into a fresh instance.
- Result: exported password is empty, import rejects the document. Sub2API password-only accounts without an established access token similarly produce invalid files; other accounts silently lose password fallback/TOTP.
- Evidence of advertised guarantee: `docs/api.md:129–131` says an export always re-imports; `TransferDialog.vue:152` says exports include 2FA keys.
- Minimal regression: round-trip each gateway/auth-mode combination, with TOTP and refresh/password fallback where configured; verify equivalent credential capability and auth mode.
- Recommendation: retain legacy v2 import compatibility while defining and preserving all current account credential fields in the portable format. This is a shared public format decision for p3/coordinator.

## P03 — valid legacy passwords and labels are rejected by narrower import validation

**Severity: medium; R08/R21.** `server/index.js:406` runs passwords through `transferSecret:363–366`, which forbids whitespace. Legacy `validatePassword` accepts any nonempty string up to 8192 characters. `transferEntry:401` limits labels to 40; legacy `MAX_NAME` is 60.

- Trigger: import an authentic old New API record with password `a b`, or a 41-character name.
- Result: the complete document is refused although the old application saved/exported it successfully.
- Minimal regression: legacy import with internal/leading password spaces and label lengths 40/41/60; verify exact bytes survive.
- Recommendation: preserve legacy accepted values at the transfer boundary rather than reuse token validation for passwords.

## P04 — R16 persists because the engine invents a reset in the panel timezone

**Severity: medium; R16/R19.** `server/engine.js:216–222` fills missing upstream `nextResetAt` with panel midnight. `web/src/state.js:113` trusts this before looking at date keys. `freshStatus:118–121` still compares site keys to panel-local read/current day; that is not an upstream timezone.

- Trigger: UTC New API site, panel Asia/Shanghai, query at 07:55 Shanghai with checked-in status, then advance to 08:01 when UTC rolls to a new day.
- Result: the generated Shanghai-midnight reset keeps the card checked until 00:00 Shanghai, preserving the original R16 failure. Conversely a UTC check-in after Shanghai midnight can be immediately treated as stale when its date differs from the panel date.
- Minimal regression: test the actual `engine.verify/login/checkin -> view -> freshStatus` path across that boundary, including the generated `nextResetAt`, not a handcrafted status without it.
- Recommendation: distinguish actual upstream reset facts from local schedule estimates; do not publish a panel-midnight estimate as the upstream reset. Where the site does not expose its timezone/reset, use a deliberate refresh policy and preserve unknown facts rather than fabricate them.

## P05 — save-time Turnstile is omitted; automatic login uses a second source

**Severity: medium; R10.** `server/index.js:710–738` never reads `actionTurnstile(body)` for POST/PUT account. `engine.verify:393` has no Turnstile option or assignment. Separately, `newapi.login:248/264` reads `options.turnstile`; `ensure:175` invokes it without options, discarding `ctx.creds.turnstile` set by preview, refresh or check-in.

- Trigger: create/update an account with the documented body Turnstile, or run preview/refresh with a token while password reauthentication is necessary.
- Result: the login POST lacks the query token. Invalid save-time token values are also never validated.
- Minimal regression: parameterized POST/PUT/create/refresh/preview tests with valid and invalid Turnstile; assert exact upstream query and no propagation into saved state.
- Recommendation: p3 owns route/engine plumbing; p5 consumes only `ctx.creds.turnstile`. Existing single input remains canonical.

## P06 — the UI cannot complete unsaved human-verification flows

**Severity: medium; R10/R11/R22.** `AccountDialog.vue:51–69` has no Turnstile or one-time code input/payload. `queryOnce/checkinOnce:104–138` returns attention facts, but `previewResult:141–146` omits an account ID and the only instruction at line 309 directs the user to a saved account detail. The failure banner at line 308 also says the account was saved for a one-off failure.

- Trigger: click “签到一次，不保存” on a token account requiring Turnstile, or preview a password account requiring 2FA.
- Result: no in-dialog verification field or usable continuation exists; the user must save an account to proceed.
- Minimal regression: browser flow that starts with unsaved credentials, gets a challenge, supplies a fresh result/recovery code, completes the intended operation, and verifies zero saved accounts/activity.
- Recommendation: keep human-verification controls in the existing unsaved dialog and preserve the no-save flow; do not route to a nonexistent saved account. Any additional public continuation contract needs coordinator agreement.

## P07 — one Turnstile answer cannot cover both login and check-in

**Severity: medium; explicit shared-contract conflict.** The same `ctx.creds.turnstile` can be forwarded on password login and check-in in one operation (`engine.checkin:279–291`, `checkin-once:683–697`). New API `router/api-router.go:88/155` applies Turnstile separately to both POSTs. `middleware/turnstile-check.go:18–28` calls Siteverify for each. Legacy `37761be:public/app.js`, `turnstileMessage`, explicitly says login/check-in require separate verification. The mock test must not grant unlimited use of one answer.

- Trigger: password-authenticated one-off check-in with no session, on a site protecting both login and check-in. Login consumes the only supplied answer; check-in reuses it.
- Result: check-in receives a consumed result. Simply retrying the ephemeral operation starts login again and consumes the next answer at login, so it cannot make progress. This conflict remains even after P05 is repaired.
- Minimal regression: mock a set of consumed answers; accept each answer once across both endpoints. Assert the adapter never sends a consumed answer again. For a token account, one check-in answer must still succeed.
- Minimal compatible recommendation: consume/clear the single canonical field at the protected POST boundary. Saved accounts can complete login, then accept a fresh answer for check-in using the existing action route. For the ephemeral flow, return the specific next challenge without retrying side effects; do not claim full password+two-challenge completion until a bounded request-local continuation strategy is agreed. Reusing the same string or inventing another token field silently is not a fix.

## P08 — ephemeral 2FA stores unreachable pending secrets globally

**Severity: medium; R22.** `engine.context:115` writes `this.pending` for any account. Preview creates a random ephemeral ID (`index.js:290`); `newapi.login:279/286` and Sub2API login store flow secrets under it. The one-off handlers neither isolate nor clear that entry. No response provides a usable persistent account ID and no global expiration sweep removes it.

- Trigger: repeat preview for an account needing a manually supplied 2FA code.
- Result: pending Map grows with unreachable temporary credentials despite the request ending. The existing disk-only assertion misses this.
- Minimal regression: compare pending count, activity, state bytes, and save-call count before/after successful and challenged ephemeral requests; repeat challenges and inspect no residual entries.
- Recommendation: use a request-local pending holder and dispose of it in `finally`. Ensure integration with p2 checkpoints cannot call Store.save for ephemeral accounts.

## P09 — ephemeral errors and result fields bypass operation redaction

**Severity: high; R02 integration.** `index.js:667/705` copies `error.message` directly into the response; `previewView:304` returns upstream status without masking and `checkin-once:695/698–699` uses raw message/reward fields. These handlers bypass stored-operation outer error/finally boundaries being repaired by p2.

- Trigger: synthetic upstream echoes a short token, non-ASCII password, TOTP or submitted Turnstile in a login error or status message.
- Result: the unsaved endpoint returns it to the browser. The old regex in `http.js:155` does not cover actual short/non-ASCII secrets.
- Minimal regression: echo every transient credential in failures and successful status/message/reward fields; assert none appear in serialized output, logs, activity or state.
- Recommendation: register all ephemeral secrets with the operation collector, sanitize complete public results/errors, and clear at operation end. Do not rely on Store redaction, because these paths intentionally never write the Store.

## P10 — replacing imports race credential rotation outside the account lock

**Severity: high; R04/R06 integration.** `applyTransfer:501–518` clones a duplicate account and `:544` swaps the complete accounts array without `engine.exclusive`. An operation that already holds the old object continues through `persist` on that now-detached object.

- Trigger: block an in-flight refresh after upstream rotates r0 to r1; replace-import the same account using a file containing r0; then release the upstream operation.
- Result: import returns success, old operation seals r1 into an orphan object, and subsequent saves serialize the replacement still holding invalid r0.
- Minimal regression: controlled upstream barrier + replace import + inspect decrypted current account/disk credentials and final identity. Also test simultaneous PUT/DELETE/import.
- Recommendation: coordinate p3 import application with p2's serialization boundary; plan/validate input first, then serialize account replacement consistently. No live test or local test execution is required for the source fix.

## P11 — every import cancels unrelated pending retries

**Severity: medium; R13 integration.** `applyTransfer:545` reschedules every account, including skipped duplicates and unrelated existing accounts. `Scheduler.reschedule:110–118` recalculates time and clears retry.

- Trigger: existing account has an 08:05 retry after an 08:00 failure; import an unrelated account or skip an existing duplicate at 08:01.
- Result: retry resets to zero and the next run moves to tomorrow, even for a no-op import.
- Minimal regression: set retry/nextRunAt, execute skip and unrelated-add imports, assert unchanged values for existing accounts.
- Recommendation: initialize only new imported schedules; preserve untouched accounts and apply only deliberately schedule-affecting replacements.

## P12 — duplicate matching misses the same upstream ID across auth modes

**Severity: medium; R21.** `identityOf:476–479` selects exactly one New API key, `username || userId`, and compares it to the equivalent single incoming key. It does not compare both available identity facts.

- Trigger: existing New API token account has userId 7 and no username; import legacy password record with id 7 and username dana for the same site.
- Result: keys 7 and dana differ, so skip creates a duplicate and replace also adds instead of replacing.
- Minimal regression: cross-mode same site/same verified ID with one side missing username; assert skip/replace keeps one account. Also assert different upstream IDs remain distinct.
- Recommendation: compare stable upstream IDs when available, then use a compatible username fallback rather than collapsing fields into one alternate key.

## P13 — server-provided calendar history never marks days checked

**Severity: medium; account detail acceptance.** `AccountDetail.vue:43–60` constructs `monthRecords` but sets cell.checked only from locally observed `checkins`; upstream record existence is used for reward tooltip only.

- Trigger: first open an account that has upstream monthly history, but no check-in has run through this panel.
- Result: all past days render unmarked and the recent count remains zero despite known history.
- Minimal regression: populate upstream records without local checkins and assert the correct calendar cells have checked styling, dates and reward.
- Recommendation: combine verified upstream records with local confirmations while preserving date authority and avoiding duplicate counts.

## P14 — detail action still trusts stale raw checkedIn

**Severity: medium; R16/R22 interaction.** `AccountDetail.vue:23/83` reads raw account.status and disables the manual check-in button when its cached checkedIn is true. The card uses freshStatus, so repairing only state.js can leave the detail permanently disabled after a day boundary.

- Trigger: keep yesterday's checked status in the cache, advance beyond the real upstream reset, open the detail.
- Result: the card may offer a fresh action while the detail still disables it.
- Minimal regression: same cached account after reset, assert card/detail agree about availability and refreshing status restores correct facts.
- Recommendation: use one shared freshness decision for action availability; historical facts can remain visible separately.

## Hosted verification

- No local lint, type-check, test, build, install or packaging ran; this is required by repository policy.
- Package scripts define npm test/build/start/dev:web, with no separate lint/typecheck command.
- Baseline push run `47980168849`: failure. Ubuntu and Windows verification failed; browser/container/package jobs skipped. Both platforms report 26 passed / 3 failed: token Turnstile test never reached the POST and dereferenced undefined; one-off test referenced an undefined mock helper; recovery-code flow remained in attention.
- p3 had uncommitted `test/parity.test.js` and later `server/index.js` while this review ran. Those edits are deliberately excluded from findings anchored to 63d6466.
- No files outside this report were edited, staged or committed by the reviewer. Findings were sent to the coordinator as discovered; p3/p2/p5 retain ownership of the fixes.
