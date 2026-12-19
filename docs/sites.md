# Real-site protocol research

Research date: 2026-12-08. The raw anonymous captures are outside the repository at
`E:/MyNewProjects/Temp/azurekiln-gateway-checkin-sites-20261208-research/`. They contain
public HTML, public JavaScript and public JSON only. No account, password, access token,
refresh token or cookie is stored here; the authenticated conclusions were verified with
throw-away scripts whose output was reduced to the fields listed below.

## Summary

| Site | Gateway | Public detection | Check-in protocol | Result |
| --- | --- | --- | --- | --- |
| `gogo.aiqingxiang.xyz` | Sub2API | `GET /api/v1/settings/public` → site name, `turnstile_enabled:false`; the lazy `/check-in` bundle calls `GET /api/v1/check-in/status` + `POST /api/v1/check-in` | `v1` family: status returns `enabled`, `checked_in_today`, `today_reward`, `base_reward`, `current_streak`, `balance`, `check_in_date`; the POST returns `today_reward` | Live verification: status reported today's check-in already recorded (`checked_in_today:true`), so no POST was sent |
| `sub.omniai.cc` | Sub2API | `GET /api/v1/settings/public` → OmniAi; custom menu item points at an external `/checkin/` page, yet the site also serves the standard routes | `legacy` family: `GET /api/checkin/status?month=YYYY-MM` returns `checked_in`, `can_checkin`, `balance`, `amount`, `period_key`, `next_reset_at`; `POST /api/checkin` returns `amount` | Live verification: `签到成功 +298` (balance 782.15 → 1,080.15) |
| `xingchiapi.com` | Sub2API | `GET /api/v1/settings/public` → site name, `turnstile_enabled:true`, `linuxdo_oauth_enabled:true` | `user` family: one route `GET/POST /api/v1/user/checkin` (`{"code":"UNAUTHORIZED"}` without a token). The UI consumes `claimed_today`, `amount`, `total_count`, `total_amount` and the error reason `CHECKIN_ALREADY_CLAIMED` | Blocked for automation: password login answers `400 turnstile verification failed`; the SPA sends `turnstile_token`, read from the login page's Turnstile component |
| `agentrouter.org` | New API | `GET /api/status` → Agent Router; `turnstile_check:false`; the anonymous `GET /api/user/checkin` answers `success:false "无权进行此操作，权限不足"` | Login-as-check-in: `POST /api/user/login {username,password}` answers the user object including `quota`, `checked_in` and `last_login_time`, and only a fresh password login grants the daily credit. `GET /api/user/checkin` is denied, `POST /api/user/checkin` is not routed (`404 Invalid URL`) | Historical Engine script reports `签到成功` and a day mark; it records no fresh reward delta, so this is not a live re-verification of the corrected grant rules (see limitations below) |
| `runanytime.hxi.me` | New API | `GET /api/status` → `checkin_enabled:true`, `password_login_enabled:true`, `turnstile_check:true`, `pow_enabled:true`, `pow_mode:"replace"`, custom quota display, `quota_per_unit:500000` | Standard `GET/POST /api/user/checkin`, but login is `POST /api/user/login?turnstile=<token>` and the site rejects any token it did not mint | Blocked for automation: `登录失败：Turnstile token 为空 / Turnstile 校验失败`. The same site pairs the standard check-in POST with a Turnstile token and a PoW challenge |

## Request contract per family

### Sub2API

All three Sub2API deployments share one authentication family and differ only in the
check-in routes, so the adapter stores a capability record in `site.info`:

- login: `POST /api/v1/auth/login`, JSON `{email, password}` (optionally `turnstile_token`);
- two-factor completion: `POST /api/v1/auth/login/2fa`, JSON `{temp_token, totp_code}`;
- renewal: `POST /api/v1/auth/refresh`, JSON `{refresh_token}`; the answer rotates the access
  and refresh tokens, so the new pair is stored immediately;
- authenticated calls: `Authorization: Bearer <access_token>` with `Origin`, `Referer` and
  `X-User-UI-Request: 1`;
- check-in route families, in detection order:

| Variant | Status | Submit | Reward field |
| --- | --- | --- | --- |
| `legacy` | `GET /api/checkin/status` | `POST /api/checkin` | `amount` |
| `v1` | `GET /api/v1/check-in/status` | `POST /api/v1/check-in` | `today_reward` |
| `user` | `GET /api/v1/user/checkin` | `POST /api/v1/user/checkin` | `amount` |

