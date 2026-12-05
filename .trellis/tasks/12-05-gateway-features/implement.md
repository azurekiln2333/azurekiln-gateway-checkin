# Execution plan

- [x] Receive GO, confirm worker configuration, preserve old checkout freeze.
- [x] Read handoff, rules, baseline source and shared guides; create task and branch.
- [x] Record precise upstream research and shared contracts.
- [x] Curate manifests and start task under explicit user authorization.
- [ ] p4 implement schema/migration/import/export module and hosted tests.
- [ ] p2 implement New API sessions/refresh/challenges and preserve legacy routes.
- [ ] p3 integrate requested UI, branding, account operations and batch.
- [ ] p5 extend baseline regression tests and review all preserved functionality.
- [x] Coordinator register hosted checks/package modules and draft user docs.
- [ ] Reconcile user docs against the completed implementation.
- [ ] Commit/push each completed coherent change after status/diff inspection.
- [ ] Open PR, inspect cloud jobs, fix failures and complete cross-layer review.
- [ ] Merge green PR; verify latest main workflows and remove merged branches.
- [ ] Record spec/CI evidence, archive task and journal; preserve bootstrap status.

## Hosted checks only

GitHub Actions runs python -B -m unittest discover -s tests -v, runtime JS syntax checks, and node --test for frontend/accounts on Ubuntu and Windows. Package server.py, providers.py, public, startup script and docs. Local work uses source edits, text/metadata/hash inspection, Git, gh and Herdr; no local validation execution or artifact download.

## Review gates

Cover v1 migration, damaged/unavailable storage, duplicate/invalid/oversize imports, site/account isolation, incomplete/completed challenges, access/cookie renewal, no credential leakage, timeout without POST replay, busy state, batch continuation and selected-account preservation. Compare every original function with final implementation.

