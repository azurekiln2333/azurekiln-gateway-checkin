# Authorized browser-helper bridge: original-site evidence

## Authorization and ownership

On 2026-12-08 the user approved a **lightweight browser extension** using their
installed browser. Do not bundle a browser engine. p3 owns extension directories,
Web UI, handshake/protocol, routes and the five-minute ephemeral continuation;
p5 owns adapters and this evidence. Real challenges must be completed by the
user. No live account access, login, check-in or challenge execution was used for
this research. Keep all original features and the single `ctx.creds.turnstile`
contract; no new adapter options/consumption flag.

The earlier [popup feasibility record](./popup-feasibility.md) remains accurate:
ordinary pages have no demonstrated native cross-origin result handshake, and a
public sitekey is not permission to render on the panel's hostname. Extension
permission to operate in the original site's page is the approved bridge path,
not evidence that the end-to-end live flow has already succeeded.

## Exact callback behavior in anonymous site bundles

Paths below are relative to the external anonymous capture directory:
`E:/MyNewProjects/Temp/azurekiln-gateway-checkin-sites-20261208-research/`.
Offsets are zero-based character offsets in the captured minified line, not
stable source identifiers across a deployment update.

### Xingchi

- `xingchiapi/assets_CaptchaChallenge-B5wD9m4U.js:1` defines `TurnstileWidget`.
  Its `window.turnstile.render(container, {sitekey, callback, expired-callback,
  error-callback, theme, size})` callback emits local `verify(token)`. No custom
  `action`/`cData` is supplied by this inspected widget.
- `xingchiapi/assets_LoginView-CJfXUkcg.js:1` handles `onVerify` by setting local
  reactive `R.value` (and clearing its local error). The submit handler `je()`
  later calls `M.login({email, password, turnstile_token: R.value, ...})`.
- Merely completing that **login** widget does not itself issue the login POST in
  this inspected path. Never submit/click the upstream login form while obtaining
  the panel's answer. No credentials need to be entered into that popup to obtain
  the widget result, and the helper must not read form values, storage or cookies.
- Expire/error callbacks clear the local answer. A helper must invalidate its own
  pending result too, not bridge an expired value.
- Anonymous header observations deny framing. Use the approved original-site
  popup/tab, not an iframe in the panel and not a copied key on the panel domain.

### Runanytime login

- `runanytime/bundle_23_rootstatic_js_index.a9f8bb5ce0.js.js:1`, around offset
  `190080`: login widget `onVerify: e => N(e)` only stores the answer.
- Around `177899`: the form submit handler posts
  `/api/user/login?turnstile=<stored answer>` with username/password. Do not let
  that submit execute for an answer reserved for the panel operation.
- This local callback is not a native return channel. A user-approved extension
  still needs its own narrow, operation-bound result channel to the panel.

### Runanytime check-in — automatic consumption hazard

- Around `1341210`: the `Security Check` widget callback is
  `onVerify: e => J(e, L.current)`.
- Around `1339653`: `J` constructs/obtains PoW as needed and calls `q(answer,pow)`;
  `q` **immediately posts** `/api/user/checkin` with `turnstile`, `pow_challenge`
  and `pow_nonce` query fields.
- The route is `/console/personal`: the inspected router resolves it through
  protected `mY` → `mB`. The `Security Check` caller renders
  `e3({sitekey:g,onVerify:e=>J(e,L.current),onExpire})`. In addition to the
  completion callback, the original check-in button can start `J()` →
  `O(checkin)` → `/pow/challenge` plus a worker before the final POST. Never
  activate that button or original callback to obtain the panel's answer.
- Therefore passively observing the hidden token field, or forwarding the token
  and then invoking the original callback, can let the original page spend it
  first. That cannot satisfy the panel's single-use continuation.
- The extension must establish exclusive ownership of the intended widget result
  **before that widget renders**, with no original submit path left active for
  that answer. If it cannot prove this for the deployed page, fail closed and
  show a clear unsupported/cancelled state. Do not probe acceptance by replaying
  the same answer or fake a challenge/token.
