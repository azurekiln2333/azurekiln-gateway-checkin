# SSO shared contract research

Date: 2026-12-09
Checkout: `E:/MyNewProjects/Temp/azurekiln-gateway-checkin-sso-20261209`
Base revision inspected: `bea02c5243a76fc7319a1d7e3c611f69ecbf427e`

This note is the proposed boundary for p2/p3/root integration. It is research only; no product source or Git metadata was changed.

## Decisions

- OIDC authenticates the panel. Upstream site credentials remain in the existing encrypted `Store` and are never placed in browser storage or OIDC claims.
- The only stable account identity is the exact pair `{ issuer, sub }`. Email, display name, username and picture are display metadata only and never identify a workspace or grant admin access.
- `mode=admin-only` admits only an OIDC identity that matches the configured administrator subject/role policy. `mode=multiuser` admits every otherwise-valid OIDC identity into its own workspace; the same configured admin policy gives selected SSO identities global workspace administration.
- A local password session continues to use the legacy workspace. It is deliberately not an SSO superadmin and cannot enumerate, select or enter SSO workspaces.
- The first SSO login never adopts legacy data. The legacy workspace has the fixed ID `legacy`; a user workspace ID is a server-generated opaque ID (or a SHA-256-derived opaque directory name) mapped from exact issuer+sub in a durable registry.
- Role elevation uses only signed ID-token claims covered by an explicitly configured mapping. UserInfo can enrich presentation fields and must have a matching `sub`, but UserInfo-only role/email values never elevate access. No email allowlist is part of this contract.
- `PUBLIC_URL` is the sole external-origin input. The callback is exactly `${PUBLIC_URL}/api/auth/oidc/callback`; do not derive it from `Host`, `X-Forwarded-*`, or other proxy headers. Existing same-origin `Origin` protection remains active for writes.

## Configuration API (`server/config.js`)

`loadConfig(env, argv)` adds an `auth` object while preserving all existing fields:

```js
{
  auth: {
    publicUrl: string,                 // PUBLIC_URL, normalized without trailing slash
    mode: "admin-only" | "multiuser", // AUTH_MODE; default "admin-only"
    passwordEnabled: boolean,          // ADMIN_PASSWORD presence retains legacy behavior
    oidc: {
      enabled: boolean,                // OIDC_ENABLED
      issuer: string,                  // OIDC_ISSUER
      clientId: string,                // OIDC_CLIENT_ID
      clientSecret: string,             // OIDC_CLIENT_SECRET; never public/logged
      scope: string,                    // default "openid profile email roles"
      providerName: string,             // OIDC_PROVIDER_NAME; display only
      adminSubjects: string[],          // OIDC_ADMIN_SUBJECTS; exact sub values
      adminRoleClaim: string,           // OIDC_ADMIN_ROLE_CLAIM; empty disables role mapping
      adminRoleValues: string[],        // OIDC_ADMIN_ROLE_VALUES; exact values
    },
    sessionTtlMs: number,              // bounded, default 30 days
    transactionTtlMs: number,          // bounded, default 10 minutes
  }
}
```

Suggested environment names are intentionally explicit: `PUBLIC_URL`, `AUTH_MODE`, `OIDC_ENABLED`, `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET`, `OIDC_SCOPE`, `OIDC_PROVIDER_NAME`, `OIDC_ADMIN_SUBJECTS`, `OIDC_ADMIN_ROLE_CLAIM`, `OIDC_ADMIN_ROLE_VALUES`, `AUTH_SESSION_TTL_MS`, and `AUTH_TRANSACTION_TTL_MS`. `.env.example` may document them, but enabled OIDC must not silently accept an incomplete configuration.

Validation rules:

1. An enabled provider requires `PUBLIC_URL`, an HTTPS `PUBLIC_URL` in production, HTTPS issuer and client ID/secret. HTTP issuer/public URL is allowed only for an explicit loopback test mode already used by auth tests.
2. `PUBLIC_URL` must have no credentials, fragment or query and its callback path is fixed; no user-configured callback path is accepted.
3. `AUTH_MODE=admin-only` requires at least one valid admin subject or a complete role mapping. Multiuser mode may run without an admin mapping, but then no SSO identity receives global admin access.
4. Any malformed enabled OIDC value fails closed at startup/configuration time. Never fall back to password-only after an operator has enabled a broken provider.
5. Keep the secret in the existing encrypted persistence path if the implementation offers runtime settings; GET/public metadata expose only `hasClientSecret`. Environment input is never returned.

