# Shared operation context contract

Agreed on 2026-12-08 during the authorized takeover. This is the implementation target, not a claim that all branches already implement it.

## Owners and signatures

- p2 owns the base Engine/HTTP/Store implementation.
- p3 owns transient human-verification route/engine/UI wiring.
- p5 owns adapter consumption and adapter-internal authentication checkpoints.
- p4 consumes the integrated engine/store contract for notifications.

Existing ctx.note(kind, ok, message) keeps its meaning and appends a note.
Optional adapter-facing methods:
- ctx.safeMessage(message): a message with this operation's known secret values masked.
- ctx.rememberSecrets(...values): accumulate secret values for the operation; replacing store/session state does not discard earlier values.
- await ctx.checkpoint(): seal the current session and notes, await Store.save, and propagate any persistence rejection.

## Secret coverage

Accumulate starting account secrets, all cookie values, pending authentication tokens, one-time codes and Turnstile input, authentication headers and sensitive request JSON fields, each rotated token and Set-Cookie value. Capture secrets before any shortening/formatting can lose their identity. API error messages, public account state, batch results, history, activity and logs must not echo these values.

The scope is the current operation, avoiding an unbounded global secret registry. Preserve useful non-secret diagnostics. Synthetic regression values must include short strings and non-ASCII passwords.

## Persistence timing

The engine awaits a checkpoint after a successful adapter login/refresh returns and before another upstream request. An adapter that calls login internally, including login-as-check-in, awaits ctx.checkpoint?.() after adopting that result and before further self/status calls. If authentication itself contains another request after credential rotation, checkpoint before that request too.

Checkpoint errors must not be swallowed and followed by a check-in request. A later finally save is not the sole persistence boundary.

The checkpoint persists only when store.account(account.id) === account. A temporary account has no durable identity, so its checkpoint must not call Store.save or add activity. Ordinary verify(id) acquires the account lock; callers already holding engine.exclusive(id) use verifyUnlocked(id) to avoid nested acquisition.

## Turnstile

The shared input is ctx.creds.turnstile, set only for one operation from the optional route-body turnstile string. It is never copied into durable secrets or public views. An earlier coordination message used the top-level shorthand; the actual parity contract establishes ctx.creds.turnstile.

New API appends the encoded result to the appropriate login/check-in request. A token-authenticated check-in may still require Turnstile, so token mode must not categorically reject this input. GatewayError attention metadata uses needTurnstile:true and turnstileKind:'login'|'checkin' to select the manual action.

Read the parity task design for validation/UI details. Tests must cover both password and token authentication where the site requires a challenge.

Each verification answer is consumed by only one upstream request. Login and check-in can require two independent answers. Do not model a single answer as reusable in tests.

## Approved temporary-session continuation

On 2026-12-08 the user explicitly approved replacing request-end session disposal with bounded, five-minute, process-memory continuation for preview and checkin-once. This preserves the old unsaved-account 2FA and separate login/check-in Turnstile flows. The endpoints retain the single optional turnstile field and may accept code with the existing manual-login meaning.

Bind a temporary context to the authenticated caller (or a browser-specific temporary cookie), normalized site and original credential values. Do not key only by remote IP. Exclude transient code/turnstile from the reusable binding. Serialize operations for the same context and expire/evict bounded idle contexts; do not evict an active operation and start a competing login with its credentials.

Keep pending verification within the temporary context, not Engine.pending under random account IDs. Never write temporary accounts, credentials or notes to Store/state/activity and never return upstream access/refresh tokens, cookies or flow tokens. Clear consumed verification inputs after each call, discard the context after the one-off check-in completes, and clear it on expiration. Wrong-code retries may retain an unexpired upstream pending challenge.

The new module server/ephemeral-sessions.js is owned by the native reviewer while p3 owns route/UI integration. Its proposed internal interface is EphemeralSessions.run(binding, create, work), with work(value, {discard}), and close(). This is an internal coordination contract, not a new public API.

## Required integrated checks

1. A rotated token is durably visible while the next synthetic upstream request remains blocked.
2. A failed checkpoint prevents dependent requests and reaches the caller as a failure.
3. An old token and one-time code echoed after rotation never appear in output or stored history.
4. Adapter-internal fresh login calls the optional checkpoint before its next request.
5. One-time Turnstile passes through the intended operation without persistence or output echo.

