# Account verification boundaries

## 1. Scope / trigger

Account save, login, refresh, check-in and unsaved continuation share one operation
context. These rules prevent nested-lock deadlocks, unreachable pending challenges
and replay of a spent human-verification answer.

## 2. Signatures

- `Engine.verify(id, { turnstile?, code? })` acquires `exclusive(id)`.
- `Engine.verifyUnlocked(id, { turnstile?, code?, telegramAuth?, telegramRaw? })` is only for a caller already
  holding that account lock (the account-save route). `telegramAuth` is a one-shot
  parsed Sub2API Telegram callback: register `telegramSecrets(raw, parsed)` through
  `ctx.rememberSecrets`, clear `ctx.creds.telegram = null` in `finally` before persistence,
  and reject it (HTTP 400) on New API, password mode, manual token combination, `verify:false`,
  unsaved preview/check-in-once and import.
- `Engine.context(account, { ephemeral: true })` keeps pending authentication local
  to that context, not in the saved-account `Engine.pending` map.
- `EphemeralSessions.run(binding, create, work)` serializes unsaved continuation;
  `work(value, { discard })` discards a completed one-off check-in.

## 3. Contracts

The shared browser request is exactly nine primitive fields:
`{version,panelOrigin,pageNonce,requestNonce,accountId,action,kind,siteOrigin,siteKey}`.
The protocol normalizer owns the allowlist: `kind:checkin` is permitted only on
`https://runanytime.hxi.me` for original action `checkin` or `checkin-once`.
Xingchi check-in and unrelated actions remain `CHECKIN_FAIL_CLOSED`; the frontend
controller must not retain a second blanket rejection of all non-login kinds.
The controller also requires exact event source/origin and every request field,
fresh page/request nonce binding, one pending operation and a 120-second absolute
TTL. Tokens never enter request DOM, observable state, storage, URLs or logs.
Consume/remove metadata, timers and listeners before resuming exactly once.

MV3 injection functions are serialized without module closures. Compare parsed
panel metadata and injected arguments by the fixed own-key set and strict
primitive values, rejecting extra/missing/changed fields. Chrome may reorder
object keys while serializing `scripting.executeScript.args`; JSON object string
order is not an identity contract. Two trusted toolbar approvals bind exact
browser-supplied panel/upstream documents; only the owned callback may return a
result. Permissions stay `activeTab` and `scripting`, with no host permissions.

Firefox 128+ MV3 keeps `manifest.json` as the unchanged Chrome contract and adds
`manifest.firefox.json` (`background.scripts` + `type: module`, no
`service_worker`/`minimum_chrome_version`, `browser_specific_settings.gecko`
id `gateway-checkin-verification@azurekiln.local`, `strict_min_version 128.0`,
same two permissions). Because Firefox exposes no native `documentId` on
`executeScript` results or `port.sender`, `readPanelRequest`/`readDocument`
generate one per-document ISOLATED-world `globalThis.__gcDocId` (`docId` in the
result, reset on reload), the worker tags it `ff:<docId>` for the broker, targets
`{ tabId, frameIds: [0] }`, passes `expectedDocId` only to `connectPanel`
(port name `gc-verification-panel:<requestNonce>:<docId>`, returned as
`{ url, docId }`; without `expectedDocId` the Chrome `{ url }` contract and port
name are byte-identical), and re-verifies with `readDocument` immediately before
`runOwnedWidget`/approve("upstream") and `cancelOwnedWidget`. Missing/blank/mismatched
`docId`, a wrong or forged port name, a changed frame/tab/url, or a same-origin
reload all fail closed. `scripts/build-firefox-extension.mjs` copies
`browser-extension/` and writes `manifest.firefox.json` as `manifest.json`; no
signing material or host permission is added.

