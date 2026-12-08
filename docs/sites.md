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
| `agentrouter.org` | New API | `GET /api/status` → Agent Router; `turnstile_check:false`; the anonymous `GET /api/user/checkin` answers `success:false "无权进行此操作，权限不足"` | Login-as-check-in: `POST /api/user/login {username,password}` answers the user object including `quota`, `checked_in` and `last_login_time`, and only a fresh password login grants the daily credit. `GET /api/user/checkin` is denied, `POST /api/user/checkin` is not routed (`404 Invalid URL`) | Live verification: `签到成功` via a fresh login; the site's own `checked_in` flag confirms the grant |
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

Both are reported as `attention` with the site's own wording so the interface can tell the
user to log in on the site and add the account in token mode. No challenge is fabricated and
no request is retried with a guessed token.

## Evidence and limitations

- Public response status evidence is retained in each site's `manifest.json` in the temporary
  research directory; authenticated conclusions were reproduced with the repository adapters
  through throw-away scripts in the live temporary directory.
- A `401` from an authenticated status route establishes the route without exposing account
  data; it is not evidence that a credential can pass.
- Public Turnstile site keys are configuration identifiers, not credentials; their literal
  values are intentionally omitted from repository documentation.
