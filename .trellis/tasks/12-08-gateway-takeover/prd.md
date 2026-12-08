# Complete the authorized gateway takeover

## Goal and authorization

Resume Claude Code's already authorized Node.js/Vue rewrite and deliver the existing feature work with preserved behavior and successful hosted checks. On 2026-12-08 the user requested takeover of the same Herdr workspace, then explicitly approved creating this parent record and continuing. This records work already under implementation and introduces no new product scope.

## Evidence at takeover

- Canonical checkout: E:/MyNewProjects/WebProjects/azurekiln-gateway-checkin; branch feat/node-vue-rewrite; head dd7a5bde3aedfa744224cd866db981cadf83cad9.
- Previous Claude session: 49702863-f9f9-490f-bb36-0c07ec739c4b, stopped after a 429. Live Herdr workspace is wA6; coordinator is Codex wA6:p8 and workers are p2 through p5. Inherited w9P IDs are stale; use discovered explicit IDs.
- Base PR #3 and Playwright PR #4 passed CI, but base review identified 24 findings, including eight high-severity findings. The original report is preserved in the base child's research.
- Account parity, notifications and site adapters have existing in-progress Trellis records in isolated worktrees.
- Live evidence distinguishes two successful check-ins, one already-checked-in status, and two human-verification blockers. Login alone does not establish check-in success.

## Requirements

1. Preserve the authorized Node/Vue rewrite, the two gateways (Sub2API and New API), gateway/site/account hierarchy, encrypted storage, automatic renewal, scheduling, Docker delivery and every existing account operation.
2. Resolve every confirmed review finding with an owning task and hosted regression evidence. Rejected findings require concrete source evidence.
3. Complete existing parity, notification, adapter and Playwright deliverables without unrelated UI, layout, copy, defaults or API changes.
4. Preserve browser-saved account migration, import/export identities, one-time operations, account/status details, batch results, narrow-screen controls and supported verification inputs.
5. Keep real credentials outside source, arguments, logs, CI and task records. Only p5 uses the previously authorized live-account file. Record accurate redacted outcomes and required human steps.
6. Integrate reviewed PRs only after all applicable jobs succeed. Finish with clean main, no open PRs and successful latest-main workflows.
7. The user subsequently authorized a lightweight browser extension for the real
   human-verification popup. Use the user's installed browser; do not bundle a
   browser engine. A user-completed widget on the original upstream origin must
   return a fresh, operation-bound answer and resume the panel operation. A
   paste-token-only interface does not meet this requirement. p3 owns the bridge
   and panel flow; p5 owns upstream evidence and adapter consumption.

## Acceptance

### Deployment addition authorized on 2026-12-08

The user requested Watchtower and `docker-compose.yml` /
`docker-compose.build.yml`, using
`E:/MyNewProjects/ServerProjects/azurekiln-tripwise-server` as the reference.
The default Compose deployment pulls the project's GHCR image and updates only
the explicitly labelled gateway service within its own scope. The build override
builds from source and excludes that local image from automatic updates.
Preserve the existing localhost port and named data-volume defaults. Publish the
image only after the applicable hosted checks succeed, include both Compose files
in the runnable delivery, and report the actual hosted image size. This addition
does not authorize unrelated application changes or deployment to an unspecified
production machine.

- All 24 findings have verified dispositions and regression evidence where fixes are needed.
- Hosted backend/browser tests, builds, Docker checks and packaging pass for integrated changes. Conditional tag publication may be skipped on non-tag events.
- The legacy feature checklist has no omissions. Migration/export preserve credentials and identities; ordinary public state excludes secrets.
- Each live result distinguishes successful check-in, already recorded status and an identified manual challenge. Blocked sites are not reported as fully verified.
- The extension uses explicit user grants and bounded, one-use bindings to the
  initiating panel document, account, upstream origin and operation. Cancellation,
  navigation, expiry and replay are handled. Real upstream acceptance is recorded
  separately from synthetic hosted tests; no challenge bypass or fake completion.
- Preserve superseded branch tips before removal. Move merged worktrees with git worktree move into ARecyclerBin. Do not delete files automatically.

## Scope boundary

Coordinate existing work and fix its regressions. The queued schedule-overview idea has no active implementation task and is deferred; it is not silently added to this takeover. No new gateway, unrelated redesign, local validation, credential publication or challenge bypass.

## Task map

| Deliverable | Owner | Task / branch |
| --- | --- | --- |
| Base review fixes | p2 | 12-08-base-review-fixes; feat/node-vue-rewrite; PR #3 |
| Legacy feature parity | p3 | existing 12-08-account-parity; feat/account-parity |
| Hosted browser coverage | coordinator, implementation supplied by p4 | feat/e2e-playwright; PR #4 |
| Notifications | p4 | existing 12-08-notifications; feat/notifications |
| Site adapters | p5 | existing 12-08-site-adapters; feat/site-adapters |
| Integration and final evidence | coordinator | this parent |

Existing feature records stay in their owning worktrees until integration. Link them after their branches land instead of copying/replacing active records.

