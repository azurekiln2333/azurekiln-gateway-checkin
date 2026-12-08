# Continuation and delegation contract

## Current coordinator checkpoint — 2026-12-09

This section supersedes all earlier ownership/status below. Coordinator wA6:p9
merged #7 as d6fa166ed98b6696a2dd7942dd860771b03d9aa0, then #6 as
d2b9d2500147829e3aca195a9ac7bb2acdcf60cb. PR #7 head8c37fb2 passed both
48118440489/48118424771 (448/448 each OS, browser58/58, installed2/2,
Docker/package). PR #6 head527a788 passed both48123149646/48123142695
(491/491 each OS plus browser, installed, Docker/package). Minimal merged
notification hooks preserve parity ephemeral lifetimes, no-replay, checkpoints,
confirmed timelines and the shared Store FIFO; independent source review passed.

Main d6fa166 run48120414497 succeeded including GHCR publication and a fresh,
anonymous exact-digest pull. Published digest432ebe4ff2bd6d284602952e294fc546a81a990908b04c15c97882bd9ade6446
has size172230692bytes (164.25MiB), linux/amd64. No public-visibility manual
bootstrap was needed. The final notification main still needs its own completed
publication run/digest; read current GitHub state rather than reuse this image.

All source windows have been handed back. Parity worktree is detached/recycled
and its local/remote branch removed. Legacy tip37761be87b2f415aaa545353296cf69847006d30
is preserved by remote archive/feat/gateway-accounts. Remaining mechanical
cleanup is legacy PR/branch closure and notify worktree recycle after final main
publication. Keep exact final main/run/image evidence in the final delivery.
No new features or extra tests are authorized by this closeout.

Real user-completed Cloudflare and cross-egress acceptance remain unobserved;
synthetic hosted success is not real upstream acceptance. No production host was
specified or deployed. The release consists of publicly pullable image plus
revision-matched extension source and documented Compose instructions.


## Current coordinator checkpoint — 2026-12-08 19:46 +08

This section supersedes older ownership and status below. Continue the user's
authorized implementation, hosted checks, all reviewed merges and cleanup. The
user additionally requested Watchtower and the two Compose files using the
Tripwise server repository as the reference; the parent PRD/design now records
that scope. Do not ask again for task creation or implementation permission.

Main remains `cb94d6f3052a00ab6f92fb06b35be5880e45feb5`, product `04e3b01`;
PRs #3/#4/#5 are merged and their feature branches removed. Remaining order is
#7 parity, then #6 notifications. Legacy draft #2 stays until replacement parity
passes; archive its tip before removal. All executable validation is hosted-only.

### Parity ownership and actual progress

p3 owns parity Git in
`E:/MyNewProjects/Temp/azurekiln-gateway-checkin-parity-20261208`.
Main was merged as `c20c865976dd737fcb41dac4fd9d911833eb173b`; its seven real
integration failures were fixed by `52ad426`. `c0fa65c` adds the real bounded
worker-thread PoW solver with the absolute-deadline correction. `332baf2` adds
MV3 worker/bridges/popup and fixes stale-operation cancellation plus expired
cleanup; independent review cleared both earlier lifecycle findings.

p2 delivered eight panel/controller files as `b390c835eb120e2ad334129cb479cffbacc85f4b`.
Its 21 new controller cases passed. `af75e2e` fixes the independent fallback-test
fixture's incorrect JSON 404 response, preserving product behavior and all
assertions. PR `48052048528` passed 354/354 per OS and 45/45 browser cases; Docker
failed because the build stage had not copied the protocol imported by the UI.

Deployment/CI commit `1e7868fee297701f415e09f74c2b090042f3da06` copies that protocol
only in the build stage, includes source extension and both Compose files in the
package, prints actual image size, validates both Compose modes, adds real loaded
Chrome extension E2E, and gates GHCR publication on hosted checks. Its PR/push
`48052827344` / `48052814647` are still running at this checkpoint. No public
image or genuine upstream CAPTCHA success has been claimed.

