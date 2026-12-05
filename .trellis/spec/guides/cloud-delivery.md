# Cloud delivery contract

All project validation and packaging run on GitHub-hosted Actions. Local source edits, Git operations, text/metadata/hash inspection and Herdr coordination are permitted. Local tests, builds, analyzers, dependency installation, packaging and artifact downloads are prohibited.

`.github/workflows/ci.yml` validates Python backend tests and native JavaScript frontend checks on Ubuntu and Windows. Packaging depends on successful verification and creates source archives, SHA-256 checksums and revision/run provenance. Tagged source publication depends on successful packaging. Native signing is delegated to private qflistudio-release; no production keys belong in this public repository.

Code/workflow changes require PR success before merge. Read job outcomes and failures through gh. Preserve Trellis version, developer identity and durable platform/task/journal files. Exclude runtime state and generated outputs. Before a checkout handoff, compare Git revision/tree, tracked content, clean status, origin fetch/push URLs, branch/PR state and registered worktrees.
