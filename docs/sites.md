# Real-site protocol research

Research date: 2026-12-08. The raw anonymous captures are outside the repository at `E:/MyNewProjects/Temp/azurekiln-gateway-checkin-sites-20261208-research/`. They contain public HTML, public JavaScript and public JSON only. No account, password, access token, refresh token, cookie or authenticated request was used for this research.

## Summary

| Site | Gateway | Public detection | Check-in protocol observed anonymously | Human verification / login notes |
| --- | --- | --- | --- | --- |
| `gogo.aiqingxiang.xyz` | Sub2API | `GET /api/v1/settings/public` → site name and `turnstile_enabled:false`; UI route `/check-in` | The lazy-loaded public bundle calls `GET /api/v1/check-in/status` and `POST /api/v1/check-in`; history/calendar are also under `/api/v1/check-in/*`. Bearer authorization is read from the site session. | Public settings show Turnstile disabled, TOTP and Passkey disabled. The bundle stores `auth_token`, `refresh_token` and `token_expires_at`; refresh is `POST /api/v1/auth/refresh` with `{refresh_token}` and returns a rotated pair plus `expires_in`. |
| `sub.omniai.cc` | Sub2API | `GET /api/v1/settings/public` → OmniAi; custom menu item `daily-checkin` points to `/checkin/`; `turnstile_enabled:false` | The custom page script at `/checkin/calendar.js?v=calendar-20261203.js` calls `GET /api/checkin/status?month=YYYY-MM` and `POST /api/checkin`, with `Authorization: Bearer <auth_token>` from local storage. The status includes `enabled`, `checked_in`, `can_checkin`, reward/balance and calendar fields; POST returns the awarded amount. Anonymous probes returned 401 for these exact paths, confirming they exist. | The custom page is an embedded/external service-style page rather than the standard `/api/v1` check-in UI. Password login and refresh remain the Sub2API `/api/v1/auth/*` family. The anonymous public setting has Turnstile disabled. |
| `xingchiapi.com` | Sub2API | The public page's config points API calls at `https://api.xingchiapi.com`; the API host answers `GET /api/v1/settings/public` and reports Turnstile enabled and LinuxDO OAuth enabled. | Anonymous probes found no working `/api/v1/check-in/*`, `/api/checkin*`, `/api/check-in*` or `/api/user/checkin*` on the API host. The downloaded public application bundle also contains no user check-in route or check-in service module. The requested `/home` page is the normal authenticated application shell. | Password/OAuth login paths are present in the Sub2API bundle. Turnstile is enabled in public settings. At the anonymous-research stage the check-in endpoint is not established; the adapter must report this as a site-specific attention/unsupported result rather than guess a POST. Live read-only probing will determine whether the account is routed to a private/custom API after login. |
| `agentrouter.org` | New API | `GET /api/status` → Agent Router; Turnstile is false; public FAQ/announcement says login is required for the daily $25 credit and that logout/login activates it. | The public bundle uses `POST /api/user/login?turnstile=<token>` with `{username,password}` and returns a user object including quota/check-in state. The anonymous `/api/user/checkin` and `/api/user/self` probes are protected. No public bundle call to standard POST check-in was found. The site-specific protocol is login-as-check-in: clear the old session, log in once, then read `/api/user/self` and calculate quota delta. | Turnstile is false in `/api/status`; GitHub/LinuxDO OAuth are enabled publicly. The site explicitly requires a fresh logout/login for the reward, so cached access/refresh sessions must not be reused for the daily operation. |
| `runanytime.hxi.me` | New API | `GET /api/status` → check-in enabled, password login enabled, Turnstile enabled, PoW enabled, custom quota display and `quota_per_unit:500000`. | Standard New API status is `GET /api/user/checkin?month=YYYY-MM`. The public bundle posts `POST /api/user/checkin?turnstile=<token>&pow_challenge=<id>&pow_nonce=<nonce>`. It obtains PoW with `GET /api/user/pow/challenge?action=checkin`, solves the returned prefix/difficulty, and then sends the challenge pair. Login is `POST /api/user/login?turnstile=<token>` with `{username,password}`; the public encryption-key endpoint is absent. | Both login and check-in can require Turnstile. PoW is enabled and is not the same as Turnstile; the UI computes it in a worker. The gateway must either implement the bounded PoW computation and expose an explicit human Turnstile handoff, or report the exact attention reason without retrying. |

## Common request contract

The three Sub2API deployments use the same authentication family for login and token renewal, but their check-in route base is not uniform. The adapter therefore needs a site capability record rather than assuming that every Sub2API site uses ChatflowsAI's `/api/checkin` pair:

- login: `POST /api/v1/auth/login`, JSON `{email,password}` for the known Sub2API family;
- two-factor completion, where enabled: `POST /api/v1/auth/login/2fa`, JSON `{temp_token,totp_code}`;
- renewal: `POST /api/v1/auth/refresh`, JSON `{refresh_token}`; successful responses rotate the access and refresh tokens;
- authenticated requests: `Authorization: Bearer <access_token>` plus the site origin/referer headers;
- check-in status and submission are capability-selected per site and must preserve the no-repeat POST rule.

The two New API deployments use the standard login/session family, but the operation differs:

- standard site: query `/api/user/checkin?month=YYYY-MM`, submit `/api/user/checkin` with optional site-specific query values, and read `/api/user/self` for quota display;
- login-as-check-in site: discard old access/cookie state, submit a fresh login, read `/api/user/self` before and after, and treat a successful login as the daily check-in. The local status is based on the recorded current-day successful login, not on replaying a check-in POST.

## Evidence and limitations

- Public response status evidence is retained in each site's `manifest.json` and `public-route-results.jsonl` in the temporary research directory.
- A 401 from an authenticated status route establishes the route without exposing account data; it is not evidence that a credential can pass.
- The xingchi API host returned 404 for all anonymously tested check-in route families. This is an unresolved site-specific protocol and must remain visible to the UI until an authenticated, read-only probe supplies additional evidence.
- Public Turnstile site keys are configuration identifiers, not credentials; their literal values are intentionally omitted from repository documentation.
