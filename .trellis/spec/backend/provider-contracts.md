# Provider and account boundary contract

## 1. Scope / trigger

Changes to provider authentication, browser account storage, portable account documents or batch check-in cross the local HTTP/backend/frontend boundary. Preserve the legacy access-token routes and state transitions while extending that boundary.

## 2. Signatures

- GET /api/checkin/status and POST /api/checkin accept Authorization: Bearer and no body.
- POST /api/chatflows/refresh accepts JSON {refresh_token} and rotates credentials through the fixed upstream /api/v1/auth/refresh route.
- POST /api/newapi/login, /status and /checkin accept JSON {site,username,password,verification?}.
- GatewayAccounts exposes read/write/key/normalizeSite/validateAccount/upsert/remove/parseImport/merge/exportText.

## 3. Contracts

Success is {code:0,data:{...}}. Errors are {code,message}, with challenge metadata for interactive verification. Never treat an upstream success:true verification challenge as authenticated login. Methods in the customized challenge are objects with method, available and optional reason.

A stored identity is the tuple provider + normalized site + verified upstream ID. Browser v2 data uses gateway-checkin.accounts.v2; portable export uses format gateway-checkin-accounts and version 2. Legacy chatflows-checkin.accounts.v1 remains a migration backup. Reread storage before any mutating write. An import is validated in full before writing, with explicit skip/replace policy for existing identities.

Refresh credentials are independent from access tokens. A rotation updates both tokens. Compare the original account credentials against freshly read storage before persisting; never recreate a record deleted by another page or overwrite a newer rotation. Verify upstream identity before associating new credentials with a saved account. Failure to persist a successful rotation must keep the new credentials usable in current memory and produce a warning.

New API sessions are isolated per site/account/credential fingerprint and serialized through refresh. Cookies and challenge state stay in memory; they are not export fields. Customized refresh uses new_api_refresh and X-Auth-Session, with the upstream Origin; cookie-session deployments are a separate compatibility path. Missing encryption capability (404/405) differs from network/malformed-data failures and must not cause silent downgrade on those failures.

A check-in is a side effect. Query eligibility first; after success or confirmed 409 query again. Do not repeat POST on timeout, network error or uncertain result. Status queries may perform a single supported credential refresh/retry. Batch continues after individual errors and retains per-account results without changing the selected input account.

## 4. Validation and error matrix

| Condition | Required behavior |
| --- | --- |
| Invalid/missing Token | Reject before upstream request |
| Access Token only | Query/check-in works; renewal requires separate refresh_token |
| Invalid import/version/provider/duplicate within file | Reject entire import; storage unchanged |
| Same ID, different site/provider | Separate accounts and sessions |
| Storage unavailable/corrupt | Explicit storage error; manual Token operations remain usable |
| Incomplete login challenge | 428/challenge; no saved verified identity |
| Password encryption required | Web Crypto hybrid v2; no plaintext upstream fallback |
| Turnstile response consumed | Clear immediately; do not reuse for check-in after login |
| Passkey-only verification | State original-site requirement explicitly |
| Ambiguous check-in failure | Do not replay POST; ask user to query status |
| Unavailable upstream time | Render missing value; do not infer server timezone/reset |

## 5. Good / base / bad cases

- Good: two sites each return user ID 7; both accounts persist and a batch signs each with its own session.
- Base: a legacy v1 token account migrates without changing its identity/credentials and still queries via the original route.
- Bad: an import replaces storage before validating its final row; an invalid row must instead reject all rows.

## 6. Required hosted tests

Run on GitHub-hosted Ubuntu and Windows only. Assert original frontend cases survive, whole-import atomicity, version migration backup, duplicate policies, session isolation, challenge continuation, crypto envelope shape, refreshed identity checks, cross-page rotation conflict, busy controls and one-POST-only timeout behavior. Mock upstream and browser surfaces; real credentials never appear in tests. Package all runtime Python and static JS modules.

## 7. Wrong versus correct

Wrong: catch a failed check-in, refresh credentials and submit it again.
Correct: report uncertain result and query status first; retry GET only under the documented single-refresh rule.

Wrong: key accounts by numeric ID alone or copy an upstream success:true challenge into saved users.
Correct: key by provider/site/verified ID and save only after an authenticated status supplies that ID.

