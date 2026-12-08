# OIDC login and isolated user workspaces

## Goal
Add generic OIDC panel login based on cnb2api-panel, private per-user account workspaces, and highest-access SSO administrators. Preserve local management-password deployments.

## Confirmed authorization
The user explicitly requests OIDC, the reference login panel, .env.example, four Pi workers, administrator-only AND multi-user modes, and highest privileges for SSO administrators. The later multi-user request supersedes the initial administrator-only choice. Existing password login remains compatible. Host port21831 is merged in PR8; account modal backdrop retention and confirmed3-second one-click batch interval are separate urgent fixes.

## Requirements
- Password-only deployment and all existing saved data remain usable.
- Multi-user mode gives each authenticated SSO user only their own workspace. Admin-only mode denies nonadmin SSO users.
- SSO superadmins can list and enter all user workspaces plus legacy. Local password managers can manage legacy only and cannot obtain global SSO powers.
- Use issuer+sub for stable identity. Admin comes only from operator-configured subject allowlist or verified configured admin claim, never mutable email identity.
- Isolate sites/accounts/secrets/history/activity/batch/settings/notifications/import/export/scheduler/ephemeral flows, including object IDs and workspace selectors.
- Keep legacy data/key in place; never assign it to the first arbitrary SSO login. Persist registry and resume all users' scheduling after restart regardless of browser session.
- Preserve all account functions, locks, checkpoints, FIFO, secret redaction and helper binding.
- Reuse the reference split login composition with password and SSO methods. Only necessary identity/workspace/admin controls change existing pages.
- Supply .env.example and provider/callback/Baota-Nginx instructions, with no real credentials. Broken enabled OIDC fails closed.

## Acceptance
Hosted signed synthetic OIDC security and callback tests, ordinary A/B isolation over real HTTP, admin/local-manager boundaries, legacy retention, background scheduling, and login/workspace browser tests. Existing full hosted CI must pass exact PR head before merge; final main image must publish and anonymously pull. No local execution/artifacts/live credentials.

## Out of scope
Changing reference repos, local registration/password database, unrelated adapters or redesign, weakening Origin checks, production deployment/live CAPTCHA.
