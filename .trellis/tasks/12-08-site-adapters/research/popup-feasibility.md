# Human-verification popup feasibility (anonymous evidence only)

## Conclusion and acceptance boundary

As of 2026-12-08, neither inspected deployment exposes a demonstrated Turnstile
popup/iframe bridge that returns an answer to this panel. Their public site keys
are present, but no inspected public setting proves authorization of the panel's
hostname. A pasted token or a popup that cannot return a result does **not** meet
the user's requirement: a real verification window opened by this Web application,
followed by continuation of the pending login/check-in.

No live account file was read, no login/check-in was repeated, no browser challenge
was executed, and no Cloudflare challenge was bypassed for this research. Public
HTML/JS/configuration and unauthenticated HTTP headers are the only inputs.

## Sources and timing

Anonymous captures live outside Git:
`E:/MyNewProjects/Temp/azurekiln-gateway-checkin-sites-20261208-research/`.

- `xingchiapi/manifest.json`: captured `2026-12-08T02:15:12.451Z`.
- `xingchiapi/assets_LoginView-CJfXUkcg.js:1`: public settings supply
  `turnstile_enabled` and `turnstile_site_key`; `onVerify` updates local reactive
  state; the login body includes `turnstile_token`.
- `xingchiapi/assets_CaptchaChallenge-B5wD9m4U.js:1`: anonymously fetched during
  this review on 2026-12-08. `TurnstileWidget` calls `turnstile.render` with the
  site key, emits local `verify`/`expire`/`error` events, and loads the official
  `https://challenges.cloudflare.com/turnstile/v0/api.js`. There is no opener
  callback or cross-origin answer-transfer protocol in this component.
- `runanytime/manifest.json`: captured `2026-12-07T20:57:01.483Z`.
- `runanytime/bundle_23_rootstatic_js_index.a9f8bb5ce0.js.js:1`: public login uses
  `/api/user/login?turnstile=...`; check-in constructs `turnstile`,
  `pow_challenge` and `pow_nonce` query fields. Its PoW worker's `postMessage`
  exchanges computation data, not a browser-window verification result.
- The same Runanytime bundle's `window.opener.postMessage` is specifically
  `type: "telegram:binding:result"`, targets `window.location.origin`, and is
  reached for a Telegram-binding callback. It is not a Turnstile result channel
  and does not target an unrelated panel origin. Other iframe messages set
  theme/language; they do not return verification answers.
- Searches of the available Xingchi login/main/component/public captures found
  no Turnstile opener/parent answer handshake. An Axios self-message scheduler
  in vendor code is unrelated. Runanytime's oversized optional chunk was not
  retained by the earlier capture; it was later fetched anonymously as public
  JavaScript text for `browser-helper-contract.md`, confirming wrapper parameters
  rather than adding a native result handshake. This is a statement about
  inspected resources, not every upstream route or private feature.

### Fresh anonymous header observations

| Resource | Response Date (UTC) | Observed policy |
| --- | --- | --- |
| `HEAD https://xingchiapi.com/login` | `2026-12-08 08:17:57 GMT` | HTTP 200; `X-Frame-Options: DENY`; CSP `frame-ancestors 'none'`; its own `frame-src` permits Cloudflare. No COOP header observed. |
| `HEAD https://runanytime.hxi.me/login` | `2026-12-08 08:17:59 GMT` | HTTP 200; no XFO/CSP/COOP header observed. |
| `GET https://runanytime.hxi.me/login` (body discarded) | `2026-12-08 08:18:20 GMT` | HTTP 200; no XFO/CSP/COOP header observed. |

Xingchi cannot be embedded as an iframe in the panel. The absence of framing
headers on Runanytime does not grant same-origin access, establish a callback
protocol, or authorize another hostname for its Turnstile widget. Passkey origin
configuration is not Turnstile hostname authorization.

## Cloudflare hostname requirement

Official source, inspected 2026-12-08:
<https://developers.cloudflare.com/turnstile/additional-configuration/hostname-management/>.

Hostname management specifies which domains are authorized to load and execute a
widget. A configured root domain also authorizes its subdomains, not unrelated
panel domains. The public site key does not disclose the management allowlist;
its existence is not evidence that localhost or the deployed panel is allowed.
Upstream Siteverify/hostname checks must also accept the intended origin. The
panel's own site key is not interchangeable with the upstream's key/secret pair.

## Approved helper direction (later 2026-12-08 update)

The user approved a lightweight extension in their installed browser, with no
bundled browser engine. p3 owns extension/UI/protocol; p5 continues adapter work
and read-only evidence. This supersedes the need to ask again about that product
choice, not the hostname/no-native-handshake findings above. Exact callback,
original-submit and IP/session constraints are recorded in
[browser-helper-contract.md](./browser-helper-contract.md). The real challenge
must be completed by the user; no live end-to-end success is claimed here.

## Proven integration gap and minimum adapter wiring (baseline `5ac3ed7`)

At baseline `5ac3ed7`, `server/gateways/sub2api.js` sent only `{email, password}` to
`POST /api/v1/auth/login`. The inspected Xingchi SPA proves that this deployment
expects an optional JSON `turnstile_token`, not New API's query parameter.

Once a legitimately obtained answer is available, the minimum adapter wiring is:

1. Read only `ctx.creds.turnstile`; capture the trimmed string immediately before
   the protected login POST.
2. Call `ctx.rememberSecrets?.(answer)`, then clear `ctx.creds.turnstile` before
   issuing the request. Include the captured value as `body.turnstile_token`
   only when nonempty; preserve the old body when absent.
3. Keep public sitekey/config metadata for the UI without implying hostname
   authorization. Classify a real Turnstile login rejection as `attention` with
   `needTurnstile: true, turnstileKind: 'login'` for the existing continuation
   contract. Do not invent a Sub2API check-in field without protocol evidence.
4. p3 owns Engine/routes/UI: eliminate `options.turnstile`, set/remember the
   single context field per call, and clear it in `finally` without discarding
   the bounded pending session. p5 owns adapter consumption only.

This approved wiring is implemented in `bc0df62`; its synthetic checks pass on
both hosted operating systems. It does not mint a token, implement a popup bridge,
authorize a domain, solve Runanytime's PoW requirement, or prove the new browser
acceptance criterion. No speculative widget/popup code is included in this
investigation.

## Feasible paths and concrete blockers

| Path | Required evidence/cooperation | Current blocker |
| --- | --- | --- |
| Panel-hosted real widget | Upstream administrator adds the panel hostname to the upstream widget (or supplies a deliberately shared key), and confirms Siteverify/hostname policy accepts that hostname; then p3 can render the real widget and resume once. | No public evidence or administrator confirmation of the panel hostname's authorization. |
| Upstream-hosted verification popup | Upstream supplies a supported verification-only URL and a documented return channel; allowlisted origins, exact `event.origin`/`event.source`, one-time random nonce, expiry and operation binding are required. | Neither site's inspected public assets demonstrate this handshake; Xingchi framing is explicitly denied. Opening its ordinary login page alone cannot return its DOM/token to the panel. |
| User-authorized browser helper | Explicitly authorized extension/native helper executes in the original site's browser context and bridges only the one-time result through a narrow validated channel. | User approved the lightweight extension; p3 owns implementation. Original callback must not consume first; live IP/session acceptance and actual user completion remain unverified. |

Runanytime's check-in additionally uses a PoW challenge/nonce pair. A legal
Turnstile popup by itself does not establish that its full check-in flow works.
Keep these blockers distinct from the already authorized four-POST New API
single-consumption fix and Sub2API diagnostic-redaction fix.
