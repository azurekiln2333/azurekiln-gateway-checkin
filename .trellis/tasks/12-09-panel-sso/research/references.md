# Reference findings

azurekiln-oauth2/server.js:1925-1943 is OIDC discovery with RS256/code/S256/client_secret_basic or post, openid/profile/email/roles. :1207-1232 role/isAdmin claims require roles scope. No groups or per-client users ACL. :2443-2475 exact HTTPS callback. Custom /oauth2/logout is not advertised end_session_endpoint.

cnb2api-panel/src/auth.mjs implements dependency-free Node OIDC validation. src/app.mjs:211-374 transaction/session cookies and callback; web/src/App.vue:304-374 + styles.css:3544-3776 split responsive login layout, theme, password and SSO. Adapt only needed code; inspect gaps and tests.

Current server/index.js:166-170 password sessions, :757-774 login/logout/state, :1128-1153 Host/Origin gate; LoginGate.vue simple password form. Current app is one Store/Engine/Scheduler/NotificationService, so isolate full contexts rather than miss route filters.
