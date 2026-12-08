# Base rewrite review fixes

## Goal and authorization

Repair confirmed regressions in the already implemented Node/Vue base before PR #3 integration. This child records the existing rewrite's review under the user-approved takeover; preserve product scope and existing functionality.

## Owned findings

Anchors refer to reviewed head dd7a5bd. Preserve the full report in research/pr3-review.md and recheck current lines before edits.

| ID | Severity | Evidence | Required outcome |
| --- | --- | --- | --- |
| R01 | High | server/index.js:441 | Static requests cannot reach a same-prefix sibling outside the web directory. |
| R02 | High | server/http.js:155 | Errors/state/history/activity/logs exclude actual passwords, tokens, TOTP secrets/codes and cookies, including short/non-ASCII values. |
| R03 | High | server/store.js:41 | Durable write failures reach callers; later writes recover. |
| R04 | High | server/index.js:377 | Updates cannot be overwritten by older in-flight credential snapshots. |
| R05 | High | server/index.js:238 | Replaced access credentials cannot retain a refresh chain for another identity. |
| R06 | High | server/engine.js:152 | Save rotated credentials before dependent upstream requests. |
| R07 | High | server/index.js:243 | Rejected input leaves live and persisted account state unchanged. |
| R12 | Medium | server/index.js:376 | TOTP credential edits participate in default verification. |
| R13 | Medium | server/index.js:378 | Metadata edits preserve pending retries and execution time. |
| R14 | Medium | server/scheduler.js:66 | Jitter cannot schedule a second successful daily run on the same logical date. |
| R15 | Medium | server/scheduler.js:44 | Missing DST wall times do not run before their scheduled time. |
| R23 | Medium | server/index.js:299 | Only two own gateway keys pass site/probe validation. |
| R24 | Low | server/engine.js:475 | Expired challenges do not expose needCode:true. |

## Acceptance

- Meaningful hosted regressions fail before each confirmed correction and pass afterward.
- Existing checks remain successful. No local tests/build/analyzer/install.
- Findings have dispositions, code anchors, commits and CI evidence; rejected findings have source evidence.
- APIs/UI change only as required to correct the specified regressions; no unrelated refactor or removed features.

## Other owners

Parity p3 owns R08 browser migration, R10 Turnstile, R11 recovery codes, R16 stale daily UI status, R19 upstream details, R20 narrow-screen controls, R21 import/export and R22 one-time operations. Adapters p5 owns R09 encryption capability failures, R17 monthly reward/date mapping and R18 fixed Sub2API reward amount. Coordinate interfaces; do not duplicate their work.

