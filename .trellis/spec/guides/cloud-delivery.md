# Cloud delivery contract

All project validation and packaging run on GitHub-hosted Actions. Local source edits, Git operations, text/metadata/hash inspection and Herdr coordination are permitted. Local tests, builds, analyzers, dependency installation, packaging and artifact downloads are prohibited.

Before changing delivery, read [Hosted Delivery](../backend/hosted-delivery.md) and the actual `.github/workflows/ci.yml`. The rewrite uses Node.js tests, a Vue/Vite build and server/container smoke checks on GitHub-hosted runners. The browser branch adds Playwright as a packaging dependency. Check the workflow at the commit being reviewed; do not apply the retired Python pipeline or claim that an unmerged browser job already exists on every branch.

Code/workflow changes require PR success before merge. Read job outcomes and failures through gh. Preserve Trellis version, developer identity and durable platform/task/journal files. Exclude runtime state and generated outputs. Before a checkout handoff, compare Git revision/tree, tracked content, clean status, origin fetch/push URLs, branch/PR state and registered worktrees.