- p2 now owns only the explicitly re-granted frontend binding repair paths:
  CodeDialog, AccountDialog and their verification-panel E2E. The reviewer found
  stale account references after a second client edits/deletes the account. p3
  retains all other frontend/Git rights; wait for exact handback before staging.
- p3 owns extension/CI/Dockerfile plus the confirmed ephemeral secret-lifetime
  repair in Engine/index/session management and tests. Preserve the bounded
  context's accumulated old/one-time secrets across a continuation, then dispose
  on final removal/expiry/close without clearing an active request prematurely.
- p5 owns only `server/gateways/newapi.js` and new `test/newapi-pow.test.js` until
  handback. A real 524 stopped its earlier session. After abort and verified `/new`,
  session `01a25576-c511-7547-bf70-b87d43e750d4` was restored to Sol/max and given
  the complete task. Its existing adapter WIP is retained; the previous test
  draft existed only in transcript JSON and must be materialized, not claimed as
  a written file. It is recovering that source from the old session.
- p4's five deployment files were explicitly handed back to p3 and committed in
  `1e7868f`. p4 retains notifications ownership and follows hosted deployment
  feedback read-only until granted a repair window.

The earlier erroneous p5 `server/pow.js` eval-worker WIP was preserved at
`E:/MyNewProjects/Temp/azurekiln-gateway-checkin-recovery-20261208/pow-p5-wip-DF83D933D834.js`.
The coordinator then materialized the original three code fences verbatim;
p3 reviewed and committed the bounded module with the deadline fix. Do not
restore the erroneous WIP. No local source execution occurred.

### Notifications and remaining delivery gates

Notification product is independently approved through
`2cb74377022a6969d6ba0569b196a77ecd977580`; PR/push `48048431558` / `48048419399`
passed 197/197 per OS, 24/24 browser and all applicable jobs. The only closeout
commit `912eaad4930716655b77ce78b31c9404fea69166` also passed PR/push
`48049582331` / `48049574159`. It preserves the three-prompt 2FA deduplication
fix, ten real operation-secret/rename cases and seven mixed FIFO/recovery cases.
After #7 lands, p4 must sync it and re-review shared contracts before #6 merges.
Its two uncommitted read-only research notes remain in its own worktree for that
substantive integration, not repeated records-only pushes.

Native `review_base` cleared worker W1/W2 and owns final core/ephemeral review.
`review_adapters` cleared notifications and is reviewing fixed frontend `b390c83`;
both send confirmed findings to the owning Pi. `review_notify` had repeated
upstream stream failures and is not the active notification reviewer.

Runanytime check-in still needs the new adapter proof flow and subsequent narrow
helper eligibility update; do not silently leave its check-in permanently gated.
Xingchi check-in has no demonstrated widget source. Real user-completed upstream
redemption is separate from synthetic hosted extension success. The product uses
the installed browser and must never bundle a browser engine.

The repository is public, but the local gh token lacks `read:packages`. First
GHCR publication must verify actual anonymous pull; if the package is private,
the coordinator handles its visibility through the available authenticated UI.
Do not claim `latest` can be pulled before that check. No production host has
been specified or deployed.

## Current coordinator checkpoint — 2026-12-08 18:56 +08

This checkpoint supersedes older ownership and status below. Continue the
existing authorized takeover; do not create another task or repeat consent.
Coordinator `wA6:p9` owns canonical `main`, currently `04e3b01ce8e61d020c05ffb57f48a33708ebbbea`.
Its hosted run `48040207781` succeeded. PRs #3, #4 and #5 are merged.
The remaining integration order is #7 then #6; legacy draft #2 remains until
the replacement feature matrix and integrated hosted suite are accepted.

PR #5 fixed head `5661f499c0d37750fd7f4daddfeb9bb5ac06b8fd` passed independent
review and PR/push `48039483590` / `48039478792`: 156/156 tests per OS and
20/20 browser cases. PR checkout `e2f04b98a76ff0c1e38a80f63adbe4387f6e1c45`
included records main `3e894e1`. The adapter merge preserves base Store/HTTP/
scheduler and puts the copied `ctx.mark` publication inside persist before
scrub/save. Main merged it as `04e3b01`.

