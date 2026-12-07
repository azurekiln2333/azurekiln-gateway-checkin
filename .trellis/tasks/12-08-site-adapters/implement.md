# Implementation plan

1. Reconcile the branch with the base migration only after the coordinator reports that it is merged into `main`; otherwise keep this branch at the current clean baseline. Confirm `origin/feat/e2e-playwright` infrastructure commit before frontend work.
2. Write and run only an anonymous Node research script in the designated temporary research directory. Capture public HTML, bundles and JSON metadata; redact or omit credential-like values. Summarize evidence in `docs/sites.md`.
3. Create the live read-only probe script in the designated live temporary directory. Validate public detection and login/status paths without submitting check-in. Keep all output sanitized.
4. Add failing node:test cases for each new adapter protocol and the login-as-check-in lifecycle. Push the test-only commit and inspect the hosted CI failure.
5. Implement adapter, engine, store/API, documentation and UI changes. Add site-specific metadata, login-as-check-in toggle and detection rendering. Push coherent commits after each completed unit and inspect CI after every push.
6. Rebase/cherry-pick the Playwright infrastructure as allowed by the coordinator, add E2E coverage for the site dialog switch and detection result, and push the test/implementation commits.
7. Run the live script serially against the five configured sites, at most one check-in POST per account per day and only after a fresh status says it is eligible. Save sanitized output in the live temporary directory and summarize it in the final report.
8. Perform text/hash history checks for credential leakage, read CI failure logs fully when fixing failures, and update docs/spec records if the implementation reveals durable conventions.
9. Create the PR without merging; record PR URL, each commit SHA, CI run IDs and remaining work. Keep notification worktrees untouched.

Local validation is limited to direct Node research/live scripts, Git operations, and text/metadata/hash inspection. Tests, builds, Playwright, npm install and packaging run only in GitHub Actions.
