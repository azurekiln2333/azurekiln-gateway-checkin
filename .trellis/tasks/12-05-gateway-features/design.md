# Design and ownership

## Change boundary

The gap is provider-aware multi-account operations and portable account storage. Extend server.py and public/app.js while preserving existing behavior and layout.

| Owner | Files | Responsibility |
| --- | --- | --- |
| p2 | server.py, providers.py, tests/test_newapi.py | New API sessions/challenges/refresh/status/checkin, legacy routes, static registration |
| p3 | public/app.js, public/index.html, public/styles.css | Provider UI, branding, accounts, import/export UI, batch |
| p4 | public/accounts.js, tests/test_accounts.cjs | Schema, migration, validation, identity, duplicate resolution |
| p5 | tests/test_frontend.cjs, tests/test_server.py | Regression coverage and independent review |
| coordinator | Task/spec/research records, README/docs, .github/workflows/ci.yml | Contracts, packaging/check registration, Git/PR/CI |

Workers edit only owned files and report completed coherent chunks. Coordinator serializes staging/commits/pushes, excluding unfinished chunks. Workers never switch branches or commit independently in the shared checkout.

## Accounts contract

public/accounts.js exposes globalThis.GatewayAccounts and CommonJS exports, without DOM/network side effects.
Browser key gateway-checkin.accounts.v2 stores {version:2,accounts:[...]}. Portable export adds format:"gateway-checkin-accounts". Read legacy chatflows-checkin.accounts.v1 only when v2 is absent. Validate all legacy entries before atomic v2 write; retain v1 untouched. Failed writes never destroy old data; malformed data is reported, not overwritten.

Accounts have {provider,site,id,name,email}, plus token for provider chatflows or username,password for provider newapi. ID is a verified positive integer string; name <=60 and email <=254. Chatflows site is fixed https://ai.chatflowsai.com. New API normalization strips trailing /api and slash; accepts HTTPS plus HTTP only for loopback development, rejects embedded credentials/query/fragment/malformed hosts, and preserves supported base paths. Identity is JSON.stringify([provider,normalizedSite,id]).

Module API: read(storage), write(storage,accounts), key(account), normalizeSite(value), validateAccount(account), upsert(accounts,entry), remove(accounts,key), parseImport(text), merge(accounts,incoming,policy), exportText(accounts). read/parseImport return validated arrays. upsert/remove return arrays. merge returns {accounts,added,updated,skipped} for skip or replace. Limit 1000 accounts and 2 MiB import text. Reject unknown versions/providers and duplicate identities inside one document. Copy accepted fields only; session state is never exported. Frontend rereads storage immediately before save/delete/import merge.

## API contract

Legacy GET /api/checkin/status and POST /api/checkin retain Bearer/no-body behavior and transport injection. New API uses POST /api/newapi/login, /api/newapi/status, /api/newapi/checkin with JSON {site,username,password,verification?}. Success remains {code:0,data:{...}}; failure {code,message} with optional challenge metadata. Status/checkin may establish or renew an in-memory server session. Frontend queries/saves via status and signs only after confirmed eligibility.

Normalized status: user_id,email,balance,amount,can_checkin,checked_in,period_key,checked_in_at,next_reset_at,timezone. Unknown factual fields stay null and display an em dash. New API quota is consistently reported in upstream quota units, with reward_min/reward_max for ranges. Do not invent timezone/reset timestamps. Optional status message explains disabled check-in. Incomplete login challenges never produce authenticated account status. Record exact verification fields from reference source before UI integration.

Sessions remain in process memory, isolated by normalized site + username + irreversible credential fingerprint. Cookies/access tokens never enter exports/logs/argv/files. Refresh uses the observed refresh-cookie protocol. TLS verification remains enabled; reject redirects; bound requests/responses. Never replay an ambiguous check-in POST. Retain Host/Origin protection and static allowlisting.

## UI and batch

Preserve both cards and all actions. Add provider selector, conditional site/username/password/challenge fields, import file plus duplicate policy, export, and batch results. Render external values with textContent. Clearly state saved/exported account files contain credentials. Manual token use remains available with broken storage. Batch snapshots validated accounts, processes sequentially, lists success/checked/unavailable/failure, continues after failure, and keeps mutation controls disabled. Do not replace current form with another batch account.

## Validation and rollback

Old storage remains a rollback backup; code rollback uses a revert PR, never data deletion. Hosted Python/JS tests mock transport/DOM/storage; no live credentials. Package every new runtime module and static asset. Coordinator owns hosted workflow registration.

