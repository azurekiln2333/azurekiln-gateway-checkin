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
5. **New API verification.** The single optional `turnstile` request field is
   forwarded for the intended protected call, including token-authenticated
   check-in. Each answer is single-use. The Web interface must ultimately open a
   real interactive human-verification dialog and resume the pending operation;
   a manually pasted token does not meet this requirement. Use upstream-authorized
   panel embedding, an exact legitimate original-site return-window protocol, or
   the user-approved lightweight installed-browser extension. The chosen helper
   must use only its own widget/callback, two explicit approvals, exact bound
   one-use delivery and no bundled browser core. Do not spoof domains, activate
   original submit/callback side effects, fabricate challenges/tokens, or claim
   live Cloudflare/cross-egress acceptance from synthetic tests or a public key.
6. **Unsaved continuation and preserved data.** Preview/checkin-once may retain a
   five-minute bounded process-memory session tied to caller/site/original
   credentials for manual 2FA/recovery-code and distinct human-verification steps.
   They never write accounts/state/activity or return upstream credentials. Import
   preserves every supported auth mode/credential and legacy labels/passwords;
   structural mutations are serialized and candidate durability precedes live
   publication, retaining same-ID object references and unrelated retry schedules.
7. Only the two gateways exist (`sub2api`, `newapi`) with the fixed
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
- The five Runanytime continuation scenarios exercise the actual built panel,
  real HTTP/Engine/adapter and bounded proof worker; saved card/detail and unsaved
  check-in retain one upstream login session across distinct login A / check-in B,
  reject spent/cancelled bindings, and explicitly retry with fresh C. Unsaved
  calls leave Store.save count, global pending, live state and disk unchanged.
- Synthetic final helper results are continuation evidence only. Installed-MV3
  two-approval validation and real user-completed Cloudflare/cross-egress
  redemption remain independently required; Xingchi check-in stays fail-closed.
- CI stays green on ubuntu and windows, and the Docker/e2e/package jobs pass.

## Console and activity follow-up, 2026-12-13

The user requested a visual redesign of the existing account panel using the
admin-console-design references from CNB, CodeArts and VaultSSO. Keep the
site/account hierarchy, actions, status information, filters, import/export,
settings, workspace isolation, login and verification flows. Use a blue-white
inset console with a collapsible sidebar and a reachable mobile drawer. Use
solid icons and avatars, no gradients or shadows, and 4/8/12/16 px MD3 corners.
Display the current version at the bottom of the main content.

This replaces the separate expandable batch list in requirement 4. Show one
chronological feed titled 最新动态. Each check-in appears once with its account
outcome, including results outside the activity window. Keep batch progress,
totals and historical activity accessible. All event cards have equal height,
truncate long text with an ellipsis on a single line and open the full entry in
a dialog by pointer or keyboard. Closing a history entry preserves the account
view. Verify the populated and empty layouts at phone and desktop widths.
