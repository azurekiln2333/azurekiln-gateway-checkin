# Integration design

## Ownership

Keep existing branches and checkouts. p2 owns base product edits in the canonical checkout. The coordinator owns parent/base planning and research records, specs, integration and merges. p3, p4 and p5 own parity, notification and adapter worktrees. Preserve other workers' changes.

The base child owns persistence, account mutation, credentials, error confidentiality, static paths and scheduling. Parity owns browser migration, user operations, compatible displays, recovery codes and transient Turnstile flow. Adapters owns encryption capability handling and upstream status/reward normalization. Notifications adopts fixed base contracts at integration.

## Order

1. Repair and independently re-review base PR #3; merge after successful applicable PR checks.
2. Update PR #4 onto fixed main, preserve both sides of conflicts, and merge after browser/other checks.
3. Integrate adapters then parity. Parity's Turnstile regressions depend on adapter consumption of the agreed context field, so adapters must land first. Reconcile their account/gateway interfaces and transient verification fields explicitly.
4. Integrate notifications against the final engine/store contracts, preserving check-in outcomes and secret sealing.
5. Audit integrated compatibility and main workflows. Close/archive the Python prototype only after replacement parity is established.

Merge main into shared branches when safer than rewriting their history. Never force-push a worker branch while its worker is writing.

## Contracts

- Encrypt credentials at rest; exclude actual secrets from public state, errors, history, activity and logs.
- Save credential rotation durably before dependent upstream requests.
- Account edits share operation serialization; failed input validation leaves the account unchanged.
- A successful daily run advances to the next logical date. Metadata-only edits preserve retries.
- Legacy migration/import and one-time operations preserve identity and persistence expectations.
- Challenge inputs are transient and sent only to their intended site request.

## Approved browser-helper addition

User selected an extension-assisted original-site popup and explicitly rejected
bundling a browser kernel. p3 implements an MV3 source extension and necessary
panel verification controls in the parity worktree. p5 supplies anonymous public
origin/sitekey/render-parameter evidence and preserves adapter single-use input.
The working design uses explicit toolbar grants, activeTab and scripting, its own
widget callback on the upstream origin, and a response bound to the exact panel
document. Do not copy upstream hidden fields, original callbacks, passwords or
cookies. Do not submit the upstream form with the panel's reserved answer.

Document/tab/origin/account/operation/nonce/deadline bindings must survive the
handoff correctly or fail closed. Browser-worker restart and navigation cancel
the operation without persisting answers. Login and check-in can need separate
answers; retain the bounded upstream session for continuation. Real upstream IP
and session acceptance is a distinct evidence gate. Hosted tests may simulate
the widget callback but cannot certify real user verification.

## Verification and rollback

### Compose and automatic image updates

The approved reference separates a GHCR pull deployment from a build override.
Use Watchtower's fixed label-enable filter plus a project scope; explicitly
exclude Watchtower itself. Keep `127.0.0.1:8765`, `/data`, the existing
`gateway-data` named volume and `TZ_DEFAULT=Asia/Shanghai`. Allow configuration
through environment variables without committing secrets. The build override
sets the gateway update label false and makes Watchtower opt-in through a
profile. Hosted CI validates both effective Compose configurations, prints the
built image size, packages both files, and publishes GHCR images only on approved
main/tag workflows after their verification dependencies pass. The runtime image
contains the Node application and built UI; the browser helper ships as source
for installation in the user's browser.

p4 owns the Compose files, deployment documentation and `.dockerignore` changes
in the parity checkout until handback. p3 owns its Git, workflow, Dockerfile and
extension changes. p2 owns verification UI until explicit handback; p5 owns the
New API PoW adapter window. Preserve each writer's uncommitted work.

All tests, builds, analyzers, installation and packaging run on GitHub-hosted Actions. Regression fixtures use synthetic accounts. p5 alone owns previously authorized live verification.

Before integration record source/target heads, scope and successful checks. Roll back with a reviewed revert commit; preserve branch tips and temporary worktrees. Production deployment is not implied.

