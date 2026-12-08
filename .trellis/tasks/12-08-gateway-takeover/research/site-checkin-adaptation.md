# Jianzhile and image-site check-in review — frozen

## Disposition

Research is frozen at the current evidence. No product feature expansion is
proposed or implemented. Root p9 owns live authentication and CI; no credentials,
cookies, account identifiers, or full authentication responses are recorded here.

The original Jianzhile UI entry is **`/console/personal`**, reached through the
**“个人设置”** menu. `/checkin` is not the verified page path and must not be
used as an instruction.

## Confirmed Jianzhile facts

### Public bundle

Inspected bundle: `index-DcStSvr9.js` (public asset path
`/assets/index-DcStSvr9.js`; route and field-name anchors in its minified text):

- Status: `GET /api/user/checkin?month=YYYY-MM`.
- If `captcha_enabled` is true, acquire the image challenge with
  `POST /api/user/checkin/captcha`; the response contains `captcha_id` and
  `captcha_image`.
- The human-entered field is `captcha_answer`.
- Submit once to `POST /api/user/checkin` with `{captcha_id,captcha_answer}`;
  the no-captcha branch sends an empty object.
- The bundle does not contain a fixed “请打开网站后再签到” message that
  establishes the backend condition for that reported result.

The visible original-site path for human interaction is `/console/personal`
via “个人设置”; do not substitute a guessed `/checkin` route.

### Root-reported authenticated evidence

Root reports that the authenticated `GET /api/user/self` returned HTTP 200 and
that monthly `GET /api/user/checkin?month=YYYY-MM` returned HTTP 200 with
`captcha_enabled:true`, `enabled:true`, and `checked_in_today:false`.

This confirms a successful authenticated self read and an unchecked state in
that monthly response. It does not identify the exact cause of the separate
“请打开网站后再签到” response, and no check-in claim is inferred or recorded
as submitted from these facts.

### Image site

Root reports the image-site login returned HTTP 401 `invalid_credentials`. No
check-in claim was submitted. This is not evidence establishing the site's
check-in protocol or a gateway classification.

## Existing adapter boundary (source at main `5c31c32`)

- `server/gateways/newapi.js:337-339` reads the standard check-in status without
  a month parameter. The public Jianzhile bundle uses the monthly query above.
- `server/gateways/newapi.js:681-707` submits the standard check-in with an
  empty JSON body and maps duplicate, disabled, and Turnstile errors. It does
  not implement Jianzhile's `captcha_id` / image / `captcha_answer` flow.
- `server/gateways/newapi.js:116-130` classifies other non-authentication,
  non-transient upstream failures as generic upstream errors; this does not
  establish why the reported site response occurred.
- `server/engine.js:436` disables auth retry for the check-in callback;
  `server/engine.js:439-456,496-503` confirms ambiguous/transient outcomes by
  status instead of issuing a second claim POST.
- `server/http.js:229-279` performs one upstream fetch and does not retry it.
- `server/engine.js:483-485` labels an operation source as “手动” when the
  caller requested a manual run; this is not a statement that the adapter only
  supports manual check-in.

No header workaround, gateway misclassification fix, captcha automation, or
new continuation product is proposed. If the operator completes a check-in in
the original UI, use a status-only refresh in the gateway to confirm it; do not
repeat an uncertain check-in submission.

## Frozen evidence boundary

- Jianzhile: original UI path and public protocol are as listed above; root
  reports successful authenticated self and monthly status reads with captcha
  enabled and no check-in recorded in that response.
- Image site: root reports login HTTP 401 `invalid_credentials`; no claim POST.
- The reported Jianzhile message's exact backend condition and any image-site
  check-in behavior are not established by this review.
- No code, SSO file, other research file, credential, cookie, test fixture,
  build, or local validation was changed or used for this final correction.
