# Design: Sub2API Telegram authorization import

## 1. Boundaries

| Layer | Change |
| --- | --- |
| `server/telegram-auth.js` (new, pure) | Parse the pasted result, build the authorization URL, extract the bot id from the embed page. No I/O. |
| `server/gateways/sub2api.js` | Probe records `info.telegram`. New `telegramStart(ctx)`. `canLogin`/`login` gain the Telegram branch. |
| `server/engine.js` | `verifyUnlocked` accepts the transient `telegramAuth`. `persist`/`context` carry `session.source`. `ensure` uses a Telegram-specific attention message. `view` exposes the source. |
| `server/index.js` | New start route. Create/update accept and validate `telegramAuth`. Preview, check-in-once and import reject it. |
| `web/src/api.js`, `AccountDialog.vue`, card/detail label | Telegram section in the Sub2API token tab, plus the source label. |
| Docs/spec | README, `docs/api.md`, `docs/sites.md`, `.trellis/spec/backend/account-verification.md` (transient inputs) |

Unchanged: password mode, New API, export/import document format, browser extension,
scheduler, notifications, tenancy, panel auth.

## 2. Data flow

```
UI "打开 Telegram 授权"
  -> POST /api/sites/:id/telegram-auth/start            (panel, Origin-checked, workspace-scoped)
     -> GET  <base>/api/v1/settings/public               tg_login_enabled, tg_bot_username
     -> GET  https://oauth.telegram.org/embed/<bot>?origin=<siteOrigin>&request_access=write
             parse TWidgetLogin.init('widget_login', <botId>
     -> GET  <base>/robots.txt                            200 + text/plain ? use : <base>/api/v1/settings/public
  <- { authUrl, returnTo, botUsername }
UI window.open(authUrl, "_blank", "noopener")
User approves in Telegram -> browser lands on <returnTo>#tgAuthResult=<base64url JSON>
User pastes the address -> dialog Save
  -> POST /api/accounts  | PUT /api/accounts/:id   { authMode:"token", telegramAuth:"<pasted>" , ...}
     applyAccountDraft: parseTelegramAuth (400 on bad input), clear old session on PUT
     exclusive(id): commitAccounts -> engine.verifyUnlocked(id, { turnstile, code, telegramAuth: parsed })
        ctx.creds.telegram = parsed; ctx.rememberSecrets(raw, parsed.hash, encoded fields)
        adapter.canLogin -> true; adapter.login -> POST <base>/api/v1/auth/telegram/login
        adopt(tokens); session.source = "telegram"; note(login, ok) ; checkpoint
        identify + status (existing)
        finally: ctx.creds.telegram = null (before persistence)
  <- { account view (session.source:"telegram"), verify }
Later: ensure() -> refresh rotation (unchanged). Refresh dies -> attention "Telegram 授权已失效…"
```

## 3. Contracts

### 3.1 `server/telegram-auth.js`

```js
export const TELEGRAM_ORIGIN = "https://oauth.telegram.org";
export const BOT_USERNAME = /^[A-Za-z][A-Za-z0-9_]{3,31}$/;
export function parseTelegramAuth(input, { now = Date.now() } = {}) // -> TelegramAuth | throws TypeError(safe zh message)
export function telegramAuthUrl({ botId, siteOrigin, returnTo, origin = TELEGRAM_ORIGIN })  // -> string
export function telegramEmbedUrl({ botUsername, siteOrigin, origin = TELEGRAM_ORIGIN })     // -> string
export function botIdFromEmbed(html)                                                        // -> string | null
```

`parseTelegramAuth`:
- Input must be a string of 1–8192 chars after trim. Otherwise "Telegram 授权结果格式不正确".
- Resolution order: JSON object text (`{...}`). Otherwise match `[#?&]tgAuthResult=([A-Za-z0-9_=-]+)` anywhere,
  which covers the full URL. Otherwise the whole input as bare base64url. Decode with the
  widget's algorithm (`-`→`+`, `_`→`/`, pad), then `JSON.parse` to a plain object.
- `id`: positive safe integer, or a decimal string of one, normalized to a number.
- `auth_date`: integer seconds, normalized to a number. Reject if more than 5 min in the future. Reject if older
  than 24 h, with "Telegram 授权结果已过期，请重新授权" (the upstream remains authoritative).
