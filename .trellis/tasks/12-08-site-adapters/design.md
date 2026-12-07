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
