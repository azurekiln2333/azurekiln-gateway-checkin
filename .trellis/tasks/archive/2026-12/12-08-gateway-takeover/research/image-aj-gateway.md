# `image.a-j.app` public gateway and check-in protocol

**Conclusion:** The public application is an Aj生图 image-generation/user portal with a distinct cookie/Bearer auth client and a distinct hyphenated check-in API. Public evidence does **not** identify its backend as New API or Sub2API. The checked-in endpoints do not match either repository adapter's known route/response contract; root should treat it as a separate, unclassified protocol until authenticated evidence confirms the server behavior.

## Public source evidence

Inspected the public HTML for `/` and `/checkin`, and the linked/module-preloaded JavaScript on 2026-12-09:

- `/` identifies the product as `工作台 · Aj生图`; its public description says it generates images and supports reference images, aspect ratios and prompts. The HTML preloads `index-CamzyOMI.js` and `routes-2tkeWAtq.js`.
- `/checkin` returns the same SPA shell. The entry module references route chunks including `useCheckIn-COmDCki0.js`, `Turnstile-MR1RfQEg.js`, and `checkin-C-ANw-g9.js`.
- The inspected app is a React/TanStack-style SPA (minified module chunks); the homepage HTML includes `author=Lovable`. This describes its public frontend, not its backend implementation.
- The app distinguishes a bearer API-key session from a cookie account session. Its bearer key storage name is `chatgpt2api.web-user.bearer.v1` (`index-CamzyOMI.js`, offset 374881). That string is a frontend storage identifier, **not proof** of a particular server/gateway product.

## Authentication and HTTP boundary observed in the public client

These are client-issued routes/methods, not a guarantee that an authenticated request succeeds:

| Operation | Public client contract | Source anchor |
| --- | --- | --- |
| Bearer API-key login | `POST /auth/login`, no JSON body; API key is sent as `Authorization: Bearer …`, with `authMode: "bearer"` | `index-CamzyOMI.js` offsets 374881, 379441–379561 |
| Username/password account login | `POST /auth/account-login`, JSON `{ username, password }`, cookie mode (`withCredentials`) | `index-CamzyOMI.js` offsets 379503–379561 |
| Session check | `GET /auth/status`; client reads an authenticated flag, subject and capabilities | `index-CamzyOMI.js` offset 380407 |
| Logout | `POST /auth/logout`, cookie mode | `index-CamzyOMI.js` offsets 380232–380407 |
| Cookie-mode CSRF | For non-GET/HEAD/OPTIONS requests, read `chatgpt2api_csrf` from `document.cookie` and, when present, send it as `X-CSRF-Token` | `index-CamzyOMI.js` offsets 375515 and 376331–376602 |
| Origin restriction | API client resolves requests against `window.location.origin` and rejects cross-origin URLs; only `/auth` or `/api` paths pass its client-side guard | `index-CamzyOMI.js` offsets 376251–376451 |

The bundle shows cookie-mode requests with credentials enabled. Cookie attributes, server-side CSRF validation and session lifetime are not established by these client snippets. The inspected auth client exposes no refresh endpoint; that does not prove the server has no unobserved endpoint.

## Check-in contract visible in app bundles

- Read: `GET /api/user/check-in`, with no request body (`commerce-xynLaktE.js`, offset 16371).
- Claim: `POST /api/user/check-in`, JSON `{ turnstile_token: answer }`; the same-origin cookie client adds its CSRF header when a CSRF cookie is available (`commerce-xynLaktE.js`, offset 16371; call site in `useCheckIn-COmDCki0.js`, offsets 699–1068).
- The claim UI proceeds only when the status indicates the account can claim and is not already checked in. If `turnstile_site_key` is present, the page requires a locally completed Turnstile answer before enabling claim; the answer is passed to the claim callback (`checkin-C-ANw-g9.js`, offsets 1190–1636; options projection in `commerce-xynLaktE.js`, offset 14660). The route preload points to `Turnstile-MR1RfQEg.js`.
- The status projection contains fields including `day`, `timezone`, `reward_points`, `checked_in`, `can_claim`, `balance_points`, `next_reset_at`, `consecutive_days`, `reward_tiers`, `current_month`, `checked_in_days`, and `total_checkin_days` (`commerce-xynLaktE.js`, offset 11767).
- Check-in UI treats the operation as a points/reward flow: it displays the balance and reward, then updates cached balance from the claim response and invalidates the ledger (`useCheckIn-COmDCki0.js`, offsets 699–1511). The separate generation quote API is `POST /api/user/quote` with `{ model, size, n }` and returns a projection containing `unit_points` and `total_points` (`commerce-xynLaktE.js`, offsets 14660 and 16739). Frontend evidence indicates point-denominated generation pricing and a check-in reward, but **does not prove the net billing/economic effect of a claim**; confirm from authenticated status/ledger or authoritative server documentation.

