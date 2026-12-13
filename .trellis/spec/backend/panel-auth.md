# Panel authentication and workspace isolation

## 1. Scope and trigger

Apply when changing `server/oidc.js`, `panel-auth.js`, `tenancy.js`, `panel.js`,
the trusted `createApp` integration, or login/workspace UI. OIDC authenticates
the panel; upstream gateway credentials remain in the selected encrypted Store.

## 2. Signatures

- `createPanelAuth({config, dataDir, box, log, fetchImpl, now, workspaces})` owns
  opaque sessions and one-use OIDC transactions. Its `require(req)` throws on
  missing authentication; request headers never supply a principal.
- `WorkspaceSupervisor` owns `ensure(principal)`, `get(id)`, `list()`, fixed
  child application graphs, registry persistence, and background lifecycle.
- `await createPanel(options)` exposes one HTTP server. Preserve synchronous
  `createApp(options)` and password-only behavior when OIDC is disabled.
- `GET /api/auth/config` returns public login choices; `POST /api/auth/login`
  accepts `{password}`; OIDC login/callback are GET redirect endpoints.
- `GET /api/auth/workspaces` returns `{workspaces:[{id,kind,displayName}]}`;
  `POST /api/auth/workspace` accepts `{workspaceId}` and returns `{workspace}`.

## 3. Contracts

- Identity is exact verified issuer plus subject, never email. A durable
  registry maps it once to a server-generated opaque workspace ID. Preserve
  legacy `DATA_DIR` and its key; never assign it to the first SSO user.
- Password sessions select only legacy. Ordinary OIDC sessions select only
  their own workspace. Only configured SSO administrators may enumerate and
  select all existing workspaces, including legacy. Admin-only mode rejects
  ordinary OIDC users; multiuser mode provisions isolated personal workspaces.
- Administrator grants come only from exact configured subjects or configured
  signed ID-token roles. UserInfo, email, request headers and client payloads
  cannot elevate privileges.
- Authorization code flow uses S256 PKCE, browser-bound state and nonce,
  one-use transactions, HTTPS discovery/endpoints, and verified signature,
  issuer, audience, authorized party and time claims. Encode Basic client
  credentials individually as form components before Base64.
- `PUBLIC_URL` alone determines the callback and public origin. Do not trust
  forwarded headers to construct callbacks. Preserve Host/Origin protections.
  Production cookies are HttpOnly/Secure; the OIDC callback uses Lax cookies.
- OIDC enabled always requires login, even with an empty `ADMIN_PASSWORD`.
  Unauthenticated `/api/state` returns HTTP 200 with meta only so the login
  interface can render; protected operations return 401.
- Capture a frozen server-side auth context once per request and dispatch to
  its fixed graph. Its response metadata must use that same snapshot. Never
  swap Store/Engine globals or re-read the selected workspace after an await.
- Isolate account/site IDs, secrets, settings, history, activity, batch,
  notifications, import/export, schedulers and ephemeral continuation scopes.
  Restart all registered workspaces' schedulers without requiring login.
- Shutdown stops admission and timers, drains in-flight work, flushes stores
  and notifications, and disposes continuation scopes even on flush failure.
- On logout, authentication loss or workspace switch, the UI clears prior
  data immediately and rejects stale responses.

Environment: `PUBLIC_URL`, `AUTH_MODE`, `OIDC_ENABLED`, `OIDC_ISSUER`,
`OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET`, `OIDC_SCOPE`, `OIDC_PROVIDER_NAME`,
`OIDC_ADMIN_SUBJECTS`, `OIDC_ADMIN_ROLE_CLAIM`, `OIDC_ADMIN_ROLE_VALUES`,
`AUTH_SESSION_TTL_MS`, `AUTH_TRANSACTION_TTL_MS`. Defaults and bounds belong
to `loadConfig`; `.env.example` and Compose must match.

## 4. Validation and error matrix

| Condition | Required result |
| --- | --- |
| Invalid enabled OIDC configuration | Startup fails closed |
| Invalid/replayed state, nonce, signature or token claims | No panel session |
| UserInfo subject differs from verified token subject | Reject login |
| Ordinary/password user enumerates or selects workspaces | 403, no data/state change |
| Forged subject/workspace headers or query fields | No authority granted |
| Concurrent first login for one identity | One persisted workspace ID |
| Registry replacement fails | No published entry or orphan background graph |
| Admin switches during another request | Earlier response retains its captured workspace metadata |

