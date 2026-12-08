# Jianzhile public check-in protocol review

Date: 2026-12-08

## Conclusion

The public SPA identifies the manual check-in entry as `/console/personal`, reached from the user menu item labelled `个人设置` (Personal Settings). The check-in card is rendered on that page only when the authenticated status contains `checkin_enabled`. Its public code uses a separate image-captcha flow when `captcha_enabled` is true. The exact text `请打开网站后再签到` is not present in the downloaded main bundle or i18n bundle; the SPA displays the API's returned `message`, so the phrase is upstream-originated evidence rather than a fixed frontend label.

This does **not** prove token expiry, a captcha failure, a missing header, or a repeated check-in POST. Root's authenticated read-only evidence now confirms the supplied account identity: `GET /api/user/self` returned HTTP 200 with `success:true` and a matching user ID, and `GET /api/user/checkin?month=2026-12` returned HTTP 200 with `success:true`, `enabled:true`, `captcha_enabled:true`, and `stats.checked_in_today:false`. The exact current account therefore requires the original site's human image CAPTCHA before a check-in POST can be completed. No check-in POST was issued. Do not use another site's account ID.

## Public source and exact UI route anchors

The inspected deployment served:

- `https://jianzhile.vip/assets/index-DcStSvr9.js`
- `https://jianzhile.vip/assets/i18n-Cn4vVeap.js`

The main bundle is one minified line; offsets below are zero-based character offsets in that fetched asset.

- `index-DcStSvr9.js:4379768` contains the user-menu navigation `o("/console/personal")` and the visible label `s("个人设置")`.
- `index-DcStSvr9.js:4388558` maps the personal section to `personal:"/console/personal"`.
- The personal sidebar declaration near `index-DcStSvr9.js:4390133` contains the item `{text:e("个人设置"), itemKey:"personal", to:"/personal"}`. This is the nested sidebar declaration; the explicit user-menu navigation and route map resolve the page as `/console/personal`.
- `index-DcStSvr9.js:8251492` renders the check-in component `GJi` when `s.checkin_enabled` is true. This is the authenticated personal page/card path, not `/console` or a guessed route.
- `index-DcStSvr9.js:8233730` returns no check-in component when `checkin_enabled` is false.

Concrete manual path for the user: sign in at `https://jianzhile.vip`, open the account menu `个人设置` (resolved route `/console/personal`), then use the check-in card shown there. If the page reports that an image challenge is enabled, complete the image question in that original-site UI; do not copy a token or invoke the original callback from the panel.

## Public captcha and check-in call sites

The relevant code is in `index-DcStSvr9.js` around offsets `8232602`–`8233804`:

```text
8232602  de.get(`/api/user/checkin?month=${L}`)
8232865  de.post("/api/user/checkin/captcha")
8232982  de.post("/api/user/checkin", L)
8233162  x.captcha_enabled && (!d || !m.trim()) -> "请输入验证码"
8233730  if (!e.checkin_enabled) return null
```

Observed behavior from those call sites:

1. The page reads monthly status with `GET /api/user/checkin?month=YYYY-MM`.
2. `D()` requests an image challenge with `POST /api/user/checkin/captcha`.
3. The challenge response is required to contain `captcha_id` and `captcha_image`; the UI stores both and clears the answer field before display.
4. The submit function builds `L` as `{captcha_id:d,captcha_answer:m}` when `x.captcha_enabled` is true, otherwise `{}`; it sends exactly one `POST /api/user/checkin` for that submit.
5. A failed check-in clears the current captcha fields and calls `A()` to obtain a fresh image challenge. That is a new captcha request, not an automatic repeated `/api/user/checkin` POST.
6. A successful response displays `签到成功！获得` and refreshes monthly state. A failed response displays the returned `message` (`re || t("签到失败")`).

The i18n asset `i18n-Cn4vVeap.js` had no match for `请打开网站后再签到`, `请打开网站`, `Unauthorized`, `签到失败`, or `验证码` in the inspected public copy. Therefore the reported phrase is not established as a bundle-local translation or hard-coded page error.

