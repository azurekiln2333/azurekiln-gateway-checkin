# Technical design

## Boundary and ownership

The two gateway identifiers remain `sub2api` and `newapi`. Site-specific behavior is data-driven in `site.info` and adapter helpers; the engine owns sequencing, session persistence and no-repeat check-in behavior; the HTTP layer owns input validation and public views; Vue consumes the documented public projections.

Expected code areas:

- `server/gateways/sub2api.js`: capability/protocol discovery and per-site check-in routes while preserving ChatflowsAI defaults.
- `server/gateways/newapi.js`: standard check-in plus site-level login-as-check-in flow, quota-before/after reward calculation, and public-site recognition.
- `server/engine.js`, `server/index.js`, `server/store.js`: context, persistence, probe result, account input and public view plumbing.
- `web/src/components/SiteDialog.vue`, `AccountDialog.vue`, related state/API consumers: site capability display and login-as-check-in toggle.
- `docs/api.md`, `docs/sites.md`: public contracts and anonymous evidence.
- `test/` and `e2e/`: fake upstream and UI regression coverage.

## Authorized continuation: adapter ownership (2026-12-08)

- Coordinator is now `wA6:p9`; `wA6:p8` is closed. p5 owns only the sites
  worktree's adapters, corresponding mocks/tests/docs/task records. Canonical
  Engine/HTTP/Store/index and R05 identity replacement belong to p2; account
  routes/UI and bounded ephemeral continuation belong to p3. Preserve all their
  work and do not rebase until p9 reports #3/#4 integrated.
- The input contract is only `ctx.creds.turnstile`. Four New API POST boundaries
  and Sub2API password-login capture, remember, clear, then build URL/body from a
  local value. GETs/refresh and pending sessions are retained. No second options
  field or consumption state, and no Engine pre-clear before auth/status.
- Sub2API accepts the inspected login JSON `turnstile_token`; no unproved
  check-in challenge fields are invented. Both probes expose a bounded public
  `turnstileSiteKey`, which is not hostname authorization. Turnstile login
  rejection exposes a fixed, non-echoing attention message and action metadata.
- Unknown Sub2API user-route reason diagnostics pass the complete reason to the
  operation sanitizer before cleanup and the 80-character limit.
- User now requires a real Web verification window and original-session
  continuation, not merely paste input. Anonymous feasibility findings in
  `research/popup-feasibility.md` establish missing hostname/return-handshake
  evidence; do not implement a fake bridge. The approved lightweight extension
  uses the installed browser and an independent original-site widget/callback;
  p3 owns its implementation and must not invoke upstream submit or package a
  browser engine. The p3 context reads pending non-destructively with five-minute
  expiry. Both adapters register a newly issued challenge before inline OTP and
  clear after successful adoption only: prefer `clearPending()`, with the old
  destructive `takePending()` as a compatibility fallback when no clear hook
  exists. p3 owns temp binding/checkpoint and permits stored-TOTP recomputation.
- A08 extends the same registration boundary to Sub2API's initial `temp_token`,
  not only preexisting pending. Explicit/TOTP rejection retains the original
  challenge/deadline without storing manual code or repeating password login.
  The success fallback is needed by the base Engine's existing destructive
  context before account-parity integration; it does not change that Engine.

## Data flow

1. Site probe calls only public endpoints and returns `{gateway, baseUrl, name, info}`. Site-specific protocol fields are bounded, non-secret metadata.
2. Account context combines decrypted credentials with site metadata. Adapters update only the in-memory session and return normalized `Status`/reward values.
3. The engine serializes each account, persists rotated sessions through `Store`, queries status before any check-in POST, and confirms successful operations with a status read.
4. Login-as-check-in clears the old session, performs one fresh password login, reads `/api/user/self` before and after login, computes quota delta, and marks the current local day as checked only after successful login. A status read must not trigger another login-as-check-in.
5. `Engine.view()` exposes only booleans, bounded identity and normalized status; credentials and challenge tokens never cross the API boundary.

## Compatibility and failure handling

- Existing ChatflowsAI paths remain the default when no site-specific capability is detected.
- A site with an external/custom check-in page is represented as unsupported/attention with a bounded human-action message rather than guessed POST behavior.
- Turnstile, OAuth-only, passkey and other interactive requirements become `GatewayError("attention", ...)`; the UI shows the message and does not retry or fabricate a challenge.
- Ambiguous check-in POST outcomes are confirmed by a read, never replayed.
- All network requests use existing bounded HTTPS transport, manual redirects and current origin/referer conventions.

## Rollout and rollback

Research and documentation land separately from implementation where useful. New tests are pushed first to establish the required CI failure, then implementation follows. If CI or live verification exposes a protocol mismatch, revert the smallest implementation commit; preserve temporary evidence and never delete credential files or old state.
