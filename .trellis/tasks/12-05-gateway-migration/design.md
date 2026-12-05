# Migration design

The existing application is Python standard-library HTTP plus plain HTML/CSS/JavaScript. Preserve application source during migration. The main coordinator owns Git, remote creation, commits, PRs, clone operations and task state. Four Pi workers perform isolated audits and draft CI/documentation only within assigned paths.

Initial preservation commits contain existing durable project setup and migration planning. A dedicated ci/gateway-migration branch then introduces cloud-only CI and repository policy. GitHub main becomes the canonical integration source after successful PR verification. Clone the empty destination only after source publication. Hash tracked file contents and Git trees across both checkouts and GitHub.

Signing follows qflistudio-next: public CI contains no production certificates or private keys. The current Python web app has no native installer to sign. Any future native distribution must use the private qflistudio-release signing service. HTTPS verification stays enabled.

Temporary reports and PR bodies live only under E:/MyNewProjects/Temp/azurekiln-gateway-checkin-migration-20261205. No source worktree is needed unless parallel writes require it. Preserve the old checkout until verification and handoff are recorded; never delete it automatically.

Herdr is the requested agent transport. Watchdogs inspect agent state and session turns, recover only stalled/error turns, reset Pi sessions at 100 turns, re-dispatch complete assignments, and fall back after three concurrency failures. Store portable assignments in Trellis; runtime monitoring state stays outside Git.