## Browser request identity: confirmed and unconfirmed

Confirmed in the public main bundle around offsets `28585`–`29193`:

```text
let de=J4e.create({baseURL:"",headers:{"New-API-User":q_(),"Cache-Control":"no-store"}})
```

The check-in calls above use this same relative Axios instance (`de`). The public bundle therefore explicitly declares `New-API-User` and `Cache-Control: no-store` for these calls. Header name casing is not a semantic difference to HTTP servers; the repository adapter emits the equivalent `New-Api-User` header.

A separate raw-fetch helper around offset `7895` defines `wwt()` to read `localStorage.user.token` and return `Authorization: Bearer <token>`. That helper is visible in the bundle, but the inspected check-in functions call `de.get`/`de.post`, not `wwt()` directly. The public source does not establish that the check-in Axios instance adds an Authorization header through a hidden interceptor; no request interceptor was found in the inspected instance setup. It also does not establish the value returned by `q_()` without treating the opaque helper as an identity claim.

Unconfirmed boundaries:

- The authenticated read-only account evidence is now sufficient to establish that the supplied bearer/session identity is accepted for `/api/user/self` and `/api/user/checkin?month=2026-12`: both returned HTTP 200 with `success:true`; the check-in projection reported `enabled:true`, `captcha_enabled:true`, and `checked_in_today:false`. This is not token-expiry evidence and does not prove that a subsequent check-in POST would be accepted without the image answer.
- No public source evidence proves whether the check-in backend additionally requires a browser cookie, a particular session binding, `Origin`, `Referer`, or a WAF/browser signal.
- No user ID was recorded, inferred, guessed, brute-forced, or borrowed from another host.
- `captcha_enabled` is now confirmed for this authenticated account, not merely inferred from anonymous source inspection. The image answer and captcha ID remain unavailable by design; completing that human step is the only current blocker to observing the check-in POST result.

## Difference from the current adapter

The repository's New API adapter confirms the generic request shape but does not prove Jianzhile-specific acceptance:

- `server/gateways/newapi.js:84-102` constructs `Origin`, `Referer`, `X-Requested-With`, `Cache-Control`, `Authorization` when an access token exists, `X-Auth-Session` when available, and `New-Api-User` when `session.userId` exists.
- `server/gateways/newapi.js:104-112` sends these headers through the shared bounded JSON client.
- `server/gateways/newapi.js:337-339` reads check-in status with `GET /api/user/checkin` (without the SPA's explicit `month` query; the adapter's comment says the upstream computes its current month).
- `server/gateways/newapi.js:681-707` submits one `POST /api/user/checkin`, optionally with PoW and the one-shot Turnstile query, and maps the upstream response.
- `server/gateways/newapi.js:113-131` maps HTTP 401 to an auth error and otherwise preserves the upstream `message` after redaction. No fixed `请打开网站后再签到` string exists in this adapter.

This is a visible protocol difference in request construction, not an established explanation for the historical “please open the website before checking in” response. Root's authenticated read-only status for this account confirms `captcha_enabled:true`. The public SPA constructs the `{captcha_id,captcha_answer}` body when that flag is true; this identifies the original UI's expected submission shape. It does not prove the mechanism behind an earlier failure. No captcha answer was obtained and no check-in POST was issued.

## Disposition

The user elected to skip the human image-CAPTCHA blocker and close this site investigation without CAPTCHA work. Stop here: no check-in POST, CAPTCHA retrieval/answering, further site probing, or product change is part of this investigation. The exact historical “please open the website before checking in” response mechanism remains unproven; the authenticated account is valid for the two read-only requests, and the current status is enabled but CAPTCHA-gated. The evidence is sufficient to avoid incorrectly classifying the issue as token expiry or a repeated POST, while not claiming a confirmed historical root cause.

No product change is justified by the evidence gathered. The exact human UI path and the original SPA's image-captcha request shape are recorded above for future user-directed work, if separately authorized. Do not treat the captcha as completed or the account as checked in.