Merged local/remote branches `feat/node-vue-rewrite`, `feat/e2e-playwright`
and `feat/site-adapters` were removed. The detached E2E and sites worktrees were
moved with `git worktree move` into `E:/MyNewProjects/Temp/ARecyclerBin/` using
their original directory names. Sites `pr-body.md` was preserved unchanged,
Git hash `ba9f157e70de148a338604393946197e72f2425c`. No files were deleted.

### Active ownership and recovery

- p2: parity `server/index.js`, `test/parity-timezone-serialization.test.js`,
  `test/parity-account-edit.test.js` only. Implements the structural timezone
  lock, raw New API username PUT compatibility and replacement-import mark
  invalidation (skip retains mark). No Git writes; p3 stages only after explicit
  handback. Fresh session `01a25542-1b93-7604-9f2e-a497af274abf`, Sol/max.
- p3: sole parity Git owner, all other parity product/UI/extension files except
  p5's new PoW module below. Fresh session `01a25544-5169-7586-9e4b-6118e7c9c1c7`,
  Sol/max. A previous `/new` was pasted into a normal prompt and did not reset;
  this later reset was verified by actual session-ID change and tool execution.
  Once p2 releases its files, p3 is already authorized to merge `origin/main`,
  preserving every base/adapter contract. No unsafe missing-Store fallback.
- p4: sole notify product/Git owner. Fresh session
  `01a25540-6673-75a6-8d30-07c493abeb76`, Sol/max, recovered after the previous
  session stopped executing tools. Base integration `5133cda` passed push
  `48041525318`; then #5 integration `cc24c7e9a9f680e423a78a895a4d45bfd3a3ca65`
  failed PR/push `48043484609` / `48043474400` with 177/178 per OS. The sole
  failure is semantic 2FA notification deduplication after adapter messages
  changed. p4 retains the original assertion and is fixing only the three
  established code-required prompts, preserving other reasons and old receipts.
- p5: widget and its 49 tests were handed back to p3 and committed. Now owns
  new parity `server/pow.js`, `test/pow.test.js` and task research
  `pow-contract.md`, with no Git writes. Read the captured upstream worker to
  implement its actual bounded PoW protocol. Do not edit the older parity
  `server/gateways/newapi.js` until p3 merges main and releases that file.

All workers continue with the complete long-context requirements, prior reports,
source call chains and durable decisions. Confirm submitted prompts cause tool
execution; a queued steering message or `working` flag alone is insufficient.
Keep the explicit filename ownership across every reset. Local tests, builds,
analysis tools, installation and packaging remain prohibited; use hosted Actions.

### Extension and remaining acceptance

Protocol `cf5d610` has 12 passing cases per OS. Widget `b760d12eb552e9af61b0c4bd1abd1d002bcb7c65`
has all 49 new cases passing in run `48043984979` (whole old branch 145/109/36).
TTL repair `4b5a49cd3dda27b29b93c61b0765da5453e50f00` passes its direct-new-begin
regression in `48044120019` (whole branch 146/110/36). Independent module review
cleared both protocol findings and the widget. These are not complete extension
or integrated-product results. Popup/background/panel continuation remains work.

The lightweight MV3 helper uses the installed browser, activeTab+scripting,
explicit approval, exact tab/document/origin/account/action/nonce binding,
absolute 120-second expiry, its own render callback and executeScript result IPC.
It does not bundle a browser engine, scrape existing challenge answers, invoke
original callbacks/forms, copy cookies or persist tokens. Real user-completed
upstream acceptance remains outstanding.

Runanytime's same `/login` origin and independent widget have source evidence
for obtaining an answer with the shared public key and no action/cData. Its
actual check-in also requires PoW: the current adapter exposes `powEnabled`
but implements no challenge/solution fields. p5 is completing this original
five-site acceptance gap using the retained server session and a bounded real
calculation. Do not click the original automatic check-in callback, guess nonce
values, replay an answer or silently treat a permanent check-in disable as
completion. Xingchi has no demonstrated check-in widget; do not invent one.