- `hash`: `/^[0-9a-f]{64}$/`.
- `first_name` string 1–256. `last_name`, `username` and `photo_url` are optional strings ≤ 512
  (`username` `/^[A-Za-z0-9_]{1,64}$/`; `photo_url` must be `https:`).
- The output holds only `{id, first_name, last_name?, username?, photo_url?, auth_date, hash}`. Unknown keys
  are dropped, matching the fields the upstream SPA forwards. A Telegram hash covers every
  field Telegram sent, so forwarding the same subset the SPA forwards keeps parity with the
  site's own client.
- Error messages never include the input.

`botIdFromEmbed`: `/TWidgetLogin\.init\(\s*['"]widget_login['"]\s*,\s*(\d{4,20})\s*,/`. Null if absent.
That covers "Bot domain invalid" and layout changes.

### 3.2 Adapter (`sub2api`)

- `probe`: adds `telegram: data.tg_login_enabled === true && BOT_USERNAME.test(bot) ? {enabled:true, botUsername:bot} : {enabled:false}`.
  Public, non-secret. No extra requests during probe.
- `telegramStart(ctx)` (no credentials, `auth:false`):
  1. Read settings. Not `code:0` → upstream error. Telegram disabled or bad username → `GatewayError("disabled","该站点没有开启 Telegram 登录")`.
  2. `requestJson(embedUrl, {headers:{Referer: siteOrigin+"/"}, fetchImpl: ctx.fetch, timeoutMs})`. Status ≠ 200 or no bot id →
     `GatewayError("upstream","Telegram 没有返回该站点的登录机器人（可能未绑定域名）")`.
  3. `GET <base>/robots.txt`. Use it when status 200 and `content-type` starts with `text/plain`. Otherwise
     `<base>/api/v1/settings/public`. Network errors on this probe fall back as well.
  4. Return `{ authUrl, returnTo, botUsername }`. Records `info.telegram` and marks `ctx.mark.siteInfo` only when
     the stored value differs (site save handled by the route, see 3.4).
- `canLogin(ctx)`: `Boolean(ctx.creds.telegram) || Boolean(ctx.creds.username && ctx.creds.password)`.
- `login(ctx, {code})`: pending-2FA branch unchanged. Else if `ctx.creds.telegram`:
  take it (`const auth = ctx.creds.telegram; ctx.creds.telegram = null`), then
  `POST ${API}/auth/telegram/login` with `auth`. Unwrap. 404/405 →
  attention "站点没有 Telegram 登录接口". Other failures → attention `Telegram 授权登录失败：<safe msg>`. Transient
  errors stay transient. `requires_2fa` → the same pending/temp-token path as password login.
  On success: `adopt`, `ctx.session.source = "telegram"`, note `login` "Telegram 授权登录成功".
  Password login sets `ctx.session.source = "password"`. Refresh keeps the source.
- `refresh` unchanged.

### 3.3 Engine

- `context`: `session.source = account.session?.source || ""`.
- `persist`: `account.session.source = s.source || undefined` (delete when empty).
- `verifyUnlocked(id, { turnstile, code, telegramAuth })`: when present, set `ctx.creds.telegram`. Register raw
  string, hash and each field value with `ctx.rememberSecrets`. The existing condition
  `!hasPending && canLogin && !hasSession` triggers login. The PUT path clears the session first (3.4), so
  `!hasSession` holds. Clear `ctx.creds.telegram` in `finally` before `finish/persist`.
- `ensure` final error: source `telegram` → "Telegram 授权已失效且无法续期：请编辑账号重新进行 Telegram 授权".
  Other token accounts keep the current text.
- `view`: add `session.source` (`"telegram"|"password"|null`). `autoRenew` is unchanged (`"refresh"`).
- Sweep, status, check-in and renew are unchanged. Nothing outside `verifyUnlocked` accepts Telegram input.

### 3.4 Routes (`server/index.js`)

- `POST /api/sites/:id/telegram-auth/start`. The site must exist in the caller's workspace and be `sub2api`. It runs the
  adapter with a credential-free context built like `probe()` on a structured clone of the site.
  It returns `{authUrl, returnTo, botUsername}`. Errors: 404 site, 400 not Sub2API, 422 `TELEGRAM_UNAVAILABLE` with
  the adapter message. Read-only: no Store write, no activity. Kept read-only so it never needs
  `structuralWrite`. The UI re-probes the site to refresh `info.telegram` when needed.