## Protocol module (`server/oidc.js`)

Keep this module dependency-free and independent of tenancy/index routing. Proposed exports:

```js
export class OidcError extends Error { reason }
export function normalizeIssuer(value)
export function validateEndpoint(value, { allowLocal = false } = {})
export function resetOidcCaches()
export async function discoverProvider(config, options = {})
export async function loadJwks(jwksUri, options = {})
export function createPkce()
export function createTransaction()
export function buildAuthorizationUrl(config, args)
export async function exchangeAuthorizationCode(config, args, options = {})
export async function fetchUserInfo(discovery, accessToken, options = {})
export function verifyIdToken(idToken, args)
export async function verifyIdTokenForConfig(config, idToken, args = {})
export function identityFromClaims(idClaims, userInfo, { issuer } = {})
```

Required protocol behavior:

- Discovery issuer must exactly equal the configured normalized issuer. Require authorization endpoint, token endpoint and JWKS URI; require advertised RS256 support. Endpoints cannot downgrade HTTPS, contain credentials/fragments, redirect, or exceed bounded response/time limits. Loopback HTTP is test-only.
- Authorization code flow sends `response_type=code`, configured scope (including `roles` when role mapping is configured), exact callback, random state, random nonce and PKCE S256. Do not send arbitrary provider-controlled query options.
- Token exchange uses bounded form POST and standard `client_secret_basic`; no provider response/token/error body reaches browser or logs. If client-secret-post is later required, it must be a separate explicit allowlisted mode, not an implicit fallback.
- ID-token validation requires three JWT segments, RS256, a matching `kid`/RSA signing key, exact `iss`, client ID in `aud`, correct `azp` when required, integer `iat`/`exp` with bounded clock skew, and exact nonce. Refresh JWKS once only for an unknown `kid`.
- `sub` must be a nonempty bounded string. The returned identity includes exact `{ issuer, sub }`, plus bounded display fields. If UserInfo is used, its `sub` must equal the ID-token `sub`; a mismatch fails the callback. UserInfo is optional only when discovery omits the endpoint.
- No `identityFromClaims` helper may implement email allowlisting or treat email as identity. Signed role evaluation belongs to `panel-auth.js` and is passed the verified ID-token claims.
- Every error exposed to a callback is a short allowlisted reason such as `sso_disabled`, `transaction_expired`, `state_mismatch`, `provider_error`, `discovery_failed`, `token_exchange_failed`, `signature_invalid`, `userinfo_mismatch`, or `not_allowed`.

## Panel auth module (`server/panel-auth.js`)

`createPanelAuth({ config, dataDir, box, log, fetchImpl, now })` owns sessions, OIDC transactions and the durable principal registry. It does not own account routes, Store/Engine instances or tenancy route filtering.

Public object contract:

```js
const auth = createPanelAuth(options)
await auth.init()
auth.meta(req)                         // safe auth metadata for /api/state
await auth.loginPassword(req, res, password)
auth.beginOidc(req, res)                // 302 + one-use transaction cookie
await auth.completeOidc(req, res)       // 302 + session/clear-cookie
await auth.logout(req, res)
auth.session(req)                        // null or immutable request auth context
auth.require(req)                       // context or throws AUTH_REQUIRED
await auth.workspaces(req)              // admin-only public projections
await auth.selectWorkspace(req, workspaceId)
auth.publicConfig()                     // no secret/claim data
await auth.close()
```

The request context returned by `session/require` is the only trusted route context; no HTTP header or client-supplied workspace ID is trusted:

```js
{
  sessionId,                         // internal opaque session reference, not sent back in JSON
  authKind: "password" | "oidc",
  principal: null | { issuer, sub, name, email, picture },
  workspaceId: "legacy" | "ws_<opaque>",
  selectedWorkspaceId: "legacy" | "ws_<opaque>",
  isSsoAdmin: boolean,
  canManageLegacy: boolean,
  canSelectWorkspace: boolean,
}
```

Permission matrix:

