# Real human-verification dialog and paused-operation continuation

## Current source checkpoint — continuation and installed-browser helper

The shared dialog/controller, first-save ID retention, saved action resume and
bounded unsaved code/recovery continuation are implemented in source. The user
subsequently authorized a lightweight installed-browser MV3 helper; this is the
chosen transport, rather than embedding a copied sitekey on the panel hostname.
The historical evidence and rejected transport alternatives below are retained.
They do not override this later authorization or imply that the dialog is absent.

- `activeTab` + `scripting` only; no host permissions, cookie/storage grants or
  browser-core/runtime packaging. A normal original-site `/login` window keeps
  the second real toolbar approval accessible. The owned widget uses the original
  page's official API, its own container/callback and `response-field:false`, with
  no original callback, submit, automatic check-in or browser-side PoW invocation.
- Exact nine-field public metadata, secure/loopback panel policy, source/origin,
  browser-supplied top-level document, account/action/kind/sitekey and fresh
  page/request nonce binding. Expiration is absolute 120 seconds. Consume and
  remove listeners/DOM/timers before resuming; a cancelled or spent binding cannot
  write again. No answer is put in request metadata, storage, logs or navigation.
- `kind:checkin` is enabled only for `https://runanytime.hxi.me` plus original
  `checkin` / `checkin-once`; Xingchi check-in stays closed. The retained server
  session obtains each new PoW challenge and uses the real bounded proof worker.
  The auth callback is not replayed; status confirmation is separate.
- `e2e/runanytime-checkin.spec.js` continues its existing five cases, not a second
  fixture: card, real h3/detail continuation, unsaved completion, and saved/unsaved
  cancel B → explicit retry C. A request listener precedes the initial action and
  exact full path/body traces include the initial no-answer POST. Actual HTTP
  attention/kind and exact DOM action binding are asserted; attempted login trace
  is `[null,A]`, refresh is absent, and check-in stays on the same session.
  Fresh challenge IDs/nonces are validated by independent WebCrypto
  `TextEncoder(prefix + nonce)` SHA-256; real Store.save is wrapped/called and must
  stay at zero with identical live/disk data for one-offs. Synthetic upstream
  metadata uses captured `pow_mode:replace` but its protected-POST policy is
  deliberately synthetic, not a statement about live Cloudflare middleware.
- Production root cause confirmed by review_base: Chrome's argument JSON
  serialization can reorder dictionary keys. The old connectPanel stringify
  equality rejected equal request values before opening the upstream window.
  The handed-back bridge fix uses exact own-key primitive comparisons; its
  serialized-function regressions cover reordered values, every changed/missing
  key and extra/malformed fields. Coordinator committed the repair as `2281eeb`
  separately from diagnostic installed fixture `89dcf19`; no permission/CDP or
  timeout workaround. The fixture retains two actual trusted toolbar approvals,
  fixed popup status and SESSION_LOST stage diagnostics.

Evidence gates remain separate: exact-head hosted unit/browser/installed results,
then actual human-completed Cloudflare and cross-egress/server-session redemption.
No local test/build/analyzer/install/package/browser/live execution or artifact
retrieval was performed. Synthetic final helper results do not satisfy real-site
acceptance. The existing detail paste field remains a manual fallback.

## Historical pre-implementation checkpoint

The original integration gate required hostname or upstream return-protocol
evidence. The following research records that earlier state, not current source
absence. User-approved original-site extension transport above supersedes the
old two-choice restriction without claiming unauthorized panel embedding.

## Verified constraints

- User supplied the Cloudflare hostname-management rule: the actual embedding
  hostname must be authorized for that sitekey. A third-party public key copied
  to localhost/the administration host is not proof of authorization or usability.
- Anonymous material exposes `turnstile_site_key` on two upstreams. No authorized
  cross-origin callback protocol or host authorization evidence has been delivered
  to p3 yet. Coordinator checks host restrictions; p5 checks original-site return
  window support and Sub2API `body.turnstile_token`.
- p5 evidence received 2026-12-08: Xingchi anonymous `/login` at 08:17:57Z returned
  `X-Frame-Options: DENY` and `CSP frame-ancestors 'none'`; its archived LoginView
  uses local `onVerify → R.value → body.turnstile_token` and no cross-origin opener
  return. RunAnytime archived `postMessage` is Telegram binding only, targeted to
  the original-site origin, not Turnstile. The 08:18:20Z GET lacking XFO/CSP/COOP
  is not domain authorization. p5 confirmed Sub2API login needs
  `body.turnstile_token` and owns that adapter fix. Neither site has provided panel
  hostname authorization or a legitimate challenge-return window protocol.
- Current CSP in `server/index.js` permits only same-origin scripts/connects and
  no external frames. Do not weaken it globally before choosing a proven path.
- p5 owns adapter POST transport/consumption. p3 must keep body `turnstile` and
  `ctx.creds.turnstile` as the single canonical answer; two protected operations
  require two separately obtained answers, never one reused string.

## Historical entry-point gaps and complete operation paths

The gaps in this table motivated the now-implemented shared controller and UI;
they are not current findings against the completed source continuation.

