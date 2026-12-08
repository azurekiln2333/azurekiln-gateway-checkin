# Execution and evidence

- [x] Read Claude history, Herdr runtime, Trellis records, worktrees, PRs and hosted checks.
- [x] Obtain user consent to create the parent and continue existing work.
- [x] Notify all four workers of coordinator wA6:p8, original ownership and hosted-only validation.
- [x] Complete base verification/fixes and preserve the finding-to-test matrix.
- [ ] Confirm parity and adapter owners cover their review findings.
- [x] Re-review and merge PR #3 only after successful applicable jobs.
- [x] Update and merge PR #4 with browser coverage.
- [ ] Integrate adapters, parity, then notifications; reconcile shared contracts at each step.
- [ ] Link existing task records after integration; retain incomplete status honestly.
- [ ] Update Node/Vue specs and journal using verified contracts.
- [ ] Audit legacy features and redacted live outcomes; handle required human challenges as blockers.
- [ ] Verify latest main workflows; close superseded PRs only after parity; clean branches/worktrees per policy.
- [ ] Deliver the authorized GHCR pull Compose, build override and scoped Watchtower configuration; verify both configurations on hosted CI and publish the tested image.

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