| Session | Default workspace | Can access own workspace | Can access legacy | Can select all workspaces | SSO admin |
| --- | --- | --- | --- | --- | --- |
| password | `legacy` | n/a | yes | no | no |
| ordinary OIDC, multiuser | own opaque workspace | yes | no | no | no |
| ordinary OIDC, admin-only | none | no | no | no | no |
| OIDC superadmin | configured default (legacy is acceptable) | yes | yes | yes | yes |

`selectWorkspace` must reject non-admin sessions, unknown IDs and attempts to pass an ID not present in the server registry. It mutates only server-side session selection. All route handlers must resolve Store/Engine/Scheduler/NotificationService from this context; a browser cannot select a workspace by changing a header, query parameter or account/site ID.

## HTTP surface

Open routes:

- `GET /api/auth/config` -> `{ passwordEnabled, mode, sso: { enabled, providerName, loginUrl } }`, `Cache-Control: no-store`; no issuer, client ID, subject list, role mapping or secret.
- Existing `POST /api/auth/login` accepts the legacy password and issues an opaque legacy session. A password session is never marked SSO admin.
- `GET /api/auth/oidc/login` starts the code flow.
- `GET /api/auth/oidc/callback` consumes the transaction and redirects to `/#overview` or a safe `/?auth_error=<allowlisted-code>` with no code/token/error description.
- Existing `POST /api/auth/logout` revokes the current server-side session and clears the cookie.

Authenticated routes:

- `GET /api/auth/session` -> `{ authenticated, user: { name, email, picture, provider }, workspace: { id, kind }, isSsoAdmin, canSelectWorkspace }`; omit internal token, issuer/sub and secrets unless a separately approved admin projection needs them.
- `GET /api/auth/workspaces` -> admin-only list of `{ id, kind, displayName, principal: { issuer, sub } }`; never include sites, accounts, activity or credentials in this list.
- `POST /api/auth/workspace` body `{ workspaceId }` -> selected workspace projection; admin-only and server-side session-bound.
- Existing account/state routes remain protected by `auth.require(req)`, and the resolved workspace context must be passed internally rather than reconstructed from the request.

Cookie requirements:

- Transaction cookie: opaque random ID only, `HttpOnly; SameSite=Lax; Path=/`; `Secure` when `PUBLIC_URL` is HTTPS; short bounded Max-Age. Store transaction state/nonce/verifier/redirect URI server-side. Delete transaction record before exchanging the code, and clear the cookie on every callback outcome.
- Session cookie: opaque random ID only, `HttpOnly; SameSite=Lax` (Strict is also acceptable if callback behavior is preserved); `Secure` when `PUBLIC_URL` is HTTPS; bounded Max-Age. Rotate on successful login, revoke on logout and never put identity/workspace data in the cookie.
- Do not trust proxy headers to decide `Secure`, callback URL or origin. Do not expose cookies/tokens in logs.

## Durable registry / restart handoff

The tenancy owner should persist a registry separate from legacy `state.json`, for example an encrypted/atomic `data/workspaces/registry.json` plus one state directory per opaque workspace. Registry entries contain exact issuer+sub, workspace ID, display metadata and timestamps; display metadata is refreshable but identity keys are not. Legacy `data/state.json` remains untouched and is addressed only by `legacy`.

On restart, the supervisor loads all registry entries, starts their Store/Engine/Scheduler/NotificationService instances, and resumes enabled schedules without requiring a browser session. On shutdown it stops/saves all instances. Workspace selectors and object IDs are scoped to the selected instance, so duplicate account/site IDs across workspaces cannot cross-read or cross-mutate.

## Source findings / corrections

- Current gateway has one Store/Engine/Scheduler/NotificationService graph and one in-memory password-session set (`server/index.js`), so a route-only identity filter would be insufficient.
- The panel reference provides useful bounded discovery, RS256/JWKS, PKCE, state, nonce, UserInfo-sub and safe-error patterns. Do not copy its email allowlist into this task: this contract intentionally prohibits email identity/admin decisions.
- The reference OIDC provider advertises `roles` and emits signed `role`/`isAdmin` claims only with the roles scope. Admin role mapping must still be explicit in gateway configuration; presence of a provider claim alone is not sufficient.
- Local validation/build/test/browser execution is prohibited by project policy; root must run all acceptance jobs on GitHub-hosted Actions and owns Git/CI/stage/commit/push/merge.
