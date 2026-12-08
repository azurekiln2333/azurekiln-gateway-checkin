# Real-site adapters and continuation contracts

Preserves the two gateway identifiers and existing hierarchy: gateway → site →
account. This PR owns adapters, their synthetic tests/browser mocks and site
configuration/documentation; account continuation UI and the approved browser
helper remain in account-parity PR #7.

## Product changes

- **Sub2API:** discover legacy `/api/checkin/*`, v1 `/api/v1/check-in/*` and single
  `/api/v1/user/checkin` families, retain ChatflowsAI behavior, re-detect missing
  routes without guessing a POST, and preserve fixed-amount reward metadata.
  Unknown single-route reasons are sanitized in full before formatting/limits.
- **New API:** keep encryption-capability failures closed; plaintext fallback
  requires a missing endpoint (404/405) or explicit `enabled:false`. Read status
  without a panel-guessed month so the upstream supplies its current month.
- **Login-as-check-in:** expose the site-level switch and public detection, keep
  a confirmed granting login's current-day mark, require explicit grant or a
  measured positive quota delta, clear stale reward text and checkpoint adopted
  sessions before dependent reads. The mark is server-internal, not an
  `Engine.view()` response field.
- **One-shot verification:** only `ctx.creds.turnstile`; New API's four protected
  POSTs use the captured query answer and Sub2API password login uses optional
  JSON `turnstile_token`. Capture → remember → clear before fetch; GET/refresh do
  not consume, and failure never restores an answer. Both probes expose bounded
  public sitekey metadata without claiming panel-hostname authorization.
- **A07/A08 continuation:** retain newly issued flow/legacy/temp challenges before
  inline factor submission, preserve the same token/cookie/deadline after a
  rejected factor, recompute stored TOTP or accept a freshly entered manual code,
  never store that code, and resume without another password login. Successful
  adoption clears through the explicit hook, or the existing destructive read
  for legacy contexts lacking that hook. No failure-path cleanup was added.

## Latest handback head

- Docs/spec/research: `9898d01049d14c47363a9df579c0f481472a275c`, raw push
  [48037667140](https://github.com/azurekiln2333/azurekiln-gateway-checkin/actions/runs/48037667140),
  **121/120/1 per OS**, only the preserved R05 dependency.
- Stronger A08 synthetic retry: `d0b0f0a5492ff05489f26c74dcba690227be084a`, raw push
  [48038373005](https://github.com/azurekiln2333/azurekiln-gateway-checkin/actions/runs/48038373005),
  **121/120/1 per OS**, R05 only. Both initial-inline cases now cross a fixed
  30-second clock step, assert a different current OTP and retain the same
  cookie jar/temp token/deadline; no manual code is stored. Product adapters
  remain identical to `bb7b216`.
- The latest PR is **CONFLICTING / DIRTY** against updated main; there is no
  new-head PR run. The earlier green `bb7b216` merge-ref below is not a current
  merge gate. Coordinator p9 owns the integration window and must require
  latest-head PR/push CI after resolving conflicts. p5 has not merged/rebased.

## Hosted validation history

Latest **product** head: `bb7b21631b4ac6b7fda71a83649114b86b2d1332`.

- A08 test-first `324fc4d`: PR run
  [48033124251](https://github.com/azurekiln2333/azurekiln-gateway-checkin/actions/runs/48033124251),
  each OS **118/115/3** (two meaningful A08 failures plus base R05).
- Minimal A08 fix `3216f11`: PR run
  [48033486787](https://github.com/azurekiln2333/azurekiln-gateway-checkin/actions/runs/48033486787),
  each OS **118/116/2**. A08 passes; success under the legacy context exposes an
  already-spent pending challenge and breaks the original automatic re-login.
- Legacy cleanup test-first `7f913ad`: PR run
  [48035489472](https://github.com/azurekiln2333/azurekiln-gateway-checkin/actions/runs/48035489472),
  each OS **121/116/5** (three new cleanup failures, original re-login and R05).
- Cleanup fix `bb7b216`: raw push run
  [48035876995](https://github.com/azurekiln2333/azurekiln-gateway-checkin/actions/runs/48035876995),
  each OS **121/120/1**, only the preserved R05 base dependency.
- Its **PR run**
  [48035889756](https://github.com/azurekiln2333/azurekiln-gateway-checkin/actions/runs/48035889756)
  is **success** on actual checked-out merge-ref
  `37aed08f5659a3b8ea46d81fd34db87f0bbcecda`, combining this head with reviewed
  base `11dc1a3d3ffd3150898353b61493a8e0a5f3d064`: Ubuntu/Windows **156/156**,
  Chromium **20/20**, Docker, frontend build/server smoke and runnable packaging
  all pass. All six site-adapter browser cases execute, including the first
  rewarding saved login with no repeated login on status. Tag-only publication
  skips. This is not a claim that the raw push head is green.

A07 assertions, original Sub2API automatic re-login and Alice/Bob identity-mark
regressions remain intact. No local build/test/analyzer/install/package or
artifact download was used. Full SHA/run/count history is in
[verification.md](.trellis/tasks/12-08-site-adapters/research/verification.md).
Latest docs/integration heads must be checked separately before merging. p5 has
not merged/rebased this branch; the coordinator controls #3 → #4 → #5 → #7 → #6.

## Historical real-site evidence and remaining acceptance

The dated external Engine/adapter scripts are **not product HTTP/browser E2E**
and were not replayed after these fixes:

| Site | Retained result and boundary |
| --- | --- |
| Gogo | Already checked in; no check-in POST. |
| OmniAi | Earlier protocol claim `+298`; later Engine script already/no new POST. |
| Agent Router | Historical script labels success and a day mark, but no independently measured fresh delta; not re-validation of the corrected grant rule. |
| Xingchi | Login Turnstile rejection; no completed check-in. |
| Runanytime | Login Turnstile block; public check-in flow also uses PoW. |

The user approved a lightweight extension in the installed browser, **no bundled
browser engine**. p3 owns that implementation. Public sitekeys, paste input and
synthetic widgets do not establish a real user-completed challenge. The original
Runanytime check-in callback/button can start PoW and immediately submit; the
helper must use its independent original-site callback and never activate that
submit. Actual cross-egress IP/session acceptance and Runanytime PoW remain
separate gates. No credentials, browser cookies or storage are to be transferred.

See [docs/sites.md](docs/sites.md),
[browser-helper-contract.md](.trellis/tasks/12-08-site-adapters/research/browser-helper-contract.md)
and the executable adapter spec. TLS certificate verification remains enabled.