Notify fixed-head review moved to `review_adapters` after `review_notify` had
three upstream stream failures. Preserve the earlier N04/N05 approvals while
reviewing mixed integration. p4 still must add real attention-secret lifecycle
and cross-API Store FIFO/failure regressions, then sync #7 before merging #6.
The legacy matrix lists remaining hosted acceptance: raw username edit, replace/
skip marks, saved/ephemeral distinct answers, export/backup, batch continuation
and populated narrow-screen controls. The final application is not yet complete.

## Current coordinator checkpoint — 2026-12-08 18:05 +08

This section supersedes every older status and ownership statement below.
Coordinator remains `wA6:p9`. p2 explicitly returned canonical product/Git
ownership to the coordinator; p2 only updates the base verification record until
handback, then reviews integration read-only. Existing task authorization and the
user's requirement to finish all commits, reviewed merges and cleanup continue.

Base product head `4bb58cd5fffb5a610a3b9938c931c5fe7c660817` has successful PR
`48034396361` and push `48034383163`. It includes R02 and response-header secret
redaction, sealed session identifiers, R05/R12/R13, the atomic account-candidate
API, and the PUT projection after its own lock releases. Candidate-test syntax
repairs `7a227e8` passed 46/46 on both OSes. PUT regressions `f68c4f7` failed only
the intended idle-response assertion (47/48 each OS); the fixed head passes
48/48. The genuine queued-operation busy assertion stays true. The coordinator
owns exact-head integration and the E2E worktree.

Notification product `333117f` and records head `10fef7f` passed independent
review and their applicable hosted jobs. The latter's PR/push runs are
`48031199510` / `48031187381`, with 35/35 node tests per OS and 18/18 browser
tests. p4 is now documenting the five-branch merge contracts in its existing
research directory. Capture safe attention outcomes before base finish clears
the secret scope; enqueue only after the original awaited finish succeeds.
Merge notification candidate options into the base Store FIFO, retaining atomic
publication, same-ID live references and unrelated notification state.

Adapters `3216f11` includes A08 Sub2API inline-factor challenge retention. Its
two A08 regressions pass; the old Engine destructive-pending compatibility case
and R05 baseline dependency remain. p5 owns that compatibility correction and
its branch records. On an observed connection timeout the coordinator restarted
p5, verified the new session `01a25515-39ad-7547-bf70-b87a36a38986`, restored
`newapi/gpt-6.1-sol` / `max`, redispatched full context and verified tool use.
Keep all its existing WIP and `pr-body.md`.

Parity p3 owns pending/TOTP continuation, the approved lightweight MV3 extension
and two newly confirmed integration regressions: serialize timezone mutation
with the existing structural lock so a queued account candidate cannot restore
an obsolete plan; detach ephemeral context site metadata so adapter capability
fallback cannot mutate a saved site. Preserve active scheduler rescheduling and
existing features. Complete independent commits and hosted evidence; do not
copy foreign branches before the baseline handoff. Extension implementation
must create its own widget/callback, preserve the documented document/origin/
nonce/account/action/expiry boundaries, and use the installed browser. Real
human verification acceptance is still outstanding.

Integration order remains #3 → #4 → #5 → #7 → #6. Legacy draft #2 stays until
replacement parity is established. PR #3 merged as `11dc1a3`; its main run
`48035571450` succeeded. E2E #4 integrated that main as `86d80d2`, passed PR/push
`48037053665` / `48037040164`, and merged as `6041752`. Its only textual conflict
was `.gitignore`; data, coverage and both browser-output ignores were retained.
Both p5/sites and p4/notifications are authorized to merge this main into their
own worktrees now, resolve their owned contracts and push for hosted validation.
p5 retains sites Git ownership after the explicit renewed baseline assignment.
p4 may integrate base persistence now and then synchronize #5/#7 before its final
merge; #6 still follows #7. p2 reviews parity integration boundaries read-only.
The main checkout is not yet deployable as the final integrated application.
After each baseline merge notify the next owner, review conflicts and run the
complete hosted suite on the resulting head before merging.

