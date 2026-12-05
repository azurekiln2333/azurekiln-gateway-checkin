# Upstream protocol evidence

Inspected 2026-12-05, using anonymous public source reads and local read-only reference source. No account login/check-in or secret-bearing request was performed.

## Chatflows renewal

GET https://ai.chatflowsai.com/checkin/ returns a standalone page reading auth_token from localStorage and redirecting to /login on 401. This page itself contains no refresh request.

GET https://ai.chatflowsai.com/login references /assets/index-hymyv75l.js. That public bundle sets its API base to /api/v1 and its renewal request posts {refresh_token} to /auth/refresh. The result requires code === 0 and data, then stores access_token, refresh_token and token_expires_at derived from expires_in. A concurrent-session guard prevents replacing tokens after another session takes over.

Therefore supported renewal requires the separate refresh_token issued by a successful upstream login, not merely the existing Bearer access token. The gateway can accept an optional refresh credential, rotate both credentials, and retain legacy access-token-only behavior. Do not copy upstream automatic POST replay: this gateway preserves its no-retry check-in guarantee.

## Customized New API

Reference D:/My2KProjects/new-api is present; E:/MyNewProjects/WebProjects/new-api was absent at inspection.

- router/api-router.go:84-93: refresh, login/encryption-key, login, legacy /login/2fa, /login/verify and passkey challenge routes.
- controller/user.go:31-35 and :68: username/password or password_encrypted + encryption_key_id; encrypted fields are mandatory when enabled.
- common/password_crypto.go:98-154: legacy RSA-OAEP SHA256 with empty label remains accepted alongside hybrid v2 envelopes.
- controller/user.go:162-165: success can carry an unfinished verification challenge. :218-229 sets refresh cookie and returns access_token, token_type, access_expires_at, session and user.
- service/login_verification.go:16-21: challenge fields require_verification, flow_token, expires_at and methods. controller/login_verification.go:19-35: POST login/verify accepts flow_token, method and code; code completion supports 2FA. Passkeys remain RP/origin-bound and must not be impersonated by a local page.
- middleware/turnstile-check.go:15-55: login/checkin require a fresh human Turnstile response in query parameter turnstile when enabled. Tokens cannot be invented or reused; interactive requirements must remain explicit.
- controller/checkin.go:16-41: status provides enabled,min_quota,max_quota,stats; model/checkin.go:184-211 reports stats.checked_in_today and date/quota records. No precise server timezone/reset timestamp is provided by these fields.

Record subsequent adapter decisions and exact challenge UI fields after backend source review.
