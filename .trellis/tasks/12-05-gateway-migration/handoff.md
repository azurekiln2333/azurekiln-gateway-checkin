# Authorized feature implementation handoff

Owner: the new-directory Codex, Herdr `w98:p1` / `gateway-new-codex`, model `gpt-6-astra`, reasoning `ultra`. Canonical checkout: `E:/MyNewProjects/WebProjects/azurekiln-gateway-checkin`. Public repository: `azurekiln2333/azurekiln-gateway-checkin`.

The user explicitly authorizes implementation now after migration; do not ask for another confirmation. Read the global and repository AGENTS rules. Create the implementation Trellis task, record PRD/design/implementation plan, and begin work. The old coordinator owns migration closeout until the explicit Herdr GO message; until then read/research only and acknowledge receipt.

## Requirements

1. Product name: **网关签到**. Remove Chatflow/Chatflows branding from product-facing text except the provider selector. The selector offers **ChatflowsAI** and **New API**. Keep protocol domains and legacy storage migration identifiers where technically required; they must not appear as product branding.
2. Support several saved accounts and one-click check-in across them. Preserve existing account save/switch/delete, status query, individual check-in, balances, reward/period/time information, disabled/loading states and error behavior.
3. Add account import/export. Define and validate a versioned format, preserve account/provider/site identities, handle duplicates explicitly, and preserve the existing browser account data through migration. Account credentials must not enter Git, CI, logs or command-line arguments.
4. New API accounts accept site/API URL, username and password, log in, and check in. Accounts can belong to several different sites; isolate sessions by provider/site/account. Inspect `D:/My2KProjects/new-api` and its canonical sibling `E:/MyNewProjects/WebProjects/new-api` as source references, without modifying those repositories.
5. Investigate ChatflowsAI token renewal using actual documented/observed upstream support. Existing source only forwards a supplied Bearer token to status/check-in endpoints; it contains no refresh endpoint or refresh credential. Do not claim that an access token alone can be refreshed. Implement supported renewal when the protocol is established and report the actual requirement.
6. The existing stack is Python standard-library HTTP + plain HTML/CSS/JavaScript. Node is used only for frontend tests. The user asked to inspect Node/Vue usage; that question does not itself authorize an unrelated framework rewrite.

## Integration evidence

At migration audit, the local New API reference exposes `POST /api/user/login` (`router/api-router.go:88`), `GET /api/user/checkin` (`:154`), `POST /api/user/checkin` (`:155`), and `POST /api/user/auth/refresh` (`:84`). Login and check-in use Turnstile middleware.

`controller/user.go:31-35` accepts username/password or encrypted password fields. `:68` enforces encryption when enabled. `:162-165` can return success with an unfinished verification challenge. `:218` sets a refresh cookie; `:225-229` returns access_token, token_type, access_expires_at, session and user. Handle this customized token/refresh-cookie protocol and distinguish it from other New API deployments. Verify current source line locations before editing. Keep interactive challenges explicit and supported.

## Team and recovery

- `w98:p2` / gateway-new-backend: provider/session/API implementation.
- `w98:p3` / gateway-new-frontend: requested branding and provider/account interaction.
- `w98:p4` / gateway-new-accounts: import/export and batch-account data behavior.
- `w98:p5` / gateway-new-review: independent regression/spec review and cloud checks.
- `w98:p6` / gateway-new-watchdog: DeepSeek Flash watchdog.

Four workers use `newapi/gpt-6.1-sol`, thinking `max`. Dispatch exact file ownership to avoid shared-file collisions. Watchdog must monitor confirmed abnormal stops, rate limits, disconnects, and 100-turn session limits. Reset Pi with `/new`, restore model/thinking, then redispatch the full assignment. After three concurrency failures, use `newapi/deepseek-v4.1-flash` for that assignment; restore Sol for the next task. Send `continue` to a stopped incomplete Codex through Herdr only when an abnormal stop is observed. The old workspace is `w96`, with watchdog `w96:p6`.

## Delivery requirements

- No local tests, builds, analyzers, dependency installs, packaging or artifact downloads. Read/edit source and Git/text/hash metadata only. GitHub Actions performs verification.
- Commit each completed change, then push. Conventional Commit, English imperative, at most 72 characters, no AI attribution. Stage only owned files.
- Code/workflow work goes through PRs; all applicable CI jobs must succeed before merging. Keep final main green, remove merged branches, leave no open PRs, and record SHA/run evidence in Trellis.
- Keep source complete; do not remove existing functions or change unrelated layout/behavior.
- Temporary material/worktrees only in `E:/MyNewProjects/Temp/<repo>-<purpose>-<YYYYMMDD>`; completed material moves to ARecyclerBin, never delete automatically.
- Signing policy matches qflistudio-next: public source artifacts have no production certificate. Native signing belongs to private qflistudio-release. Preserve HTTPS certificate checks.
- Continue existing `00-bootstrap-guidelines` only as needed for actual implementation; it is preserved as unfinished, not falsely declared complete.
- GitHub main and the new checkout become authoritative after the recorded equality checkpoint. Old directory stays frozen and is safe for user removal after old Herdr agents are closed.
