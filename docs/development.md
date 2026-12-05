# Development and delivery

The current application uses Python standard-library HTTP and plain HTML/CSS/JavaScript. Node is used only for frontend syntax checks and tests. There is no npm or pip dependency installation.

All builds, tests, analyzers and packaging run on GitHub-hosted Actions. Do not run the validation commands locally. `Gateway CI` runs for pull requests, main, feature/fix/CI branches, version tags and manual dispatch. It verifies backend tests and frontend checks on Ubuntu and Windows. A successful verification produces a source ZIP with revision, run ID and SHA-256 checksums. Version tags publish the verified source as a GitHub release. Artifacts remain on GitHub.

Inspect progress using `gh run list`, `gh run view <run-id>` and `gh run view <run-id> --log-failed`. Merge code or workflow changes only through a PR with successful verification and packaging jobs. Release publication is applicable only to version-tag events.

## Signing policy

This repository follows qflistudio-next: no production certificates, signing passwords or private keys enter the public repository or its CI. Official native signing is centralized in the private qflistudio-release repository. The current application distributes Python/web source, so no native code-signing certificate is applied. HTTPS upstream certificate validation stays enabled.

## Migration

The canonical checkout is `E:/MyNewProjects/WebProjects/azurekiln-gateway-checkin`. The migration task under `.trellis/tasks/archive/2026-12/12-05-gateway-migration/` records preservation, CI evidence and the authorized feature handoff. Trellis 0.6.17, developer identity and Claude/Codex/Pi integrations are versioned; runtime state, caches and secrets are ignored.