Default browser timers retain the global receiver: wrap calls as
`(...args) => globalThis.setTimeout(...args)` and likewise for clearTimeout.
Storing a native timer as a controller method then calling it gives the browser
the wrong receiver. Keep injected timer functions unchanged. Include default-path
regressions with receiver-sensitive global timer substitutes for approval,
completion and cancellation; do not rely only on arrow-function timer mocks.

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
| Runanytime check-in/checkin-once asks for kind:checkin | Fresh bound widget request; retain original login session/action |
| Xingchi or unrelated action asks for kind:checkin | CHECKIN_FAIL_CLOSED, no request DOM or POST |
| Equivalent serialized injection with reordered own keys | Connect once; key insertion order is not identity |
| Extra/missing/changed request field or wrong source/origin/nonce | No connection/result/continuation |
| Cancelled/spent B arrives during new C | Ignore; no panel/upstream write, original operation remains C |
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
- Good: after login consumes A, the actual check-in response asks for B; only a
  fresh matching B resumes, using the same cookie/user session and a new proof.
- Base: an existing saved/manual answer entry remains available beside the dialog.
- Bad: label a synthetic returned answer as real Cloudflare or cross-IP acceptance.

## 6. Tests required

`test/parity-context.test.js` checks single-field context, success/attention cleanup,
public verify serialization and already-held-lock verification. Route/adapter
integration must additionally assert distinct single-use answers, browser isolation,
wrong-code retries and zero account/activity/state writes for unsaved operations.
`test/browser-extension-protocol.test.js` and controller tests keep the narrow
Runanytime kind/action/origin gate and exact schema/source/nonce/TTL/one-use rules.
`test/browser-extension-bridges.test.js` invokes the serialized bridge with
Chrome-style reordered arguments, plus every changed/missing field and cleanup.
`test/browser-extension-firefox.test.js` checks the Firefox manifest contract,
the serialized `connectPanel.toString()` path, a Firefox emulation rejecting
`documentIds` with no `documentId` in results/senders (two approvals, reloads,
forged ports/docIds/cross-tab senders) and the build script output directory.
`e2e/runanytime-checkin.spec.js` has five real built-panel/HTTP/Engine/adapter/
bounded-proof-worker scenarios. Install the POST observer before the first UI
click; assert complete path/body traces including the initial no-answer request,
actual needTurnstile/kind responses, exact DOM binding, loginAttempts `[null,A]`,
zero refresh/relogin, fresh challenge per at-most-once proof POST and independent
WebCrypto verification. Open Detail through its real h3 and continuation button,
not a nonexistent named button or a status-watcher side effect. Wrap and call the
real Store.save, asserting zero calls and unchanged live/disk state for one-offs.
Retain cancel-B/retry-C and A/B replay assertions. Keep the original 14-case panel
suite unchanged; installed-MV3 two-approval and live user acceptance are separate.
Run all executable checks on GitHub-hosted Actions, never locally.

The installed-extension fixture must prove its synthetic document was served:
require a successful response with the fixed fixture header, exactly one matched
and fulfilled document request, the HTML marker and script-ready flag, and zero
owned renders before the second trusted approval. An extension-created window's
initial navigation can precede Playwright interception. After its actual Page is
attached, install the fixture with one exact same-origin `/login` navigation;
keep DNS/network fail-closed guards and bind the subsequent approval to the new
browser document ID. Never inject fallback globals or retry navigation until it
passes. This exercises the real two-approval IPC path, not initial-navigation
interception or live Cloudflare acceptance.

## 7. Wrong vs correct

```js
// Wrong: nested acquisition; duplicate input source.
await engine.exclusive(id, () => engine.verify(id));
await adapter.login(ctx, { turnstile });

// Correct: route owns the lock; adapter reads only the context.
await engine.exclusive(id, () => engine.verifyUnlocked(id, { turnstile, code }));
await adapter.login(ctx, { code });
```

Wrong: compare `JSON.stringify(parsedNode) === JSON.stringify(injectedRequest)`;
equal primitive fields can have different insertion order after Chrome injection.

Correct: require the fixed nine own keys, equal own-key counts and strict
primitive equality for each key. Exercise `connectPanel.toString()` as Chrome
does, not an imported closure that omits the serialization boundary.

R02 secret collection, HTTP capture, durable checkpoint errors and sessionId
sealing are supplied by the integrated base boundary; parity consumes those
shared methods and must not replace or bypass them.
