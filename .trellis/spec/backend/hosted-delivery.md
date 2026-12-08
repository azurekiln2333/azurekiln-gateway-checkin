# Hosted delivery

## 1. Scope and trigger

Use this contract when changing `.github/workflows/ci.yml`, runtime dependencies, Docker delivery, release packaging or the integration gate. It describes the Node.js/Vue rewrite. The legacy Python prototype is not the validation target.

Local operations are limited to source editing, Git, text/metadata/hash inspection and Herdr coordination. Run builds, tests, analyzers, dependency installation and packaging only on GitHub-hosted Actions. Do not download artifacts locally.

## 2. Signatures

The workflow runs on pushes to `main`, `ci/**`, `feat/**`, `fix/**`, version tags, pull requests to `main`, and `workflow_dispatch`.

Hosted commands include:

```text
npm ci --no-audit --no-fund
node --check <each server/*.js and server/gateways/*.js>
npm test                         # node --test test/*.test.js
npm run build                    # Vite compiles the Vue application
docker build --pull -t gateway-checkin:ci .
```

The browser implementation in PR #4 additionally runs `npx playwright install --with-deps chromium` and `npx playwright test`. Inspect the target revision before treating this job as present; final integrated delivery requires it.

Inspect hosted evidence locally using `gh run list --commit <sha>`, `gh run view <run-id> --json jobs,status,conclusion`, `gh run view <run-id> --log-failed`, and `gh pr view <number> --json headRefOid,statusCheckRollup`.

## 3. Contracts

- Compose publishes `127.0.0.1:21831` by default (`GATEWAY_PORT`), forwarding to container port `8765` (`PORT`). Pull and build modes share this mapping; explicit host/port overrides remain supported. `scripts/ci-compose-contract.sh` checks both defaults and overrides on hosted runners.
- `cloud-guard` requires `GITHUB_ACTIONS=true`, `CI=true`, `RUNNER_ENVIRONMENT=github-hosted`, and nonempty run/SHA identifiers.
- `verify` uses Node 24 on Ubuntu 24.04 and Windows 2025. It checks server syntax, runs node:test and builds the frontend. The Linux process smoke test probes health, the built UI and unauthenticated state using temporary hosted `DATA_DIR` and `PORT` values.
- `docker` depends on verification, probes health and the UI, and checks the container is non-root and `/data` is writable.
- After PR #4, `e2e` depends on verification and `package` depends on verification, Docker and E2E. Before that integration, packaging has only the verification and Docker dependencies.
- Packaging includes server source, the built `web/dist`, source/configuration, Docker files and documentation. `BUILD_INFO.txt` records revision/run provenance and the Node runtime requirement; `SHA256SUMS.txt` covers the package and build info.
- Publication runs only for `v*` tags after packaging. Downloading the package for release happens inside that hosted job. A non-tag run legitimately skips publication.
- Public CI has no production certificate, private key or signing password. This web application uses source/Docker delivery and has no native signing requirement. Any formal native signing belongs to private `qflistudio-release`.

## 4. Validation and error matrix

| Condition | Required disposition |
| --- | --- |
| Runner is not GitHub-hosted | Fail the guard; do not continue validation elsewhere |
| Syntax, tests or Vue build fail on either OS | Read hosted logs, repair and push; do not merge |
| Docker or browser job fails | Keep packaging/integration gated and repair the failure |
| A known regression is still intentionally red | Record the finding and exact failure count; do not call the PR complete |
| A prior commit passed but the PR head changed | Verify the new head and its applicable jobs |
| Non-tag publication is skipped | Expected; applicable validation/package jobs must still succeed |
| Artifact upload fails or produces no package | Treat delivery as failed |

## 5. Good, base and bad cases

- Good: PR-head tests, browser flows, Docker and package all succeed; merge that reviewed head and verify the resulting main run.
- Base: a documentation-only commit changes no product behavior but retains the hosted workflow and records its actual outcome.
- Bad: merge because an earlier SHA was green while the new head is still running, or run a local test to bypass a red hosted job.

## 6. Required checks

For each changed head, retain the SHA, run ID, per-job conclusion and relevant test results. If a fix intentionally begins with a failing regression, retain both the red evidence and the later green evidence. Browser regressions must assert observable behavior rather than merely the existence of UI controls.

Before finishing integration, confirm a clean main checkout, only main remaining locally/remotely, no open PRs and successful applicable workflows for the latest main commit. Archive obsolete branch tips before removal. Move completed worktrees with `git worktree move` into the designated recycler; do not delete their files automatically.

## 7. Wrong and correct

Wrong: quote the prototype's Python checks, report an old successful run as validation of a new head, or download the built package to test locally.

Correct: read the workflow at the exact head, inspect its hosted jobs with `gh`, repair failures on the owning branch, and record the reviewed SHA and corresponding successful run before integration.
