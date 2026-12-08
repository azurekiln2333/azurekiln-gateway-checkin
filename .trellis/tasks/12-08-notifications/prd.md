# Unattended check-in notifications

## Goal
Tell the operator immediately when unattended check-in fails or an account needs human action, with optional daily results.

## Requirements and constraints
- Support independently enabled generic JSON Webhook (optional headers), Telegram Bot (token/chat ID), and Bark (server/device key).
- Encrypt notification credentials with the existing SecretBox/Store. Secret fields are write-only and public responses expose only has* flags.
- Notify on check-in failure and human-action outcomes (2FA, CAPTCHA, credentials that cannot renew). Deduplicate each account/reason for six hours.
- Optionally send a timezone-aware daily scheduled-check-in summary after the configured time and outstanding scheduled work, including success/already/failed counts and reasons.
- Add authenticated GET/PUT /api/notifications and POST /api/notifications/test, document them in docs/api.md, and use requestJson without redirects or TLS bypass.
- Extend only the settings dialog: collapsible channel forms, toggles, test actions/results, event selection and summary time. Preserve other UI and engine/scheduler behavior and return values.
- Work only in the assigned notifications worktree/branch. Synthetic fixtures only; all execution/validation on GitHub-hosted Actions. Do not merge PRs.
- Rebase on origin/feat/e2e-playwright first; rebase on main after base PRs #3/#4 land; preserve other workers' changes.

## Acceptance
- Hosted node:test covers all three outbound URLs/bodies/headers, failures, six-hour deduplication, daily counts/reasons, encryption and public API non-disclosure including /api/state.
- Hosted Playwright saves Webhook configuration through settings, sends a test, shows success and verifies the fake upstream's JSON receipt.
- Push tests first and observe failure in Actions, then implementation. Existing tests, build, browser tests, Docker and packaging remain green.
- Report commits, PR, CI IDs/outcomes and remaining integration work. No local builds/tests/dependency installation/artifact downloads.

## Scope exclusions
No third gateway, live account operations, unrelated UI/default/API changes, new dependencies, or PR merges.

## Approval
The user explicitly approved task creation and immediate implementation on 2026-12-08 after the initial scope/boundary review.
