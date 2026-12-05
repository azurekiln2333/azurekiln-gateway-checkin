# Gateway Check-in migration

The user authorizes task creation and execution without another confirmation.

Preserve the existing source and all durable Trellis 0.6.17 records, developer identity, and Claude/Codex/Pi integration files. Publish the complete project to the public azurekiln2333/azurekiln-gateway-checkin GitHub repository, then clone/pull into E:/MyNewProjects/WebProjects/azurekiln-gateway-checkin. Old directory, new directory and GitHub must agree at a recorded migration checkpoint.

All builds, tests, analyzers, dependency installation and packaging run only on GitHub-hosted Actions. Follow E:/MyNewProjects/QFLIProjects/AGENTS.md and qflistudio-next signing policy. Never commit credentials, runtime state or build outputs. Code/workflow changes require a branch, successful PR CI and merge. Commit each completed change with a Conventional Commit without AI attribution, then push.

After migration, hand off implementation through Herdr to one Codex (gpt-6-astra, ultra), four Pi workers (newapi/gpt-6.1-sol, max), and one Pi watchdog (newapi/deepseek-v4.1-flash). The old workspace receives the same watchdog coverage.

The implementation handoff must preserve every requested feature: product name 网关签到; multi-account one-click check-in; account import/export; account provider choice ChatflowsAI or New API; configurable API URL and username/password login for New API; multiple sites; investigate ChatflowsAI token refresh. Remove Chatflow branding outside the provider selector while preserving data compatibility. Inspect D:/My2KProjects/new-api as reference. Report the actual existing technology stack without assuming or authorizing an unrelated rewrite.

Acceptance: public remote; clean source checkouts; complete tracked Trellis and platform files including .developer; no AI commit attribution; successful cloud workflows; only main and no open PRs at migration checkpoint; recorded hashes, run IDs, worktree inventory and deletion readiness; acknowledged Herdr handoff.