Detection is anonymous: a route family is recognised when its status endpoint answers with
`code:0` or `code:401` (`404`/`405` means the family is absent). A site that keeps check-in
on an external page therefore yields `info.checkin = null`, which the UI shows as
"未发现签到接口" and the account reports as a human step instead of guessing a POST.

#### Public login providers

The existing public settings read records `info.telegram` (`enabled`, `botUsername`) and
`info.linuxdo` (`enabled`). Only a boolean `true` in `tg_login_enabled` or
`linuxdo_oauth_enabled` enables the corresponding link. For existing sites, edit and save
the site to refresh its settings.

The account dialog keeps the site-hosted login shortcuts (opening `<site>/login` or
`<site>/api/v1/auth/oauth/linuxdo/start` in a new tab). For Sub2API forks that implement
the Telegram Login Widget endpoint (`POST /api/v1/auth/telegram/login`, e.g. ChatflowsAI),
the token tab additionally provides a panel-driven Telegram authorization flow:

1. `POST /api/sites/:id/telegram-auth/start` reads `GET /api/v1/settings/public`, fetches
   `https://oauth.telegram.org/embed/<botUsername>?origin=<siteOrigin>&request_access=write`
   to extract the numeric `bot_id`, probes `<site>/robots.txt` (falling back to
   `/api/v1/settings/public`) for a script-free `return_to`, and returns the `oauth.telegram.org/auth` link.
2. After user approval, the browser stays on `return_to#tgAuthResult=<base64url JSON>`.
   Pasting that URL (or bare base64url / JSON) into `POST /api/accounts` or `PUT /api/accounts/:id`
   with `authMode: "token"` exchanges it upstream for a panel-owned access/refresh token pair,
   records `session.source: "telegram"`, and discards the transient callback input without storing it.
3. Subsequent renewals use the existing refresh-token rotation; if the refresh chain expires,
   re-authorization requires a new user approval in Telegram. Stock Sub2API LinuxDO/GitHub/Google/OIDC
   panel-side OAuth flows remain out of scope.

### New API

- standard site: `GET /api/user/checkin?month=YYYY-MM` → `{enabled, min_quota, max_quota,
  stats:{checked_in_today, records}}`; `POST /api/user/checkin` → `{quota_awarded,
  checkin_date}`; duplicates answer `success:false`;
- login-as-check-in site: `GET /api/user/checkin` answers `success:false` with a
  permission message even anonymously, which is the public detection signal. The adapter then
  clears the cached cookies/token, performs one fresh `POST /api/user/login`, and reads the
  balance before and after to compute the reward. `GET /api/user/self` may be fronted by a
  WAF that answers HTML, so the login snapshot is used when it cannot be read;
- authenticated calls: `session` cookie (or `Authorization: Bearer <access_token>`) plus
  `New-Api-User: <id>`;
- session-token forks additionally expose `/api/user/login/encryption-key`, the RSA-OAEP +
  AES-GCM password envelope and `POST /api/user/auth/refresh` with `X-Auth-Session`.

## Human-verification limits

Two of the five sites cannot be driven headlessly by design:

1. `xingchiapi.com` requires a Cloudflare Turnstile token on `POST /api/v1/auth/login`. The
   site's own login view sends it as the `turnstile_token` field; a token can only be minted
   by a browser session.
2. `runanytime.hxi.me` requires a Turnstile token on `POST /api/user/login` and, for the
   standard check-in, a second token plus a proof-of-work challenge pair
   (`pow_challenge`, `pow_nonce`) obtained from `/api/user/pow/challenge`.

Both deployments require a fresh real answer for their protected login POST.
The current adapters return fixed, non-echoing `attention` metadata for Turnstile,
with `needTurnstile:true` and `turnstileKind:'login'` (New API check-in uses
`'checkin'`). The earlier probes' wording above is historical evidence, not the
current UI contract. No challenge is fabricated and no consumed answer is
retried. Token mode does not remove a New API check-in challenge requirement.

## Evidence and limitations

- Public response status evidence is retained in each site's `manifest.json` in the temporary
  research directory; authenticated conclusions were reproduced with the repository adapters
  through throw-away scripts in the live temporary directory.
- A `401` from an authenticated status route establishes the route without exposing account
  data; it is not evidence that a credential can pass.
- Public Turnstile site keys are configuration identifiers, not credentials; their literal
  values are intentionally omitted from repository documentation.

