# Gateway Check-in multi-provider accounts

## Goal and authorization

Deliver the complete authorized feature handoff from ../archive/2026-12/12-05-gateway-migration/handoff.md. The user sent GO after checkpoint f1b35d3113ccedcb42d5d806d42995b56b56fd61 and hosted run 47508005248, explicitly authorizing task creation, implementation, incremental commits/pushes, PR integration and cleanup without another confirmation. The old checkout stays frozen.

## Requirements and acceptance

1. Product branding is 网关签到. The provider selector offers ChatflowsAI and New API. Preserve required protocol domains and legacy data identifiers.
2. Preserve saved-account creation, verified identity before saving, remarks, switching, deletion, manual Token entry (raw/Bearer/Authorization), query and individual check-in. Keep balance, reward, period, checked time, reset time, timezone, loading/disabled states and clear errors. Credential edits invalidate displayed eligibility.
3. Add one-click check-in over all saved accounts, with a result per account and summary. Query eligibility first, skip checked/disabled accounts, continue after individual failure, and never automatically repeat an ambiguous check-in POST. Preserve selected account/form through a batch.
4. Add versioned JSON import/export preserving provider, normalized site, verified ID, remark and credentials. Validate the entire document before writing. Expose keep-existing or replace-duplicate handling and report counts. Same numeric ID on different providers/sites is not a duplicate. Migrate v1 browser records without losing data and retain their original legacy value as backup.
5. New API accepts site/API URL, username and password, logs in, queries and checks in across multiple sites with isolated sessions. Support the actual customized access-token/refresh-cookie protocol from read-only D:/My2KProjects/new-api and conventional cookie-session deployments. Treat unfinished verification as unfinished login, support observed challenge completion and clearly identify browser-only requirements.
6. Investigate actual Chatflows token renewal from public upstream evidence. Implement renewal only where a protocol and its required credentials are established; do not claim a supplied access token renews itself. Report the verified requirement.

## Preservation and constraints

Baseline public/app.js and tests/test_frontend.cjs define account, status, busy and 409-refresh behavior. Baseline server.py and tests/test_server.py define legacy routes, Host/Origin checks, stdin credentials, HTTPS verification and suppressed access logs. Retain the two-card layout and all existing actions; additions serve only requested functions.

Runtime stays Python standard library plus system curl and plain HTML/CSS/JavaScript. Node remains a hosted test tool. No unrelated framework/UI/default/route changes. Credentials never enter Git, CI, logs, command arguments or temporary files. All tests/builds/analyzers/install/package run only on GitHub Actions. Commit and push each completed coherent change; merge only a green PR. Finish with green main, no open PR and only main. The existing bootstrap task remains incomplete unless actual work completes it.

