# Execution and evidence

- [x] Read Claude history, Herdr runtime, Trellis records, worktrees, PRs and hosted checks.
- [x] Obtain user consent to create the parent and continue existing work.
- [x] Notify all four workers of coordinator wA6:p8, original ownership and hosted-only validation.
- [x] Complete base verification/fixes and preserve the finding-to-test matrix.
- [x] Confirm parity and adapter owners cover their review findings.
- [x] Re-review and merge PR #3 only after successful applicable jobs.
- [x] Update and merge PR #4 with browser coverage.
- [x] Integrate adapters, parity, then notifications; reconcile shared contracts at each step.
- [x] Link existing task records after integration; retain incomplete status honestly.
- [x] Update Node/Vue specs and journal using verified contracts.
- [x] Audit legacy features and redacted live outcomes; record human challenges as user-accepted exclusions.
- [x] Close superseded PRs and clean branches/worktrees after reviewed integration.
- [ ] Certify final documentation main workflow and anonymous image pull (release coordinator gate).
- [x] Deliver the authorized GHCR pull Compose, build override and scoped Watchtower configuration; verify both configurations on hosted CI and publish the tested image.

## Delivery checkpoint: 2026-12-09

PRs #7, #6 and #9 are integrated and their images were published with hosted
anonymous digest pulls. PR #9 main `5c31c32` passed run `48149129890` and
published `sha256:db98bc50aef643256a82ba212a59370f775bfb838b71da139568989b28875bf9`.
PR #10 SSO and isolated workspaces merged as `14b00dd` after exact-head
`dddb374` passed PR `48156322025` and push `48156307081`, including 536 Node
tests and 68 browser cases. Its final main image remains a distinct release
gate and must be read from the final main push.

The user explicitly directed the coordinator to skip hard live-site blockers.
Jianzhile accepted authenticated identity/status reads and returned
`captcha_enabled:true`, `checked_in_today:false`; no claim was submitted.
The image portal rejected one authorized account login with HTTP 401
`invalid_credentials`; no cookie or claim followed. Redacted protocol notes
are in research; credentials were never persisted and the diagnostic runtime
was cleared. Real human/cross-egress acceptance is excluded, not claimed.

All merged feature branches have been removed and completed worktrees moved
to ARecyclerBin without deleting their contents. The final main CI/image
check is owned by root after these archival records.

PR #7 merged as `d6fa166ed98b6696a2dd7942dd860771b03d9aa0` after exact-head
`8c37fb2` passed PR `48118440489` and push `48118424771`. Both OS suites passed
448/448, browser 58/58, installed Chrome 2/2, Docker and package jobs succeeded.
Main push `48120414497` then passed all applicable jobs, including publication
and an anonymous exact-digest pull under an empty Docker configuration.

The first published image digest is
`sha256:432ebe4ff2bd6d284602952e294fc546a81a990908b04c15c97882bd9ade6446`,
172230692 bytes (164.25 MiB), linux/amd64. It is the parity delivery, not evidence
for the subsequent notification integration. Real user-completed Cloudflare and
cross-egress acceptance remain unverified and are not inferred from hosted mocks.

## Validation

Use git status --short --branch, git worktree list --porcelain, gh pr list, gh pr view, gh run list --commit <sha>, and gh run view <id> --log-failed. No local test/build/analyzer/install execution.

For each completed change: inspect status, stage only owned files, commit an English Conventional Commit of at most 72 characters, then push. PR checks gate code/workflow merges. Keep blocking waits at or below 60 seconds.

## Initial checkpoints

- Base dd7a5bd: PR #3 run 47916313694, success.
- Playwright 465e7de: PR #4 checks successful at takeover.
- Parity 48d03de: run 47977599608, success; additional review work remains.
- Adapters 963d430: run 47977233612, success; additional review work remains.
- Notifications dc904dc: tests-first commits exist; implementation uncommitted at takeover.

These checkpoints do not certify later revisions or integrated main.

## Review checkpoint: 2026-12-08

- Claude pane wA6:p6 was closed after takeover; coordinator wA6:p8 retained all four assigned Pi workers.
- Base regression commit 1145456: PR run 47980290971 and push run 47980284442 failed as expected. All 16 new cases covering 13 findings failed while the original 13 cases passed on both operating systems.
- Base fixes committed separately: R01 42b30c7, R23 ddfcb2b, R03 0c7f1db. Remaining red cases are still being repaired; these commits are not a completion claim.
- Playwright review commit 8bc2b77: PR run 47980244511 and push run 47980237832 succeeded, including all 14 browser tests. Renewal now proves one refresh, unchanged password-login count and updated balance. PR #4 still requires the repaired base.
- Parity review at 63d6466 identified 14 concrete gaps within existing requirements. The report is retained in research/parity-review.md; p3 is repairing them. Run 47980168849 failed with 26 passed and 3 failed tests on each operating system.
- The 24-finding base matrix has been refreshed from p2's expanded source review. Shared contracts remain in the base child's research/context-contract.md.
- p4 was restarted after repeated UND_ERR_SOCKET failures, restored to Sol/max and given the full notification task and ownership boundaries. Existing uncommitted implementation was preserved.
- No feature PR has been merged at this checkpoint. Adapter review and notification implementation remain active.