- The earlier capture omitted an oversized optional bundle. During this review,
  only that public JavaScript asset was anonymously fetched (8,858,758 bytes;
  saved `2026-12-08T09:00:03Z`) as `runanytime/public_2512.b1aebad95e.js`.
  Its module `63418`, around offsets `7365267`–`7368000`, establishes the exact
  React wrapper parameters below. No challenge/script was executed.

### Exact popup origins and render parameters for the approved helper

| Deployment / action | Original-site popup | Public key source and render options |
| --- | --- | --- |
| Xingchi login | `https://xingchiapi.com/login` (base `https://xingchiapi.com`) | `/api/v1/settings/public` field `turnstile_site_key`; widget explicitly supplies `theme:'auto'`, `size:'flexible'` and local verify/expire/error callbacks. `action`, `cData`, `execution`, `appearance`, retry and language are omitted. Official script: `https://challenges.cloudflare.com/turnstile/v0/api.js?onload=onTurnstileLoad`. |
| Xingchi check-in | No check-in widget is demonstrated by the retained `/api/v1/user/checkin` caller. | AppLayout submits `/user/checkin` without a verification body; do not infer a check-in sitekey/action or enable an unsupported widget flow. |
| Runanytime login | `https://runanytime.hxi.me/login` (base `https://runanytime.hxi.me`) | `/api/status` field `turnstile_site_key`; login caller only passes that key plus `onVerify`. Wrapper module `63418` forwards optional fields but caller provides no `action`, `cData`, `execution`, `theme`, size, appearance or retry override. Official script: `https://challenges.cloudflare.com/turnstile/v0/api.js?onload=cf__reactTurnstileOnLoad&render=explicit`. |
| Runanytime check-in | Approved helper may open the same original-site `/login` page and render its **own** widget there, not activate the authenticated Security Check control. | Login and check-in both derive the key from the same status field and use module `63418`; check-in caller adds `onExpire` but no action/cData/execution override. Parent `mB` receives `turnstileSiteKey:C` from that status projection (main bundle around `1359639`). PoW and upstream acceptance remain separate unresolved requirements. |

The public key values were sent directly to p3 for exact identification; do not
hard-code dated capture values into product logic or publish them as permission
proof. Compare the approved operation's key with current public probe metadata.
Xingchi's public `api_base_url` is `https://api.xingchiapi.com`, but the inspected
SPA client uses a relative `/api/v1` base; the existing adapter origin remains
`https://xingchiapi.com`. Do not silently redirect credentials or the popup to a
second origin based only on that branding/config field.

The wrapper's generic render signature includes `action`, `cData`, `execution`,
`response-field`, etc.; they are undefined at the inspected Runanytime call sites,
not hidden custom constants. Leave optional verification parameters absent;
**do not set `action` to the panel operation name or put the IPC nonce in `cData`**
unless the upstream explicitly defines and accepts it. Bind those panel concepts
in protected extension IPC instead. Cloudflare's documented defaults are
execution on render, theme auto, appearance always and response-field true:
<https://developers.cloudflare.com/turnstile/get-started/client-side-rendering/widget-configurations/>.

The p3-approved design is safer than passive interception: a user-approved
`activeTab` + `scripting` extension creates an independent container with the
original key/options, `response-field:false` and its **own callback**. Anonymous
source inspection does not establish whether unrelated original-page code starts
PoW automatically at runtime. Do not claim that the whole page is inert; prove
only the helper's own non-submission boundary in synthetic tests and retain the
real-runtime acceptance gate. The helper never
invokes original callbacks/submits, reads hidden inputs, copies storage/cookies,
or requests all-site host permissions. Protected executeScript result IPC
returns only that intent's answer to the exact panel document. A 120-second
operation expiry is stricter than Cloudflare's token maximum. If the declared
origin/key/parameters differ from the deployment, fail closed rather than guess.

## Token lifetime and upstream IP/session boundary

Cloudflare official source, inspected anonymously 2026-12-08:
<https://developers.cloudflare.com/turnstile/get-started/server-side-validation/>.

- Tokens expire after **300 seconds** and are intended for a single validation.
  Reuse detection is eventually consistent; never rely on a second request
  succeeding during propagation. The panel's own single consumption is stricter
  and must not retry/replay an old answer.
