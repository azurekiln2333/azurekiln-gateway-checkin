# Continuation and delegation contract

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
