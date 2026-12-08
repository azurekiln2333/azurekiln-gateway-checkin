# OIDC and workspace design

OIDC authenticates the panel only; upstream credentials stay in existing encrypted Stores. A server principal selects workspace before any account route.

Use isolated Store/Engine/Scheduler/NotificationService instances per user, retaining legacy root data. Supervisor owns durable identity registry, lifecycle, and dispatch. Filesystem keys are server-generated IDs or stable hashes, never raw claims or client paths. Internal request context is not forgeable via HTTP headers.

Ordinary SSO users are fixed to their own workspace, password sessions to legacy. SSO superadmin may explicitly select others/legacy; role and session checks gate every request. Revalidate permissions when role/session changes. All user state including ephemeral binding stays isolated. Supervisor starts known workspaces on restart and stops/saves all on shutdown.

OIDC uses code+S256 PKCE, one-use browser-bound state/nonce, HTTPS discovery/endpoints/callback, bounded reads, RS256 signature/JWKS/iss/aud/azp/exp/nonce checks. Transaction cookies Lax; production session cookies HttpOnly/Secure derived from configured public URL. No proxy-header trust, raw provider errors or browser token persistence. Local logout always revokes local session; no hardcoded provider logout dependency.

Configured PUBLIC_URL defines external callback/origin. Keep Origin guard; Nginx forwards Host. OIDC off preserves legacy API/test behavior. Exact module exports/meta/env contracts are agreed by p2+p3+root in research/interface.md before integration.

Reference source: D:/MyNewWebProjects/azurekiln-oauth2 and D:/My2KProjects/cnb2api-panel, source/docs only. Do not read secrets. Root owns Git; workers own explicit files only.
