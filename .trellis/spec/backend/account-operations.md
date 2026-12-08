# Account operation and persistence contracts

## 1. Scope and trigger

Apply this contract when changing account routes, Engine operations, adapter authentication or Store writes. A refreshed token can invalidate its predecessor immediately, so a successful HTTP response is insufficient until the new credential has been saved. Account edits and ongoing operations must share the same serialization boundary.

Source anchors: server/store.js Store.save; server/engine.js exclusive, context, ensure, verify and verifyUnlocked; server/index.js applyAccountInput and PUT /api/accounts/:id. The base regression suite is test/base-review.test.js. Feature branches must preserve these contracts when merging their extra routes and adapter flows.

## 2. Signatures

- Store.save(): Promise<void> snapshots current state, serializes atomic file replacement, and rejects the caller on failure.
- Engine.exclusive(accountId, work): Promise<T> serializes work for one account.
- Engine.verify(accountId) acquires the account lock and delegates verification.
- Engine.verifyUnlocked(accountId) performs verification for a caller that already holds the lock.
- await ctx.checkpoint() persists the current credentials and notes before a dependent upstream request.
- Engine.authed(ctx, adapter, call, { code?, retryAuth? }) ensures before the first callback. Its default authenticated-read retry remains enabled; saved and unsaved check-in callbacks pass retryAuth:false.
- POST /api/accounts creates an account; PUT /api/accounts/:id validates an edit and serializes mutation with other account operations.

## 3. Contracts

- The storage location is DATA_DIR/state.json. Secrets are sealed through the existing SecretBox/Store interfaces before entering the JSON snapshot.
- save() returns the individual write promise. Recover its internal queue for later writes without turning the failed caller's result into success.
- A write failure has code STORE_WRITE_FAILED and a bounded diagnostic. Never print raw credential-bearing state or a complete upstream response to explain it.
- After adapter.login/refresh adopts credentials, await checkpoint before identify, status or check-in can use them. An adapter that authenticates internally has the same responsibility.
- Checkpoint failure propagates through authentication fallback paths; it cannot be treated as an upstream authentication failure or ignored because an older session exists.
- An auth error from a check-in callback propagates before clearAccess or forced renewal. The callback can include PoW challenge acquisition and a protected POST; neither is replayable in the same operation. Initial ensure/renewal/checkpoint still runs normally. A new explicit user operation may obtain a new challenge; an ambiguous POST can only be confirmed with status, never another POST.
- Checkpoint writes only when store.account(account.id) === account. Temporary accounts must not call Store.save or add durable activity.
- Validate the complete edit before changing the live account. A rejected token or schedule update leaves both memory and disk unchanged.
- Acquire exclusive before reading the account snapshot used by an edit. Preserve the live object's identity for concurrent consumers. Do not nest verify() inside the same exclusive lock; use verifyUnlocked().
- Explicit token reveal uses POST /api/accounts/:id/reveal-token with only accessToken or refreshToken. Keep authentication, Origin checking and no-store; resolve the current account and read only that field inside exclusive. Reveal performs no upstream request, save or activity write. Ordinary state remains redacted. The UI keeps revealed display separate from submitted edits so a stale display cannot overwrite rotated credentials.
- Batch and scheduled check-ins suppress upstream work after a successful status/read or check-in confirms completion for the same account/site binding, including its current verified identity. A real nextResetAt expires this suppression; without it, the configured scheduling day of the confirmation defines the background-only suppression window. Do not fabricate upstream reset/period metadata or extend the window on a skip. Reject future/invalid confirmation times and changed identities/sites. Explicit manual queries/check-ins retain their upstream behavior. Batch waits three seconds only between actual attempts, with no pause for skipped accounts or after the last attempt. A skipped scheduled outcome still captures its daily record before the existing save and enqueues only after that save succeeds; no invented check-in timeline entry.

## 4. Validation and error matrix

| Trigger | Required result |
| --- | --- |
| Atomic write fails | save rejects with STORE_WRITE_FAILED; the API cannot claim durable success |
| A later write becomes possible | The queue recovers and the next save persists current state |
| Rotation succeeds, next request is blocked | A fresh Store instance already reads the rotated credentials |
| Rotation checkpoint fails | No dependent upstream status/check-in request is sent |
| PUT races an earlier status operation | The edit executes under the account lock and remains the final stored value |
| Invalid token clearing or schedule | HTTP 400, with live and persisted account unchanged |
| Temporary account checkpoint | No state file, account, history or activity mutation |

## 5. Good, base and bad cases

- Good: refresh r0 to r1, await checkpoint, then query status; a restart during status can use r1.
- Base: ordinary status reads remain serialized and their final state is saved before returning.
- Bad: refresh to r1, run several upstream requests, and rely only on an outer finally save. A stop during those requests loses the usable refresh chain.

## 6. Required tests

Run checks only on GitHub-hosted Actions. R03 verifies rejection, unchanged disk and queue recovery; R04 blocks an earlier upstream read while editing credentials; R06 opens a fresh Store while the next upstream read is blocked and separately proves a failed checkpoint prevents that read; R07 compares complete live and durable state before and after rejected edits.

Integration tests must also cover authentication inside an adapter and temporary contexts. `test/checkin-auth-replay.test.js` follows real HTTP routes → Engine → New API adapter → challenge/worker/POST: saved and ephemeral challenge401/proof-POST401 cannot force login or repeat, while explicit next operations obtain a fresh challenge, ordinary status/identity GET401 still renews/retries, and initial ensure checkpoints rotated credentials before its first callback. Account import/replacement must obey the same locking rules as PUT. Keep the original success-path tests green alongside regression tests.

## 7. Wrong and correct

Wrong: assign the internal queue to write.catch(log) and return that swallowed promise; report success to the route even though disk replacement failed.

Correct:

```js
const write = this.writing.then(writeSnapshot);
this.writing = write.catch(() => {});
return write;
```

Wrong: hold exclusive(id) and call verify(id), which waits for the lock held by its own caller.

Correct: use verifyUnlocked(id) within the already-held lock, and leave verify(id) as the public locking entry point.
