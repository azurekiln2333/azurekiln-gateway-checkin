# Account verification boundaries

## 1. Scope / trigger

Account save, login, refresh, check-in and unsaved continuation share one operation
context. These rules prevent nested-lock deadlocks, unreachable pending challenges
and replay of a spent human-verification answer.

## 2. Signatures

- `Engine.verify(id, { turnstile?, code? })` acquires `exclusive(id)`.
- `Engine.verifyUnlocked(id, { turnstile?, code? })` is only for a caller already
  holding that account lock (the account-save route).
- `Engine.context(account, { ephemeral: true })` keeps pending authentication local
  to that context, not in the saved-account `Engine.pending` map.
- `EphemeralSessions.run(binding, create, work)` serializes unsaved continuation;
  `work(value, { discard })` discards a completed one-off check-in.

## 3. Contracts

The sole public answer is optional body `turnstile`. The sole adapter input is
`ctx.creds.turnstile`; do not introduce `turnstileLogin` or an adapter options
field. Register transient input through `ctx.rememberSecrets` and clear it in
`finally`, before persistence. Adapter owners consume it at each protected POST;
login and check-in require different fresh answers.

Use `code` with the existing manual-login meaning, including recovery codes.
Pending challenges survive a wrong-code retry until their own expiration, and
clear after successful login. Unsaved sessions last at most five minutes, have
64 slots, bind to caller + gateway + normalized site + original credentials, and
never call Store.save, Store.record or expose upstream credential material.

## 4. Validation / error matrix

| Condition | Result |
| --- | --- |
| Invalid route `turnstile` or `code` | 400 before account creation/upstream work |
| Valid saved verification | Account lock covers the complete operation |
| Wrong code, live challenge | Attention; challenge remains available |
| Unsaved context capacity exhausted | 503 `EPHEMERAL_CAPACITY` |
| Unsaved challenge expired | New context; no reuse of old flow |
| No upstream reset/timezone | Do not invent panel-midnight reset facts |

## 5. Good / base / bad cases

- Good: hold the save lock and call `verifyUnlocked`; release once on every exit.
- Base: ordinary `verify` waits for an already-running refresh on that account.
- Bad: call `verify` inside `exclusive(id)` and await its second acquisition.
- Good: retain successful unsaved login, ask for a fresh check-in answer, then
  discard the context after the check-in completes.
- Bad: send the same answer twice or restart password login on every continuation.

## 6. Tests required

`test/parity-context.test.js` checks single-field context, success/attention cleanup,
public verify serialization and already-held-lock verification. Route/adapter
integration must additionally assert distinct single-use answers, browser isolation,
wrong-code retries and zero account/activity/state writes for unsaved operations.
Run all executable checks on GitHub-hosted Actions, never locally.

## 7. Wrong vs correct

```js
// Wrong: nested acquisition; duplicate input source.
await engine.exclusive(id, () => engine.verify(id));
await adapter.login(ctx, { turnstile });

// Correct: route owns the lock; adapter reads only the context.
await engine.exclusive(id, () => engine.verifyUnlocked(id, { turnstile, code }));
await adapter.login(ctx, { code });
```

R02 secret collection, HTTP capture, durable checkpoint errors and sessionId
sealing remain base-owner integration work; parity consumes those shared methods,
it does not replace the base secret boundary.
