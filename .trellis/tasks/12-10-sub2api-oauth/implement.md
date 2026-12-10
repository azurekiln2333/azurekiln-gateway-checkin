# Implementation plan: Sub2API Telegram authorization import

Branch: `feat/sub2api-telegram-auth` from current `main`. All validation runs on GitHub-hosted
Actions (`Gateway CI`: cloud-guard, verify on Ubuntu + Windows, docker, e2e, extension-e2e).
Locally: source edits, `git`, text inspection only.

## Ordered checklist

1. [ ] `server/telegram-auth.js`: parser, URL builders, `botIdFromEmbed` (design 3.1).
       Unit tests `test/telegram-auth.test.js`.
2. [ ] `server/gateways/sub2api.js`: probe `info.telegram`; `telegramStart`; `canLogin`/`login`
       Telegram branch with 2FA reuse; `session.source` for password/Telegram logins (design 3.2).
       Update the protocol comment block with the Telegram routes.
3. [ ] `server/engine.js`: `session.source` in context/persist/view; `verifyUnlocked` transient
       `telegramAuth` with secret registration and `finally` clearing; Telegram attention text in
       `ensure` (design 3.3).
4. [ ] `server/index.js`: start route; `applyAccountDraft` validation and reset semantics;
       create/update pass-through; `verify:false` rejection; preview/check-in-once/import rejection
       (design 3.4). Keep validation before `commitAccounts`.
5. [ ] Tests: `test/sub2api-telegram.test.js` (adapter + Engine) and route/secret-boundary
       integration (new file or extend `test/secret-boundaries.test.js` without weakening existing
       cases). Reuse helpers/fakes from existing tests (`test/adapter-mock.test.js`,
       `test/base-review.test.js`) rather than new ones.
6. [ ] Frontend: `web/src/api.js` `telegramStart`; `AccountDialog.vue` Telegram block and
       mutually exclusive submit; source label in `AccountCard.vue` / `AccountDetail.vue`
       (design 3.5). Follow `.trellis/spec/frontend/*`.
7. [ ] E2E: `e2e/mock-upstream.js` Telegram login route + `tg_*` settings (fixed mock hash);
       new `e2e/telegram-auth.spec.js` with `page.route` stub of the panel start call. Existing specs
       must stay green.
8. [ ] Docs: README 凭证方式 (Sub2API Telegram), `docs/api.md` (start route, `telegramAuth`,
       `session.source`, `site.info.telegram`), `docs/sites.md` (ChatflowsAI Telegram contract and
       limits), keep `docs/development.md` accurate.
9. [ ] Spec update (Phase 3.3): `.trellis/spec/backend/account-verification.md` transient inputs now
       include `telegramAuth`; `adapter-verification.md` note on the Telegram outbound host.
10. [ ] Commit (English Conventional Commits ≤ 72 chars, no AI trailers), push, open PR, watch CI
        with `gh run watch`/`gh pr checks`, fix failures, merge only when every job succeeds,
        delete the branch (archive tag only if a tip is obsolete), confirm main CI green.
11. [ ] Hand off live acceptance to the user (real ChatflowsAI Telegram account), then archive the
        task and record the journal.

## Review gates

- After steps 1–4: trellis-check against `account-operations.md` and `account-verification.md`
  (lock order, checkpoint-before-dependent-request, validation-before-mutation, transient clearing).
- After step 7: full-scope trellis-check including secret boundaries and UI.
- PR CI must be green on the exact head before merge.

## Validation commands (hosted only)

- `node --check` on server files (CI "Check server syntax").
- `npm test` (Ubuntu + Windows), `npm run build`, built-server smoke.
- `npx playwright test` (e2e job) and the extension-e2e job (unchanged scope, must stay green).
- Docker build and container probe job.

## Rollback points

- Each step is a separate commit on the branch; revert the offending commit.
- After merge: revert the merge commit. State stays compatible (optional fields only).
