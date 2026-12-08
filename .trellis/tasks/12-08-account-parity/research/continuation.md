# Account parity continuation — 2026-12-08

## Stable authorization and ownership

This is the existing in-progress `.trellis/tasks/12-08-account-parity` task, not a
new plan. Implementation, independent commits/pushes and a PR to **main** are
approved. Do not ask again. User requires 超长上下文: preserve all authorization,
contracts, ownership, SHAs, CI and breakpoints across compaction or `/new`.

Only edit/commit in `E:/MyNewProjects/Temp/azurekiln-gateway-checkin-parity-20261208`,
branch `feat/account-parity`, resumed HEAD `2cb15e7fd8e0305cb540162edb57e3368c824743`.
Coordinator is `wA6:p9`; old p8 is closed. p3 is the parity implementation worker
(`newapi/gpt-6.1-sol`, max), not a coordinator needing another implement agent.
Never write canonical, notifications p4 or adapters p5; no cross-branch copying,
rebasing or merging without a fresh instruction. Merge order is
#3 → #4 → #5 → parity → #6; user/coordinator handles integration, not p3.

Inherited WIP in `server/engine.js`, `server/index.js`, `test/parity.test.js`,
`AccountDetail.vue` is authorized and retained. The partial R02/safeMessage and
sessionId changes remain incomplete: p2 exclusively owns the final secret
collector/HTTP/checkpoint/sessionId boundary and R05/R12/R13. p5 exclusively owns
protected adapter POST consumption. Only synthetic tests here, not p5 live-account
files. All tests/builds/analyzers/install/packaging run on GitHub-hosted Actions;
local work is source/Git/text/metadata inspection only. No artifact download.

## Confirmed changes / current breakpoint

- Fixed the duplicate `finally` that made engine.js unparsable.
- Removed the unauthorized second Turnstile request field; real single-use mock
  requires separate fresh login/check-in answers through the same body field and
  bounded browser continuation.
- Engine clears `ctx.creds.turnstile` on every saved operation exit; manual code
  reaches pending login; `verify` acquires the account lock and `verifyUnlocked`
  serves save routes already holding it. Regression file `test/parity-context.test.js`.
- Route WIP integrates `EphemeralSessions` (5 minutes, 64 entries), caller/browser +
  gateway + canonical site + original credential binding, request-local pending,
  no Store writes, same-browser retry and cleanup after check-in/server close.
- Transfer WIP now preserves explicit auth mode, username/password, tokens and TOTP
  for both gateways; allows legacy 60-character labels and exact password spaces.
- UI WIP normalizes v1 browser migration, combines upstream/local calendar marks,
  shares freshStatus for action availability and avoids panel-midnight fabrication.
- Still complete unsaved in-dialog code/recovery continuation, route regression
  coverage, e2e assertions, docs and durable P01–P14 matrix. Do not mark all done.

## P10 / structural-write contract (user confirmed)

Parse/validate the complete import before acquiring locks. A structure-write lock
must serialize account POST/PUT/DELETE/import and site deletion; under it acquire
account locks in stable order, then recalculate duplicate matching from actual
live accounts. Merely locking a pre-wait ID snapshot is insufficient: a concurrent
creation/deletion can invalidate it. A failed save must leave both live state and
disk unchanged; publish only a durably written candidate. Untouched/skip accounts
retain retry/nextRunAt; replacement clears old identity/session but keeps schedule.

Current `applyTransfer`/`commitTransfer` WIP is NOT yet compliant with durable
candidate publication; it swaps state before Store.save and the branch Store
swallows errors. This is an explicit remaining issue, not an atomicity claim.
p2 and p9 were sent the minimum PUT/DELETE/import lock contract and asked for the
final Store candidate API; consume that interface, do not modify p2-owned Store.

## Real human-verification popup

User explicitly requires a real Web dialog where the user completes verification
and the pending login/check-in resumes. The old paste field is not completion.
Cloudflare hostname management requires the actual hosting hostname to be
sitekey-authorized; copying a public key from a third-party site proves nothing.
Anonymous evidence shows `turnstile_site_key` on two sites. Coordinator checks
hostname authorization; p5 checks a legitimate original-site popup return protocol
and Sub2API `body.turnstile_token`. Wait for that evidence before real widget
implementation. No fake challenge/token, no domain spoofing or bypass.

Prepare reusable dialog + paused-operation design while continuing all confirmed
P repairs. Expected owned integration points: App.vue manual action continuations,
AccountDialog.vue unsaved/save flow, AccountDetail.vue existing paste surface,
CodeDialog.vue mixed 2FA continuation, new shared dialog/controller, server/index.js
challenge metadata/CSP, engine attention/action metadata, docs and tests. Preserve
single `turnstile` field and distinct login/check-in challenges; no invented second
credential field. Do not broaden CSP until a verified path is selected.

## Evidence before this session's commits

- Last resumed run `47984976299` at `2cb15e7`: 36 pass / 3 fail per OS, failure;
  failures are token mock auth, undefined one-off helper and recovery-code flow.
- Earlier successful run `47977599608` at `48d03de` is historical, not head evidence.
- P05/P07 may land as honest red integration tests until p5 dependency is authorized
  for integration. Do not weaken tests to make the old adapter look compliant.
- PR base stays main; PR dependencies and current red jobs must be explicit.

## Complete context already read

Portable and project AGENTS; task PRD/design/implement; all backend/frontend spec
files and shared thinking guides (layer specs are mostly placeholders);
canonical takeover `research/continuation.md`, base `research/context-contract.md`;
Temp review `parity-review.md` P01–P14; full server engine/routes/Store/HTTP/scheduler,
both adapters, ephemeral module, App/card/dialog/detail/code/transfer/state/format,
parity/detail/transfer/ephemeral tests, e2e fixtures/mock/specs, CI and API docs;
legacy `37761be:public/accounts.js` and relevant app call paths.
