# Authoritative integration contract

Root-approved on 2026-12-09 under the user's explicit implementation request. This file supersedes conflicting proposals in auth.md. Implement now within the assigned files; no further planning approval is required.

## Ownership and routing seam

- p2 owns server/oidc.js, server/panel-auth.js, server/config.js and focused auth tests.
- p3 owns server/tenancy.js, server/panel.js, server/index.js and tenancy HTTP tests. All HTTP route registration (including login/config/workspaces) belongs to p3. p2 implements their delegated operations only.
- WorkspaceSupervisor in tenancy.js alone owns the durable issuer+sub registry and creates fixed per-workspace Store/Engine/Scheduler/Notification/Ephemeral graphs. Never swap closure globals for a request.
- Preserve synchronous createApp(options) and all existing behavior when OIDC is disabled. Add an internal, exported app.handle seam and an optional trusted auth integration only for the supervisor. Capture the immutable authenticated context once at dispatch; pass it by JavaScript argument/request WeakMap, never an HTTP header/query. Child handlers verify that selectedWorkspaceId equals their fixed workspace ID. No child servers listen on extra ports.
- createPanel(options) in panel.js is asynchronous: construct supervisor and auth, await init, register auth routes, route a request to its fixed child app, own one public HTTP server, start all restored schedulers and stop/flush all graphs at shutdown. index.js main awaits createPanel only when OIDC enabled; use a dynamic import to avoid a module-cycle initialization dependency. Keep existing createApp callers and tests compatible.
- Apply current Host and Origin protections before auth or workspace routes. OIDC enabled always requires authentication, including when ADMIN_PASSWORD is blank. Never inherit the legacy blank-password bypass into OIDC mode.

## Auth factory and injected registry

createPanelAuth({ config, dataDir, box, log, fetchImpl, now = Date.now, workspaces }) returns the API below. config is the complete loadConfig result; settings are config.auth and config.adminPassword. No auth-owned registry.

workspaces is supplied by p3 with these methods (async accepted):
- ensure(principal): atomically persist/map exact issuer+sub, provision once and return { id, kind: 'user', displayName }. Concurrent first logins must resolve to the same ID.
- get(id): return { id, kind, displayName } or null; include legacy.
- list(): return public projections { id, kind, displayName } only.

Auth instance:
- await init(): validate provider setup; no account graph ownership.
- session(req): null or frozen server-resolved context; no mutation from input headers except opaque session cookie.
- require(req): context or safe error {status:401,code:'AUTH_REQUIRED',message}.
- meta(req): safe additive metadata below.
- publicConfig(): {passwordEnabled,mode,sso:{enabled,providerName,loginUrl}}.
- await loginPassword(req,res,password): set/rotate cookie and return {ok:true}; p3 sends JSON. Password disabled means reject.
- await beginOidc(req,res): writes redirect and transaction cookie itself.
- await completeOidc(req,res): consumes browser-bound transaction, verifies tokens, maps allowed principal, sets cookie, writes safe redirect itself. p3 must not send a second response.
- await logout(req,res): revoke session, clear cookie, return {ok:true}; p3 sends JSON.
- await workspaces(req): admin-only public list.
- await selectWorkspace(req,id): admin-only validate registry ID, update server-side session selection, return {workspace:{id,kind,displayName}}.
- await close(): revoke sessions/transactions; no tenant shutdown.

Context: {sessionId,authKind:'password'|'oidc',principal:null|{issuer,sub,name,email,picture},workspaceId,selectedWorkspaceId,isSsoAdmin,canManageLegacy,canSelectWorkspace}. workspaceId is the principal's own ID; selectedWorkspaceId is current routing target. Password has both legacy, no superadmin/selection. Ordinary OIDC has both own ID. OIDC admins receive own ID and initially select legacy; may select any existing registry entry. Only explicit configured sub or mapped signed ID-token role grants admin. No email or UserInfo role elevation.

## HTTP and metadata

p3 registers GET /api/auth/config (direct publicConfig object); existing POST /api/auth/login and /logout; GET /api/auth/oidc/login and /callback; GET /api/auth/workspaces returning {workspaces:[{id,kind,displayName}]}; POST /api/auth/workspace with {workspaceId} returning {workspace:{id,kind,displayName}}. /api/auth/session is optional and not required by frontend; /api/state.meta is authoritative. JSON uses existing no-store/security headers and safe errors.

Keep existing meta fields version,now,timezone,authRequired,authed,renewAheadMinutes. In OIDC mode add loginMethods:{password,oidc}, currentUser:null|{name,email,picture,provider}, isAdmin (SSO superadmin only), workspace:null|{id,kind}, canSelectWorkspace. Unauthenticated /api/state returns meta only and never workspace data. Frontend must clear prior workspace state immediately on logout/switch/auth loss.

Config names/shape from auth.md are accepted: PUBLIC_URL, AUTH_MODE (admin-only default or multiuser), OIDC_ENABLED, OIDC_ISSUER, OIDC_CLIENT_ID, OIDC_CLIENT_SECRET, OIDC_SCOPE (openid profile email roles default), OIDC_PROVIDER_NAME, OIDC_ADMIN_SUBJECTS, OIDC_ADMIN_ROLE_CLAIM, OIDC_ADMIN_ROLE_VALUES, AUTH_SESSION_TTL_MS, AUTH_TRANSACTION_TTL_MS. Session default 12 hours; transaction default 10 minutes; validate bounds. Admin-only requires explicit admin policy. No runtime auth-settings editor or token refresh storage is in scope. Fixed callback PUBLIC_URL + /api/auth/oidc/callback. Production HTTPS; explicit loopback test opt-in only, never implicit env downgrade.

## Required acceptance

Hosted tests: real HTTP password compatibility; one-use state/nonce/PKCE and malformed/expired/signature/issuer/audience/userinfo mismatch rejection; ordinary/admin/password permission matrix; two users with colliding account/site IDs cannot read/write/export/import/activity/notification/ephemeral across tenants; forged headers/IDs rejected; concurrency isolation; restored workspace schedules start without login; all graphs stop/flush; existing full CI unchanged. No local execution.