## Compatibility with the gateway's existing adapters

- **New API adapter: not established as compatible.** The repository adapter uses `POST /api/user/login`, optional `/api/user/auth/refresh`, and check-in `GET/POST /api/user/checkin` (no hyphen; see `server/gateways/newapi.js:12-24, 338, 504, 533, 572, 684`). This portal instead exposes `/auth/account-login` or `/auth/login`, and `/api/user/check-in` with a different client-validated status shape and `turnstile_token` claim body. An API key bearer mode alone does not make those route/data contracts equivalent.
- **Sub2API adapter: not established as compatible.** Its known check-in routes are `/api/checkin/status` + `/api/checkin`, `/api/v1/check-in/status` + `/api/v1/check-in`, or `/api/v1/user/checkin` (see `server/gateways/sub2api.js:9-21, 28-31, 187`). The public portal route does not match these.
- Therefore neither current adapter can be asserted to support this service without an explicit compatible upstream deployment or a separately scoped adapter/protocol decision. Do not register it as New API/Sub2API solely from the word `chatgpt2api` or its `/api/user/` paths.

## Root-owned authorized verification sequence (not performed by this researcher)

1. Use the user's authorized account only in root's private live workflow. Send `POST /auth/account-login` with `{username,password}` using a cookie jar; do not log the body, cookie or complete response.
2. Verify `GET /auth/status` reports authenticated and the expected account/capabilities. Do not infer authentication from a 200 on the SPA fallback.
3. Read `GET /api/user/check-in`; inspect only the minimal status fields needed (`checked_in`, `can_claim`, date/reset, balance/reward). If already checked or not claimable, stop without POST.
4. If claimable and the app requires Turnstile, have the user complete the genuine widget on the original authorized site. Do not automate, bypass, scrape, replay, or forward a stale answer.
5. Make at most one `POST /api/user/check-in` with the fresh `{turnstile_token}` and valid cookie/CSRF context. If the outcome is ambiguous, do not retry the POST; use a read-only status/ledger check to determine whether it completed.
6. Re-read `GET /api/user/check-in` and report only the redacted outcome. Keep all actual credentials, cookies, answers and raw auth responses out of repository/task artifacts.

## Evidence boundary

Verified here: public SPA identity/asset graph, client-side route/method/body/auth-mode/CSRF behavior, client-consumed check-in/points fields, and mismatch with the existing known adapter route contracts. Not verified: authenticated login acceptance, server deployment identity, server-side cookie/CSRF enforcement, token refresh, exact charge/reward accounting, a successful claim, or any user's check-in state. Those require root's separately authorized, redacted live operation or authoritative server-side documentation.

## Root-reported live result and stop decision — 2026-12-09

Root performed exactly one user-authorized `POST /auth/account-login` using the public contract above. The server returned HTTP 401 with `detail.code = invalid_credentials` and `detail.message = 用户名或密码错误，或账号已停用`. No cookie was issued and no check-in POST was sent. This redacted result was supplied by root; this researcher did not execute the authentication request.

The user directed root to skip hard blockers. Authentication did not succeed, so authenticated check-in status, claim acceptance and billing effects remain unverified. This response does not distinguish an incorrect username/password from a disabled account, and does not establish a New API/Sub2API classification. No retry, further site probing or product adaptation is part of this handback. Research is frozen pending a new explicit assignment.