- `applyAccountDraft`: `body.telegramAuth` (string). If present and non-empty:
  - require Sub2API site and `account.authMode === "token"`, and require no `accessToken`/`refreshToken` in the same body.
    Otherwise 400.
  - `parseTelegramAuth` (TypeError → 400). Return the parsed value via the result object and do not attach it to the account.
  - Treat it as `identityChanged` and `verificationChanged`. The existing reset block clears access, refresh, cookies,
    session, identity, status and attention on PUT. Token-mode "at least one token" validation is satisfied.
  - `ephemeralOperation` (preview/check-in-once) and import pass a flag that makes any `telegramAuth` a 400.
- `POST /api/accounts` / `PUT /api/accounts/:id`: when `telegramAuth` is present, `body.verify === false` → 400.
  Pass `{ turnstile, code, telegramAuth }` to `verifyUnlocked`. Validation finishes before
  `commitAccounts`, so a 400 leaves memory and disk unchanged. An upstream rejection is a normal
  verification failure: the account is saved with attention, and on PUT the old tokens are already
  cleared, the same as a wrong new password today.

### 3.5 Frontend

- `api.js`: `telegramStart(siteId)`.
- `AccountDialog.vue` (Sub2API + token tab): a "Telegram 授权" block shown when `site.info.telegram?.enabled !== false`
  1. A button calls start and opens `authUrl` in a new tab (`noopener,noreferrer`). Errors appear as toasts.
  2. Hint: after approval the browser stays on `returnTo`. Copy the whole address bar.
  3. Field `粘贴授权后的完整地址` (password-type with show toggle, `autocomplete=off`) → `form.telegramAuth`.
  When non-empty, save sends `telegramAuth` and omits manual token fields. Those inputs are disabled with a note.
  The form value is cleared after save and never put in observable app state beyond the dialog.
- Account card/detail: show `Telegram 授权` next to the existing session/autoRenew text when `session.source === "telegram"`.

## 4. Security notes

- The pasted result is a short-lived bearer credential for the upstream login and is replayable until
  `auth_date` expiry. It is treated like a password: transient, scope-redacted, never persisted.
- Outbound Telegram requests use the existing `requestJson` (TLS verification, manual redirects refused,
  bounded body, timeout) and the protected `ctx.fetch`.
- The `origin` passed to Telegram is the upstream site's own origin. The user sees and approves the real
  site/bot on Telegram, and the signed result is submitted only to that same upstream. The panel
  impersonates nothing and solves no challenge.
- The new tab is opened with `noopener`, and the panel never reads the Telegram/upstream pages.

## 5. Compatibility and rollback

- New optional fields: `site.info.telegram`, `account.session.source`. Old state loads unchanged, and older
  builds ignore the fields. The export format is untouched (source is not exported; imported token
  accounts have no source).
- Rollback = revert the PR. Accounts created through Telegram stay valid token-mode accounts that refresh normally.

## 6. Tests (hosted CI only)

- `test/telegram-auth.test.js`: parser forms (full URL fragment/query, bare, JSON, missing padding),
  rejections (oversize, bad hash, bad id, future/expired date, non-object, bad photo URL), dropped unknown
  keys, no input echo in errors; URL builders; `botIdFromEmbed` positive/negative.
- `test/sub2api-telegram.test.js` (fake fetch): probe `info.telegram`; start success, disabled, missing bot id,
  robots fallback; login exchange adopts and checkpoints before identify; `requires_2fa` → pending code;
  401/404/transient mapping; refresh keeps source; ensure attention text.
- Route integration (real HTTP → Engine → adapter → Store): create/re-auth success; every 400 case in PRD
  requirement 8 with unchanged live/disk state; upstream rejection; secret boundaries (raw input, hash and
  field values absent from responses, activity, history, `state.json`, notifications, errors).
- E2E: mock upstream gains `/api/v1/auth/telegram/login` and `tg_*` settings. A spec stubs the browser call to the start
  route with `page.route`, then pastes a mock result and saves. It asserts the source label and that the
  token fields stay empty. The server-side start route is covered by node:test with an injected `fetchImpl`, so CI never
  contacts Telegram.