## 5. Good, base and bad cases

- Good: two users have identical account IDs in separate Stores and concurrent
  operations stay inside their captured graphs.
- Base: OIDC off retains the existing password-only panel and saved data.
- Bad: route a request using a client workspace header or reassign shared
  Store variables before awaiting account work.

## 6. Required tests

Run only on hosted Actions. Signed synthetic provider tests cover claim,
signature, nonce/state/PKCE/replay and credential-encoding failures. Real HTTP
tests cover password/admin/ordinary boundaries, colliding IDs, import/export,
notification and ephemeral isolation, concurrency, registry failure/restart
and shutdown draining. Browser tests cover both login methods, workspace
switching, immediate clearing and stale-response rejection.

Host rejection fixtures must assert the actual server-observed Host and use an
HTTP transport that sends that explicit authority. Synthetic navigation HTML
containing non-ASCII login text must declare UTF-8 in its response or document.

## 7. Wrong and correct

Wrong: trust `{workspaceId}` from an ordinary request or resolve live session
selection again while formatting an earlier request's response.

Correct: authorize selection on the server, capture the immutable session
context at dispatch, then use its selected graph and metadata for the entire
request. Only the dedicated admin selection endpoint changes future requests.

## 8. Global SSO settings

`server/panel.js` routes `GET` and partial `PUT /api/auth/sso-settings` to
`server/panel-auth.js` (`ssoSettings` / `updateSsoSettings`), not a workspace
Store. Require a password or OIDC administrator session in `legacy`. Gate the
UI on authenticated `/api/state` `meta.canManageSso === true`, not `isAdmin`.

Both return the same flat object: booleans `enabled`, `passwordEnabled`;
strings `publicUrl`, `issuer`, `clientId`, `scope`, `providerName`, `adminRoleClaim`;
`mode` (`admin-only` or `multiuser`); string arrays `adminSubjects`, `adminRoleValues`;
and read-only booleans `passwordConfigured`, `canDisablePassword`, `hasClientSecret`.
Omitted fields retain their values. Never return `clientSecret` or its ciphertext.
A blank secret preserves it; changing `issuer` or `clientId` requires re-entering
an existing secret. All writable fields except `providerName` and `passwordEnabled`
are trust fields, including the write-only `clientSecret`.

In `server/index.js`, `main()` resolves the data directory and validates
runtime lifetimes before reading environment OIDC settings. Only use full
environment validation when no snapshot exists. Otherwise the panel must
decrypt and validate the snapshot before listening. A corrupt snapshot must
stop startup, even when password login is configured.

`loadSsoSettings` in `server/sso-settings.js` uses the global
`DATA_DIR/sso-settings.json` snapshot over environment OIDC defaults. Only a
missing file permits fallback. `ADMIN_PASSWORD` and both TTLs remain runtime
inputs. Serialize PUTs: `buildSsoSettings` → `prepareProvider` (discovery) →
recheck session and workspace → `saveSsoSettings` (SecretBox, atomic rename) →
`applyProvider`. Never publish an uncommitted candidate.

| Condition | Required result |
| --- | --- |
| Missing session / ordinary user or non-legacy workspace | 401 / 403 respectively |
| Invalid patch or discovery / failed save | 400 `SSO_SETTINGS_INVALID` / 500 `SSO_SETTINGS_SAVE_FAILED`; keep prior settings |
| Effective trust change | Revoke OIDC sessions, clear pending transactions and reject in-flight callbacks from the old revision; retain enabled password sessions |
| Disable passwords | Keep passwords until an admin signs in via current SSO (`canDisablePassword`); PUT `{"passwordEnabled":false}` revokes password sessions only. A password session gets 403 |
| Toggle passwords with any trust key, even unchanged, or remove the last login method | 400 |
| SSO-only | Trust changes return 400. Restore passwords first with configured `ADMIN_PASSWORD` and a separate PUT; renaming the provider is allowed |

`test/panel-startup.test.js` must spawn `server/index.js` and use loopback
HTTP. Cover anonymous startup, first save, normal restart, stale invalid
`OIDC_ISSUER` and `OIDC_ENABLED`, a changed password and invalid lifetimes.
Calling `createPanel` directly skips the startup decision.

Related tests include `test/sso-settings.test.js` (validation, encryption, restart),
`test/tenancy-http.test.js` (permissions, discovery failure, session revocation)
and `e2e/sso-settings.spec.js` (visibility, partial updates, secret clearing).
