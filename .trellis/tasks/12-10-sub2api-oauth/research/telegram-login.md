# ChatflowsAI Telegram login and Sub2API OAuth research

Research date: 2026-12-10. Raw anonymous captures (public JSON, HTML and JavaScript only, no
account material) are outside the repository at
`E:/MyNewProjects/Temp/azurekiln-gateway-checkin-oauth-research-20261210/raw/`.

## User situation

The ChatflowsAI account was created through a third-party login. It has no password and the
site does not let the user set one, so the Sub2API password mode (and its automatic re-login
fallback) is unavailable. The user states the site runs a modified Telegram login.

## ChatflowsAI public facts (`GET /api/v1/settings/public`)

- `site_name:"ChatflowsAI"`, `version:"0.2.18"`, `backend_mode_enabled:false`.
- `tg_login_enabled:true`, `tg_bot_username:"chatuserfl_bot"` (fork-specific fields).
- `linuxdo_oauth_enabled:true`; GitHub, Google, WeChat, DingTalk and OIDC are disabled.
- `turnstile_enabled:false`, all captcha providers disabled, `totp_enabled:false`,
  `password_reset_enabled:false`, `invitation_code_enabled:true`.
- The public settings response is ~347 KB of JSON.

## ChatflowsAI Telegram login contract (public bundle)

`assets/LoginAgreementPrompt-*.js` defines component `TelegramLoginButton`:

- Injects `https://telegram.org/js/telegram-widget.js?22` with
  `data-telegram-login=<tg_bot_username>`, `data-request-access=write` and a `data-onauth`
  JS callback.
- The callback posts `POST /api/v1/auth/telegram/login` with exactly
  `{id, first_name, last_name, username, photo_url, auth_date:Number(auth_date), hash,
  invitation_code?, aff_code?}`.
- On success the SPA stores `refresh_token`, `token_expires_at` (from `expires_in`) and the
  `access_token`, the same pair shape as `POST /api/v1/auth/login`.

The Telegram payload is signed by Telegram (HMAC over the data-check-string with the bot
token). It carries no upstream cookie, state or PKCE binding. A server that holds the
payload can therefore submit it itself and receive its own token pair (own refresh family,
issued to the panel's IP/UA).

## Telegram redirect mode (`telegram-widget.js?22`, public)

- Popup URL: `https://oauth.telegram.org/auth?bot_id=<id>&origin=<embedding origin>
  [&request_access=write][&lang=..]&return_to=<embedding page URL>`.
- `haveTgAuthResult()` reads `location.hash` for `[#?&]tgAuthResult=<base64url>$`, strips it
  and JSON-parses the base64url payload. Widget init (line ~213) calls the `onauth` callback
  with that result. So Telegram returns to `return_to` with `#tgAuthResult=` when the auth
  page is used top-level instead of as a popup.
- Consequence: when `return_to` is the upstream login page, the site's own widget consumes the
  fragment and logs the browser in. A `return_to` that runs no script keeps the fragment
  visible in the address bar.
- `bot_id` is numeric and not in the site settings. The public embed page
  `https://oauth.telegram.org/embed/chatuserfl_bot?origin=https%3A%2F%2Fai.chatflowsai.com&...`
  contains `TWidgetLogin.init('widget_login', 9024075701, {...origin..., "return_to":...})`.
- ChatflowsAI `GET /robots.txt` answers `200 text/plain`. `/favicon.ico`, `/favicon.svg` and
  `/logo.png` answer `text/html` (SPA fallback), so they are not safe return targets.

Not verified here (needs a real Telegram account, user-performed): that `oauth.telegram.org`
accepts a non-login `return_to` path on the bot domain and redirects to it with
`#tgAuthResult=`; the upstream's `auth_date` freshness window; whether the fork enables the
upstream session-binding setting.

## Upstream Sub2API (Wei-Shaw/sub2api) background

- Stock providers: LinuxDO, GitHub, Google, WeChat, OIDC under `/api/v1/auth/oauth/<p>/*`.
- LinuxDO start sets HttpOnly state/PKCE/browser-session cookies; the callback validates
  state before exchanging the code. Newer versions do not put tokens in the redirect: they
  create a pending session and the SPA calls `POST /api/v1/auth/oauth/pending/exchange` with
  those cookies. Older versions redirect to `/auth/linuxdo/callback#access_token=..&
  refresh_token=..&expires_in=..&token_type=Bearer`.
- `RefreshTokenPair` atomically consumes the presented refresh token and keeps the family.
  Presenting a consumed token fails (`possible reuse attack`).
- Optional session binding: when enabled, an IP or UA change on refresh revokes the whole
  family. Tokens copied from a browser into the panel can die on the first panel refresh;
  a pair issued to a request made by the panel does not have that problem.
- Logout revokes only the presented refresh token.

LinuxDO via the panel would need the panel to hold the upstream state cookies and the user
to recover the `code` URL from browser DevTools (the browser's own callback request fails
state and redirects away). It is out of scope for this task.
