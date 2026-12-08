# Account parity continuation — 2026-12-08

## Current integration checkpoint — 2026-12-08

This checkpoint supersedes earlier ownership/breakpoints below; prior decisions
remain historical evidence. Resume the existing in-progress task, not a new plan.
Source checkout is
`E:/MyNewProjects/Temp/azurekiln-gateway-checkin-parity-20261208`, branch
`feat/account-parity`, PR #7. Canonical remains
`E:/MyNewProjects/WebProjects/azurekiln-gateway-checkin` and has no extension source
at this stage. Pi is confirmed `newapi/gpt-6.1-sol` / `max`.

Coordinator `wA6:p9` exclusively owns every stage/commit/push/merge. p3 handed back
all source and now follows hosted results read-only. Native review_base owns the
extension timer repair and regression source. No local test/build/analyzer/install/package/
browser/live execution or artifact download. Do not alter other WIP, product
permissions, CDP timeouts, original 14-case panel tests or p4 installed fixture.

### Returned source slices

1. Four-file narrow gate is committed as `840b4372c37ffcc1f0cca4eb154392d555e5b277`. Only
   exact Runanytime HTTPS + `kind:checkin` + `checkin`/`checkin-once` is enabled.
   Xingchi/unrelated actions stay closed. All nine metadata keys, source/origin,
   nonce/account/action, 120-second TTL, one-use cleanup and manual inputs remain.
   Full handback SHA256:
   - `browser-extension/protocol.js`:
     `10B24F55E70A70B2D9B2FE41A0DBBBF7EB8600FE46D6F55120B64979129D1DE1`
   - `web/src/verification.js`:
     `BA48DA3DB32FE27DA85DC6242BC721B54088E2D4330890B83C3CD0F072796B0A`
   - `test/browser-extension-protocol.test.js`:
     `1365FBC4635EE27C552A51780EB54A98C81C24324856A10BA39494847019C237`
   - `test/browser-verification-controller.test.js`:
     `250A77F4996A9BD57575BBA5F2A4470FE7E8817C53EEB78302788B26DD7165BE`
2. Existing `e2e/runanytime-checkin.spec.js` five scenarios continue the same source slice,
   with real UI start after installing the observer, actual HTTP attention/kind,
   exact DOM action binding, card/real Detail/one-off completion and saved/one-off
   cancel B → fresh C. Detail first cancels B after an authenticated real response,
   opens via h3 and resumes through its actual verification button, avoiding a
   stale auto-status operation. Full panel path/body traces include initial
   no-answer calls: card/one-off 3, Detail 4, cancel/retry 4. Login trace `[null,A]`,
   no auth-refresh/relogin, same Cookie/UID, real bounded proof worker with fresh
   challenges/at-most-one POST and independent WebCrypto oracle. Unsaved calls wrap
   the actual Store.save and require zero calls plus unchanged live/disk/global
   pending and caller cookie. Completed one-off context is discarded; the next
   explicit operation authenticates anew. Synthetic `pow_mode:replace` mirrors
   captured public metadata, not live middleware/Cloudflare acceptance.
   Historical handback SHA256 was `525FD2C7380871199368F3B9467B06ECADFE3D9F0F78678164CFEFDD6D5A2D23`.
   Commit `238efb4be8ef37d040f434c1eec14ff2c8744dfb` fixes only the SCRIPT
   text matcher by polling parsed textContent.kind; all other assertions remain.
   Current SHA256 is `A10329C072541EB8E1761CB049313C6638F501E19FDDDA5D4A6942CD45112618`.
   PR run `48088276550`, browser job `147555218548`, passed 58/58 including all
   five new cases and the original 14 panel cases. That overall run was later
   cancelled; its completed browser success remains valid, not an all-green claim.
   At `58ea246a47d841126ada623bc4f64b38be3729d7`, PR `48090309498` browser
   job `147562599427` also passed 58/58. Installed extension failed; package skipped.
3. Related docs/spec/PRD/design/implement/research are aligned with the selected
   helper and the actual transfer/durability/timezone behavior. v1 browser backup
   is retained; only v2 success cleanup remains. Saved operations have adoption
   checkpoints before reads plus durable candidate publication, not one outer
   save; temporary operations never save. Unknown reset/period facts remain null.

### Other owners and fixed anchors

review_base independently repaired production bridge key-order equality; the
coordinator committed/pushed `2281eeb3154e642dac6eef85741a8c5cd5df86c4` and then
p4 diagnostic fixture `89dcf1907908d931bc82a884c97e02bea4107592`. The bridge compares
nine own keys by strict primitive values; serialized-function regression covers
reordered same values and extra/missing/changed fields. No permission/CDP fix.

- `extension-e2e/bridge.spec.js` at historical `89dcf19` had SHA256
  `3ADFEC71C284AB340253097BD6D7BC9A41951FDC30E05A4954CEB1DF2E9A4DEF`.
  Diagnostic commit `58ea246` adds only a passive fixed-stage console listener;
  its SHA256 is `A71AF896E6180BD0B5D07A5DAA71A7BA776B3AF579E88E12EACFBF96E6DD47C4`.
- `e2e/verification-panel.spec.js` remains
  `EC12E80891B01C4010431C18F32F6599BE21CDA8EB929D67B5497F5D1086E9BB`
  (`bdd7fed`, original 14 cases); do not edit or duplicate it.
- p5 adapter integration `1f7c3c0` and no-replay `9d9f066` are preserved. No adapter
  edits in this source-only handoff. Previous `b22` hosted 411/411 per OS and
  browser 53/53 plus Docker are historical, not new-source validation.
- Coordinator reports notifications `912eaad` independently 197/197 + 24/24 green;
  #6 still synchronizes after #7. Main records `05862c1`, product `04e3b01` remain
  separate from this feature checkout until reviewed integration.

Next: coordinator commits the remaining reviewed docs independently, then
inspects exact-head full hosted CI and installed log stages
after popup DOM loaded → trusted panel click → upstream page/DOM → trusted upstream
click → owned widget. The `58ea246` installed job `147562582339` still reports
SESSION_LOST before any new fixed stage. Source review identified native timers
called with the controller receiver before the diagnostic try block. Commit
`2210103be203ea881dfd7f2ba4c39f684be52fa3` preserves the default global timer
receiver, retains injected timers and adds approval/completion/cancellation
regression coverage. Hosted results for that repair are pending. Real
user-completed Cloudflare and cross-IP/session redemption are not accepted yet.
GHCR is not published; a hosted image-size result alone is not deployability.

## Stable authorization and ownership (historical checkpoint)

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
