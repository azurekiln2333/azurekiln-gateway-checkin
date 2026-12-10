# Sub2API Telegram authorization import

## Goal

Let a Sub2API account that signs in only through the site's Telegram login (ChatflowsAI fork,
no password, password cannot be set) be added and re-authorized in the panel without copying
browser storage. The panel builds the Telegram authorization link. The user approves it in a
browser and pastes the returned address. The panel exchanges the signed Telegram result
upstream for an access/refresh token pair that only the panel uses. Existing refresh-token
renewal then keeps the account alive.

## Confirmed decisions

- 2026-12-10: the user chose a panel-initiated flow with a pasted callback (no browser
  extension changes) over extension auto-capture and over improving browser-token import.
- 2026-12-10: the user's site is ChatflowsAI, which uses a modified Telegram login. Telegram is
  the provider for this task. Stock Sub2API LinuxDO/GitHub/Google/OIDC panel flows are out of
  scope (see research).

## Requirements

1. Sub2API site detection records whether the site offers the fork's Telegram login
   (`tg_login_enabled`, `tg_bot_username`) as non-secret `site.info.telegram`. Sites probed
   before this change keep working, and the Telegram start route re-reads the live public
   settings.
2. A start action for a Sub2API site returns a Telegram authorization link for that site's bot.
   The `return_to` target keeps the result visible in the address bar. No credentials are
   involved and nothing is persisted.
3. Creating or editing a Sub2API token-mode account accepts a pasted Telegram result as a
   one-shot transient input. Accepted forms: the full returned address containing
   `tgAuthResult=`, the bare base64url value, or the decoded JSON object. The panel submits it
   to the upstream Telegram login, adopts the returned token pair, checkpoints it before any
   dependent request, and then continues with the normal verification (identity and status).
4. The pasted Telegram result is never stored, logged, exported, echoed in responses or
   activity, or written to `state.json`. It is redacted from upstream diagnostics like other
   secrets.
5. Re-authorizing an existing account with a new Telegram result replaces its token pair. It
   follows the existing edit/lock/persistence contract, and a rejected edit leaves the account
   unchanged.
6. An account whose tokens came from Telegram is marked with a non-secret source. When its
   refresh chain dies, the attention message tells the user to re-authorize through Telegram
   rather than "fill the token again". The panel view shows the source.
7. Clear, safe errors for: site without Telegram login, Telegram rejecting the site domain,
   malformed or expired Telegram result, upstream login rejection (for example an unlinked
   Telegram identity that needs an invitation code), and a two-factor challenge. Two-factor
   reuses the existing pending-code flow.
8. The existing manual Access/Refresh token fields, password mode, New API, import/export
   format, browser extension and all other features behave as before. The Telegram input is
   rejected with HTTP 400 on New API sites, on password mode, on unsaved preview/check-in-once,
   when combined with manual token fields, and when verification is explicitly disabled.

## Constraints

- Builds, tests and packaging run only on GitHub-hosted Actions. Code changes go through a
  branch and PR and merge only after every CI job succeeds.
- Upstream HTTPS verification stays on, and redirects are still refused. The only new outbound
  host is `https://oauth.telegram.org` (public embed page, read to learn the numeric bot id).
- No automated Telegram login, no fabricated Telegram data, and no new environment variable for
  production. Tests inject fake upstream/Telegram responses.
- Backend stays dependency-free (Node built-ins only).

## Acceptance criteria

- [ ] A Sub2API probe of a site with `tg_login_enabled:true` stores `info.telegram`
      `{enabled:true, botUsername}`. A site without it stores `{enabled:false}` or omits it,
      and the existing probe output is otherwise unchanged.
- [ ] The start route returns an `oauth.telegram.org/auth` link with the correct numeric
      `bot_id`, the upstream origin and a script-free `return_to`. It fails with a clear
      error when Telegram login is disabled or the embed page carries no bot id.
- [ ] Creating a token-mode account with a valid Telegram result yields an account with
      access and refresh tokens from `/api/v1/auth/telegram/login`, `session.source:
      "telegram"`, identity and status read. The checkpoint happens before identity/status.
- [ ] Editing an account with a new Telegram result replaces both tokens. An invalid or expired
      result returns 400 and leaves memory and disk unchanged. An upstream rejection leaves a
      safe attention message and no Telegram material in state.
- [ ] Secret-boundary tests prove the raw input, `hash` and decoded payload never appear in
      responses, activity, history, `state.json`, notifications or thrown messages.
- [ ] Refresh failure on a Telegram-sourced account produces the Telegram re-authorization
      attention message.
- [ ] All rejection cases listed in requirement 8 return 400.
- [ ] The UI token tab for Sub2API shows the Telegram section (start button, paste field,
      steps) and saves through the existing dialog. Manual token entry still works. The UI
      shows a Telegram source label.
- [ ] README, `docs/api.md`, `docs/sites.md` and the backend spec describe the flow and its
      limits.
- [ ] Every CI job is green on the PR head and on the latest main after merge.
- [ ] Live acceptance (user-performed, after merge): add the real ChatflowsAI Telegram account
      through the panel, then confirm a later automatic refresh succeeds.

## Out of scope

- LinuxDO, GitHub, Google, WeChat and OIDC panel-side OAuth for stock Sub2API.
- Browser-extension capture of the Telegram result.
- New API Telegram/OAuth login.
- Automatic re-login without user interaction (Telegram approval always needs the user).