The long-context instruction has been explicitly redispatched to all four Pi
workers, with observed tool execution. Session usage showed about 215k–407k
input tokens including cached input; the configured Sol context window is
1,048,576. This is usage/configuration evidence, not a guarantee about a remote
provider. Keep complete task/spec/review/call-chain context and durable
checkpoints. Do not pad unrelated text or leave submitted prompts in editors.

## Current coordinator checkpoint — 2026-12-08 17:00 +08

This section supersedes older ownership/status statements below. Coordinator is
`wA6:p9`; old Codex pane `wA6:p8` has been handed off and closed. All product/Git
write ownership in canonical belongs to p2 until an explicit handback, including
inherited Engine/HTTP/Store R02 work. Native reviewers are read-only.

User authorized completion, per-change Conventional Commits/push, reviewed merges
and final branch/worktree cleanup. Do not ask for the same consent again. All
existing task records continue; no additional task creation is required.

User explicitly chose a **lightweight browser extension** for human verification:
open the actual upstream site, let the human complete its real widget, relay the
bound one-time result to the panel and resume the appropriate operation. User
explicitly prohibits bundling a browser engine. Use the user's installed browser;
do not ship Chromium/Electron or a browser automation runtime with the product.
Hosted CI browser tooling remains test infrastructure. p3 owns extension/panel
implementation in the parity worktree; p5 supplies upstream evidence and adapter
single-use contracts. Origin/source/nonce/expiry/account/operation binding,
replay rejection, distinct login/checkin answers and cancellation are required.
No fake widget, copied public-sitekey authorization claim or paste-token-only
completion claim. Real-site verification and token/session/IP behavior require
evidence; prior live check-in archives are not current product E2E.

Confirmed checkpoints: base `8a5f8c8` PR run `48015051455` has 36/39 tests passing
on each OS, with three R02 failures. p2 is finishing R02 and then the explicitly
approved `store.commitAccounts({ sites, accounts })` atomic candidate API for p3.
The minimum API preserves same-ID object identities and unrelated live state,
publishes after atomic rename, clones caller input, and snapshots ordinary saves
at queue execution time. A no-op options compatibility stub is not an API.

Parity `975a100` run `48020853935` is still red, including pending base/adapters
dependencies. Adapters `bc0df62` run `48022406916` has 107/108 passing per OS;
the remaining Alice/Bob mark regression depends on base identity cleanup.
New mock commit `4c7a294` is under hosted verification. Notifications `535f100`
PR/push `48018313648`/`48018302643` are green, but independent final review found
N04-C1 (running occurrence date after reschedule) and N05-C1 (failed-save daily
candidate leakage). p4 is authorized to fix each independently and rerun CI.
N05 does not expand into rollback of existing account results/rotated credentials.

Reports live under `E:/MyNewProjects/Temp/azurekiln-gateway-checkin-review-20261208/`:
`notifications-final-review.md` and `e2e-integration-readiness.md`. E2E-C1 needs
base PUT to materialize its public view after its own exclusive lock finishes,
preserving honest busy state for other operations. p2 owns that repair.

No feature PR has merged at this checkpoint. Order remains #3 → #4 → #5 → #7 → #6.
All four Pi workers retain their full-context ownership; verify actual terminal
execution after every prompt rather than trusting submission acknowledgement.

## User instruction

The user explicitly required **超长上下文** for every delegation. Include this in
Pi and native-agent dispatches: read the complete task records, relevant files,
upstream/downstream call chains and prior decisions. Preserve authorization,
ownership, contracts, completed SHAs, hosted CI evidence and unfinished work
through compaction or `/new`. Resume from the recorded breakpoint; do not restart
the task, discard earlier decisions or ask for the same authorization again.

This is a work/context requirement, not a claim that a provider context limit was
changed. Existing model/thinking settings remain those required by AGENTS.md.

## Stable authorization and rules

