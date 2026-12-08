# Base execution

1. Finish the 24-finding verification matrix and confirm ownership against feature branches.
2. Correct static containment and gateway keys with red/green hosted regressions.
3. Correct save error propagation and immediate credential checkpoints; audit callers.
4. Correct serialized/validated account edits, credential identity boundaries and TOTP verification.
5. Correct known-secret error sanitization across API/history/activity/log boundaries.
6. Correct retry preservation, daily jitter/date advancement, DST gaps and expired challenges.
7. Re-review the complete diff and existing contracts; coordinate p3/p5 without duplicate edits.
8. Push each completed change and report SHA/run/file evidence. The coordinator owns merges.

Read each affected file and its callers completely before editing. Stage only assigned files; preserve coordinator task records and other workers' changes. Tests exercise observable regressions, not implementation mirrors.

Hosted evidence: gh run list --branch feat/node-vue-rewrite; gh run view <id> --log-failed; gh pr checks 3. Record red/green IDs in research/verification.md. Conditional tag publication may be skipped. Do not merge PR #3 yourself.

