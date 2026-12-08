# Execution

- [x] Inspect requested references/current login and confirm user scope.
- [x] Create feat/panel-sso isolated checkout based on port21831.
- [x] Agree shared auth/tenancy module, meta, env contracts in research/interface.md; activate implementation.
- [x] p2 implements OIDC/config/session module and tests.
- [x] p3 implements workspace supervisor/index integration and isolation tests.
- [x] Native sso_frontend implements login/admin workspace UI and browser regression; source handed back for independent check.
- [x] Native sso_deploy implements env/Compose/docs; source handed back for configuration cross-check.
- [x] Independent review, executable spec update, per-change commits/push.
- [ ] Exact PR hosted CI, merge, main image proof, branch/worktree cleanup.

Root wA6:p9 owns all Git. No local tests/build/analyzers/install/package/Docker/browser or downloads. Inspect text/hash/diff only. Preserve others' edits. Latest user steering authorizes work; no repeated process permission needed.

## Integration checkpoint

PR #10 integrates released main `5c31c32` with OIDC and tenant isolation.
Exact `805e5ae` passed both OS backend/build/smoke checks, Docker and installed
extension checks. Browser run `48154347705` passed 66 cases and found two
new login-fixture defects; those findings require a corrected exact-head run.
The Host rejection test now uses an explicit HTTP transport and asserts the
server-observed authority before checking the existing 403 protection.