- The takeover, parent task, existing feature work and review repairs are
  authorized. Claude pane `wA6:p6` was closed after takeover.
- The user approved bounded five-minute process-memory continuation for unsaved
  accounts, preserving 2FA, existing code semantics and separate login/check-in
  Turnstile answers. No Store/state/activity writes or upstream credential replies.
- Follow both project and user AGENTS.md. Preserve all existing features and only
  the requested scope. All builds/tests/analyzers/install/package validation runs
  on GitHub-hosted Actions. Local source/Git/text/metadata work is allowed.
- Commit completed changes independently, stage only owned files, use English
  Conventional Commits without attribution, and push. PR-head success gates
  code/workflow integration. Shared-checkout Git operations require an explicit
  coordinator/p2 window; source editing may continue in owned files.
- Temporary worktrees/material stay in `E:/MyNewProjects/Temp/`. After integration,
  move them to `ARecyclerBin`, using `git worktree move` for worktrees. Do not
  delete files automatically. Final branches/PRs/main CI follow AGENTS.md.

## Live coordination identities

Use discovered explicit Herdr IDs, not stale inherited `w9P` variables:

| Role | ID | Checkout / branch |
| --- | --- | --- |
| Coordinator | `wA6:p8` | canonical / `feat/node-vue-rewrite` |
| Base | `wA6:p2` | canonical / PR #3 |
| Account parity | `wA6:p3` | `azurekiln-gateway-checkin-parity-20261208` / `feat/account-parity` |
| Notifications | `wA6:p4` | `azurekiln-gateway-checkin-notify-20261208` / `feat/notifications`, PR #6 |
| Adapters | `wA6:p5` | `azurekiln-gateway-checkin-sites-20261208` / `feat/site-adapters`, PR #5 |

The E2E worktree is `azurekiln-gateway-checkin-e2e-20261208`, branch
`feat/e2e-playwright`, PR #4. All abbreviated worktree names above are under
`E:/MyNewProjects/Temp/`; canonical is
`E:/MyNewProjects/WebProjects/azurekiln-gateway-checkin`.

## Ownership checkpoint, 2026-12-08

- p2 owns canonical `server/index.js`, base regression tests and base verification
  records, plus coordinated Git commits. R05/R12/R13 remain its implementation.
- Native `review_parity` now owns canonical `server/engine.js`, `server/http.js`,
  `server/store.js` and new secret-boundary tests for R24/R02, with a separate R06
  follow-up if checkpoint failure is swallowed during post-check-in status. It
  does not stage/commit; p2 commits each delivered repair independently.
- Native `review_base` delivered R14 `0fac32e` and R15 `afc7fc1`; scheduler write
  ownership returned. It now performs independent base review.
- p3 owns its parity route/UI/engine work. Native ephemeral module ownership has
  been handed back: `2cb15e7` contains the module and ten tests. Its run
  `47984976299` has 36 pass/3 fail per OS; the three failures predate this module.
- p4 owns notification implementation, including its own Store candidate-write
  extension, engine hooks and nominal schedule-date wiring. Native
  `review_notify` independently reviews committed repairs. Do not modify p2's
  canonical Store or scheduler on p4's behalf.
- p5 owns adapters and corresponding tests/mocks. Only p5 may use the already
  authorized live-account file; other agents must not read or print it.

## Integration and evidence

Order: base #3 → E2E #4 → adapters #5 → account parity → notifications #6.
Keep legacy draft #2 until replacement feature parity is verified; then preserve
its tip with an archive tag and perform the authorized cleanup.

Base `afc7fc1` run `47985193775` has 22 pass/7 fail per OS. R14/R15 are green;
remaining known red scenarios belong to R05/R02/R12/R13/R24. This is not a claim
that the base or integrated application is complete. Verify newer heads with gh.

Read the complete shared operation contract in
`../../12-08-base-review-fixes/research/context-contract.md`. Reports in
`E:/MyNewProjects/Temp/azurekiln-gateway-checkin-review-20261208/` retain full base,
parity, adapter and notification findings. Prefer those detailed records over
short status messages when resuming implementation.