- `remoteip` is an optional Siteverify input representing the visitor IP.
  The fact that it is optional does not prove cross-IP redemption succeeds.
- `hostname`, `action`, `cdata` are verification context, not an invitation to
  fabricate a widget result or change upstream hostname policy.

Read-only local upstream reference source (not a claim about the live deployments):

| Reference | Revision | Relevant code |
| --- | --- | --- |
| `D:/My2KProjects/new-api` | `60c54385278eb1f0fde79b7bca8b7c5edd13fcc4` | `middleware/turnstile-check.go:19-27` reads query `turnstile` and passes `remoteip: c.ClientIP()` to Siteverify. It does not pass a cookie/session to Cloudflare. Router `api-router.go:88,155` protects login/check-in separately. |
| `D:/My2KProjects/sub2api` | `698d142468ab15374bc22bd5247759e5b7352006` | `backend/internal/handler/auth_handler.go:246-247` validates captcha with `ip.GetClientIP(c)` before login; `repository/turnstile_service.go:37-44` sends nonempty remoteIP; `service/turnstile_service.go:58-89` checks verification success. |

The live sites' public bundles do not reveal their exact Siteverify policy,
Cloudflare configuration or additional WAF/session constraints. Browser egress
and panel-server egress can differ. **Acceptance across that difference is not
established.** Keep IP/session rejection distinct from hostname and handshake
failures; confirm through a user-completed challenge or upstream cooperation.
Do not spoof `X-Forwarded-For`, disable TLS, copy browser cookies to the panel,
or move the original authenticated check-in into the extension to hide this gap.
The adapter continues with its own already-retained upstream session.

## Minimum bridge-to-adapter contract for p3

1. The authenticated panel creates one operation intent, binds it to its exact
   origin, normalized upstream origin, account/ephemeral context, gateway,
   `login|checkin` action and an unpredictable one-time nonce. Record short expiry
   no later than the answer's 300-second lifetime. Opening the approved popup is
   an explicit user action.
2. Allowlist the exact original-site origin, selected popup/tab/frame and widget
   sitekey/action. Do not accept arbitrary page messages, other widgets or tokens
   scraped from prior forms. A same-site navigation changing the selected
   operation invalidates the previous intent.
3. Capture only the **fresh real widget callback** reserved for that intent. No
   automatic solving, synthetic production token, account/password extraction,
   local/session storage access, browser cookies, broad network-body interception
   or collection of unrelated account data.
4. Ensure the original page does not submit/redeem that answer (especially the
   Runanytime check-in callback above). Use only the independent extension-owned
   callback, never a forwarded original callback. Return once via protected
   executeScript IPC to the exact panel document; validate origin/sitekey/action,
   operation nonce, active popup/tab and deadline. No hidden-input forwarding,
   URL-query token, persistent storage, logs or telemetry. Duplicate/expired/
   mismatched/cancelled messages are rejected and any in-memory answer cleared.
5. p3 places the answer only in `ctx.creds.turnstile` for the bound pending call,
   remembers it for operation redaction, and retains that call's original
   authenticated Cookie/2FA state in the five-minute ephemeral context. Route
   `finally` clears the input. Do not log in again merely to obtain check-in B.
6. p5 adapter captures/remembers/clears synchronously at its protected POST. New
   API uses the captured query value; Sub2API login uses captured JSON
   `turnstile_token`. A login A is not check-in B; no second answer field exists.
7. Upstream rejection still consumes the answer. Report the genuine failure and
   obtain a new user-completed result if needed; never retry old tokens, fabricate
   PoW, or claim the real-browser acceptance gate from synthetic tests alone.

Required synthetic assertions belong in p3's extension/route tests: operation
nonce/origin/source/sitekey/action mismatch rejected; duplicate/expired result
rejected; capture invokes no upstream original submit; original page auto-submit
callback not called; no account data read; one callback causes at most one panel
resume; login A plus fresh check-in B retains one login session. Real acceptance
remains an actual user-completed original-site challenge, not CI's synthetic
Turnstile substitute.
