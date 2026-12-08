# Execution and evidence

- [x] Read Claude history, Herdr runtime, Trellis records, worktrees, PRs and hosted checks.
- [x] Obtain user consent to create the parent and continue existing work.
- [x] Notify all four workers of coordinator wA6:p8, original ownership and hosted-only validation.
- [ ] Complete base verification/fixes and preserve the finding-to-test matrix.
- [ ] Confirm parity and adapter owners cover their review findings.
- [ ] Re-review and merge PR #3 only after successful applicable jobs.
- [ ] Update and merge PR #4 with browser coverage.
- [ ] Integrate parity, adapters, then notifications; reconcile shared contracts at each step.
- [ ] Link existing task records after integration; retain incomplete status honestly.
- [ ] Update Node/Vue specs and journal using verified contracts.
- [ ] Audit legacy features and redacted live outcomes; handle required human challenges as blockers.
- [ ] Verify latest main workflows; close superseded PRs only after parity; clean branches/worktrees per policy.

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

