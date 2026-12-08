# Account parity and detail drawer

Legacy page features (commit `37761be`, `public/index.html` + `app.js` + `accounts.js`)
that the Node/Vue rewrite does not carry yet must be restored. The rewrite is not
done while any legacy feature is missing.

## Requirements

1. **Import / export.** `GET /api/export` downloads a JSON document with
   credentials and an explicit warning that the file contains passwords and
   tokens. `POST /api/import` takes `{ file, policy: "skip" | "replace" }`,
   validates the whole document before writing, and changes nothing on failure.
   Limits: 1000 accounts, 2 MiB. The legacy browser export format
   `{ format: "gateway-checkin-accounts", version: 2 }` is accepted:
   `provider: "chatflows"` maps to the Sub2API site `https://ai.chatflowsai.com`
   with `token`/`refresh_token` as token credentials; `provider: "newapi"` maps
   to one New API site per `site`, with `username`/`password` as password
   credentials. Sites are created on demand. Duplicates are decided by
   site + user identity (username / user ID / upstream account id).
2. **Cycle detail.** The account view exposes this cycle (`periodKey`), the
   check-in time (`checkedInAt`) and the next reset (`nextResetAt`) and the UI
   renders them in the configured time zone, showing `—` when absent.
3. **Account detail drawer.** Clicking a card opens a drawer with a 30-day
   check-in calendar, the `history` timeline, credential detail (expiry, last
   renewal, last login, renewal mode), balance and the manual actions. Any
   missing backend field is added in `engine`/`store` and documented in
   `docs/api.md`.
4. **Batch result list.** After "全部签到" the individual per-account results
   are listed and can be expanded and collapsed.
5. **New API Turnstile.** `POST /api/accounts/:id/login` and
   `/api/accounts/:id/checkin` accept an optional `turnstile` field that is
   forwarded as the upstream `?turnstile=` query parameter, and the UI offers an
   input when an account needs attention because of human verification.
6. Only the two gateways exist (`sub2api`, `newapi`) with the fixed
   gateway → site → account hierarchy. Unrelated components keep their current
   styles and copy.

## Acceptance criteria

- The PR description carries a legacy-feature checklist where every item names
  its new location; nothing is missing.
- CI `npm test` passes new cases: a legacy v2 export imports and creates the
  right sites/accounts; one invalid record rejects the whole file and leaves the
  data untouched; `GET /api/state` never contains a plaintext password or token.
- Playwright passes: the account drawer shows calendar and timeline; the export
  button downloads JSON; an import makes a new account appear; after a full
  check-in the per-account result list appears.
- CI stays green on ubuntu and windows, and the Docker/e2e/package jobs pass.