| Entry | Existing path | Original gap |
| --- | --- | --- |
| Card manual check-in | AccountCard emit → App.doCheckin → `/accounts/:id/checkin` → engine.checkin/readStatus/ensure → adapter | Toast/attention only; no dialog/continuation |
| Re-login / refresh / status | card/detail emits → App.doLogin/doRenew/doStatus → saved action routes → engine | Only 2FA opens CodeDialog; Turnstile has no shared controller |
| Saved detail paste | AccountDetail.submitTurnstile → checkin or login route | Manual paste, not a real human widget; loses original refresh/status intent |
| Create / edit save | AccountDialog.save → POST/PUT account → verifyUnlocked | Need preserve account ID after first save and resume verification, not create twice |
| Unsaved query / check-in | AccountDialog.queryOnce/checkinOnce → preview/checkin-once → EphemeralSessions.run → local ctx | Need the dialog in this same unsaved flow; no saved ID exists |
| 2FA after login challenge | CodeDialog or unsaved code control → same login/one-off route | Preserve pending flow and original operation across a second challenge |
| Batch / scheduler | engine.checkinAll / scheduler → engine.checkin | Never launch a browser popup from server/background; expose attention and a user-triggered entry |

## Original p3 file plan (now implemented through the approved helper)

1. New `web/src/components/HumanVerificationDialog.vue`: reuse BaseModal, render
   only the proven widget or legitimate original-site handoff; accessible cancel,
   timeout, expired/error handling, release widget/listeners when closed. No fake
   success callback and no default token. Do not change shared BaseModal layout.
2. A small `web/src/verification.js` operation controller (or equivalent scoped
   composable): hold `{target, originalAction, nextChallenge, resume}` and at most
   one outstanding answer in memory. A retry uses the original action with a
   freshly returned result; clearing/close aborts UI continuation, not successful
   upstream work. No localStorage/sessionStorage persistence.
3. `web/src/App.vue`: route saved manual action attention into that controller;
   preserve check-in intent across login → 2FA → check-in challenge. Card/detail
   buttons and existing actions remain in their current locations.
4. `web/src/components/AccountDialog.vue`: open the same reusable surface for
   unsaved and save-time verification. Keep ephemeral caller cookie/credentials
   unchanged between retries; clear pending UI when inputs/site change; continue
   without creating/saving an unsaved account. Reuse successful first saved ID.
5. `web/src/components/AccountDetail.vue`: connect the existing attention entry to
   the shared dialog; the paste control is not the primary completion path.
6. `web/src/components/CodeDialog.vue`: return to the paused operation after 2FA,
   then allow a separate Turnstile challenge. A manual recovery code remains
   supported; do not persist it.
7. `server/index.js`: public challenge facts derived from verified site metadata,
   plus narrowly scoped CSP changes only if embedding is proven. No service-side
   Siteverify secret belongs here: the upstream validates and consumes its result.
8. `server/engine.js`: retain needTurnstile/turnstileKind and original operation
   metadata only if required by the selected handshake; no second token field,
   no checkpoint/secret-boundary replacement (p2-owned).
9. `docs/api.md`, task design/research and unit/browser tests for the exact proven
   handshake. p5 changes its own adapter metadata/protocol/mock files separately.

## Original transport alternatives (not selected)

### Authorized embedding

Requires written/runtime evidence for the actual panel hostname + sitekey pair,
public config shape, widget script URL and upstream acceptance for the intended
operation. Render the official widget only under that authorization. On callback,
resume once with `{turnstile: answer}`; errors/expiration clear input and reset.
CSP should add only the official required hosts to the required directives, not
wildcards or an arbitrary imported site origin.

### Original-site return window

Requires a documented or directly observed upstream-owned handshake route that
renders on its authorized origin and sends the verified answer to an approved
opener. A login page merely containing a widget is insufficient. Exact `origin`,
`event.source`, unpredictable request nonce, operation/site binding, expiration
and one-time response acceptance are mandatory; use an exact targetOrigin, not
`*`. Never read cross-origin DOM or forge Referer/Origin to defeat validation.
Without a return protocol, this upstream-owned-window route is unavailable. The
later approved helper is a distinct explicit activeTab/scripting transport; it
uses only its own widget on the approved original-site document.

## Pause/resume state machine

`idle → original action → attention(login|checkin|2FA) → legitimate dialog → fresh
answer/code → same saved account or bound ephemeral context → original action`.
A successful login's answer is spent even when check-in later asks for another.
Do not repeat an uncertain check-in POST; status confirmation is separate. Five
minute ephemeral expiration cancels continuation and asks for fresh login. A wrong
2FA code can retry the same unexpired pending challenge. Cancel/unmount clears UI
answer/code and all message listeners, without writing upstream credentials.

## Required evidence and acceptance before enabling

- Actual host authorization or exact legitimate upstream callback protocol for
  those alternatives; for the selected helper, verify its exact installed
  two-approval document/IPC flow. A public key is not hostname authorization.
- Human interaction in the real dialog triggers exactly one resumed operation;
  separate login/check-in challenges use distinct consumed responses.
- Cookie and token auth modes both work; unsaved operations leave Store/accounts/
  activity/state bytes untouched and expose no access/refresh/cookie/flow tokens.
- Cancel/error/expiry/mismatched origin/source/nonce all produce zero resumed POSTs.
- The real integration is checked with actual authorized-site evidence; synthetic
  single-use tests test continuation only, never prove cross-domain widget works.
- Hosted Actions tests/build/container/browser/package pass after dependencies
  #3/#4/#5 are integrated under coordinator authorization.
