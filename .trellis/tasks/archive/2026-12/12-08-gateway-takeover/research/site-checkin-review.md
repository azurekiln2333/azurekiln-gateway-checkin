# Jianzhile check-in failure: independent adapter review

Date: 2026-12-09
Reviewed main: `5c31c32a85c34311fd99c381701036736867b942`

## Conclusion

**One concrete gap:** main has no image-captcha continuation for New API check-in. Jianzhile's public SPA uses an image challenge when `captcha_enabled` is true; it obtains a challenge and submits `captcha_id` plus a human-entered `captcha_answer`. The current adapter's standard check-in sends `{}` (plus its existing, unrelated PoW/Turnstile parameters) and only recognizes a Turnstile rejection. Thus the adapter cannot perform the SPA's documented image-captcha exchange.

**This is not a proven explanation for the earlier upstream message.** Root's latest authorized Jianzhile evidence confirms an authenticated status response with `enabled:true`, `captcha_enabled:true`, `checked_in_today:false`. A separate login attempt returned HTTP 401 with `invalid_credentials`; that reports rejection of that login attempt, not why a check-in attempt produced the quoted message, and it does not establish that a saved token is expired. No claim/check-in POST has been performed. Do not infer a captcha rejection, header defect, or gateway mismatch from the wording.

The narrow safe path now is for the user to complete one check-in on Jianzhile's own page at `https://jianzhile.vip/console/personal` (account menu **个人设置**), then use the gateway's **status-only** action. Do not issue a second check-in POST to confirm it.

## Evidence and boundaries

### Jianzhile public client contract

The anonymous public bundle evidence is recorded in `research/jianzhile-checkin.md`. Its stable anchors are in minified asset `index-DcStSvr9.js` (offsets are deployment-specific):

- `8232602`: `GET /api/user/checkin?month=${L}`.
- `8232865`: `POST /api/user/checkin/captcha`; the client requires `captcha_id` and `captcha_image`.
- `8232982`: `POST /api/user/checkin`.
- `8233162`: when `x.captcha_enabled` is true, submission requires an entered answer and constructs `{captcha_id, captcha_answer}`; otherwise it constructs `{}`.
- `8233730` and `8251492`: the personal-page check-in card is gated by `checkin_enabled`.
- `4379768` / `4388558`: user-menu navigation and route mapping identify `/console/personal`; visible menu text is `个人设置`.

The inspected main and i18n bundles did not contain the reported wording. The SPA displays the API's returned message on failed check-in, but the actual upstream branch that emitted this message has not been established. Public code establishes the browser request shape; it does not prove that the previous panel request reached the same branch.

### Current adapter and operation handling

- `server/gateways/newapi.js:116-131`: `unwrap` maps HTTP 401 to `auth`; 429/5xx to `transient`; selected auth-like message strings to `auth`; other JSON failures (including a `success:false` message that matches none of those checks) to `upstream`.
- `server/gateways/newapi.js:337-339`: status reads `/api/user/checkin` without Jianzhile's explicit month query. The adapter comment says the upstream defaults the month; whether the query is required for this site is unproven.
- `server/gateways/newapi.js:681-707`: check-in posts to `/api/user/checkin` with an empty JSON object; its site-specific failure classification covers duplicate, disabled and the word `Turnstile`, not image-captcha fields or this wording.
- `server/engine.js:402-436`: saved check-in reads status before the claim and calls the claim with `retryAuth:false`. A rejected check-in callback is not automatically replayed through auth recovery.
- `server/engine.js:439-456,496-503`: uncertain transient outcomes are confirmed by status read, not a second POST. `server/http.js:229-279` performs one fetch and refuses redirects; it does not retry HTTP requests.
- `server/engine.js:471-485`: only `attention` errors become the `attention` result; an unclassified upstream error becomes `failed`. `手动` is a source label, not a capability statement.
- `web/src/App.vue:76-115`: the saved-account UI resumes only explicit `needTurnstile`/`needCode` cases; a generic upstream failure does not start a verification loop. `web/src/verification.js` and `browser-extension/protocol.js:1-40` implement a bound Turnstile result flow for the existing, narrowly approved origins, not image rendering or image-answer entry.

Therefore the current code does **not** classify this exact text as a human-attention result if it arrives as a non-auth JSON failure: it remains an upstream failure. An HTTP 401 is still classified as auth by status, independent of message. The root-reported successful self and status reads are distinct evidence and must not be conflated with that unobserved claim response.

### Image site is a separate unresolved classification

`research/image-aj-gateway.md` records the public client shape for `image.a-j.app`: `/auth/account-login`, `/auth/status`, and `/api/user/check-in` (hyphenated), with cookie-mode CSRF and `turnstile_token` in the claim body. Those routes differ from the current New API and Sub2API check-in contracts. The public evidence does not identify the deployed backend gateway; do not label it New API or Sub2API based on route naming, and do not merge its protocol with Jianzhile's.

## Deferred product discussion

If a confirmed requirement is to complete Jianzhile's image challenge in-panel, scope that as a site-capability-specific continuation—not as Turnstile support or generic error-text guessing. At minimum, use the exact public challenge and submit contract, show the human the image and a dedicated answer field, bind the short-lived challenge to the original account/site/session, consume the answer for at most one check-in POST, and confirm any ambiguous result with status only. Synthetic regressions must prove no login/token-expiry misclassification, no captcha-answer leakage, no automatic claim retry, and no change to other New API sites. The existing `ctx.creds.turnstile` field and Turnstile extension cannot carry an image answer by reinterpretation.

The user explicitly elected to skip blockers rather than delay delivery. This investigation is closed at the current evidence: Jianzhile requires a human image CAPTCHA; the image portal's one authorized login returned HTTP 401 with `detail.code=invalid_credentials` and no session cookie. No check-in POST was made for either site. The future discussion above is deferred, and no successful check-in or compatible adapter is claimed. Root cleared the in-memory diagnostic session after these checks.

## Scope and validation

This is source/evidence review only. No live login or check-in, build, test, analyzer, dependency operation, Git mutation, or SSO edit was performed by this reviewer. No code change is recommended from the current evidence alone.
