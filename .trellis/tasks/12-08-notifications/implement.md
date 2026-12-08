# Implementation

1. Read all assigned source/spec/reference files; rebase on Playwright infrastructure (done).
2. Curate context, activate approved task, commit/push planning records.
3. Add backend notification tests only; commit/push and inspect hosted failure logs in full before implementing.
4. Add Playwright notification settings tests and mock receiver; commit/push before UI implementation. Backend red blocks browser job until backend passes; inspect browser red before implementing UI.
5. Implement encrypted notification service, routes, engine hooks and daily-summary tick; update docs/api.md. Commit/push; inspect/fix CI.
6. Implement settings-only forms; commit/push; ensure all node:test, browser, build, Docker and packaging jobs pass in .github/workflows/ci.yml.
7. Independent full-scope source review, security/contract checks, notification spec notes and hosted validation evidence.
8. Once #3/#4 merge, rebase on origin/main, push with lease, open notifications PR to main. Never merge. Record any unresolved base dependency explicitly.

Validation is GitHub-hosted only: npm test; npm run build; npx playwright test; Docker smoke and package jobs. Locally only Git and text/metadata inspection. On failure read the full failing job log using gh run view --log (not only snippets), then edit owned files. No local tests, syntax checks or installs.