### Evidence date and verification level

The summary above was committed on 2026-12-08 at **10:51:26 +08:00**
(`cd740a2`). The retained redacted `verify-results.json` has filesystem write time
**11:18:31 +08:00**, but contains no per-request timestamps. These dates identify
existing evidence; the latest adapter changes have not been live-replayed.

The retained `verify.mjs` imports this repository's `createApp`, Store, Engine and
adapters, then invokes them directly. It does **not** drive the product's HTTP
routes or browser UI, so its results are not full browser/product acceptance:

| Site | Retained evidence | Verification level / limit |
| --- | --- | --- |
| Gogo | `checkedIn:true`, `canCheckin:false`, no check-in POST | Repository Engine/adapter script; already checked in. |
| OmniAi | Earlier protocol result `+298`; later Engine script reports already checked in and sends no new check-in POST | Protocol probe plus repository Engine/adapter script; later balance is a separate snapshot. |
| Agent Router | Earlier Engine script labels login-as-check-in successful, sets `confirmedCheckedIn:true`, reward text null and no measured balance increase | Historical script output is not independent proof of a fresh grant under the corrected explicit-grant/positive-delta rules. No repeat live login/check-in was performed to upgrade this evidence. |
| Xingchi | Turnstile login rejected | Protocol/Engine probe only; no completed check-in. |
| Runanytime | Turnstile login blocked; public frontend additionally uses PoW | Protocol/Engine probe only; no completed check-in. |

### Real-window feasibility, reviewed 2026-12-08

The user's acceptance criterion is a real verification window opened by this
application followed by login/check-in continuation. Pasting a token alone does
not satisfy it. Both sites expose a public sitekey, but no inspected public
configuration proves that the panel hostname is authorized for that widget.

- Xingchi's public login/CaptchaChallenge modules keep the Turnstile callback in
  the original page and send it as `body.turnstile_token`. No reusable cross-site
  opener return handshake was found. An anonymous `/login` response at
  `08:17:57 GMT` has `X-Frame-Options: DENY` and CSP `frame-ancestors 'none'`.
- Runanytime's retained main bundle forwards Turnstile locally to its own login
  and check-in calls. Its popup `postMessage` returns **Telegram binding** results
  to `window.location.origin`, not a Turnstile answer to this panel. An anonymous
  GET at `08:18:20 GMT` has no observed XFO/CSP/COOP header; that is not same-origin
  access or hostname authorization. The formerly omitted oversized optional
  chunk was later fetched anonymously as JavaScript text; it confirms the widget
  wrapper options, not a native result handshake. Findings cover the inspected
  resources.
- Cloudflare's official [hostname-management contract](https://developers.cloudflare.com/turnstile/additional-configuration/hostname-management/)
  requires the widget's current hostname to be authorized. Copying its public
  key into this panel does not establish that permission.

The user subsequently approved a **lightweight browser extension** in the
installed browser; p3 owns its UI/protocol implementation, with no bundled browser
engine. The adapter remains the sole consumer. Public source shows a critical
constraint: Runanytime's check-in widget callback immediately calls its own
check-in POST, so passively forwarding that token would let the original site
consume it first. The helper must reserve a fresh real callback for the bound
panel operation before widget creation and prevent original submission, or fail
closed. Its authenticated widget lives at `/console/personal`, behind the
inspected `mY` → `mB` route. The original button can start `J()` → `O(checkin)` →
`/pow/challenge` plus a worker before POST, so the helper must not click that
button either. The approved helper uses an independent widget on the original
`/login` origin with its own callback; it never invokes original callbacks.
Xingchi and Runanytime login callbacks only retain local values until form
submission; neither inspected caller supplies `action` or `cData`. Xingchi's
check-in caller has no demonstrated widget. No browser Cookie/account/storage
data should be transferred. Public-source inspection does not establish whether
other page code starts automatic PoW at runtime.

Browser and panel egress can differ: read-only reference implementations supply
the upstream caller IP to Siteverify; live cross-IP/session acceptance remains
unproven and must be checked by actual user completion or upstream cooperation,
not by spoofed headers. Runanytime's PoW remains an additional requirement. No
challenge execution or repeat live check-in was used for this review. See the
[anonymous feasibility record](../.trellis/tasks/12-08-site-adapters/research/popup-feasibility.md)
and [operation-bound helper evidence](../.trellis/tasks/12-08-site-adapters/research/browser-helper-contract.md).
