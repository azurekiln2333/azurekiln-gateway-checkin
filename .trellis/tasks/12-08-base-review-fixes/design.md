# Base repair design

## Boundary

Behavior-owning modules: server/index.js, server/http.js, server/store.js, server/engine.js, server/scheduler.js, necessary test files and docs/api.md. Coordinate any narrowly required adapter error-sanitization edits with p5 first.

## Approach

- Use resolved relative-path containment, including encoded separators and platform differences.
- Redact known request/session secrets before errors reach API, persisted activity/history or logs. Keep actionable non-secret diagnostics; long-token heuristics are insufficient.
- Preserve a recoverable serialized save queue while returning each write failure. Audit fire-and-forget callers so API success reflects persistence.
- Stage/validate account edits before committing under the operation serialization boundary. Avoid nested acquisition of the same engine lock.
- Treat credential replacement as an identity boundary: invalidate stale dependent session/refresh state while preserving unchanged-credential edits.
- Await a durable checkpoint after login/refresh rotation, before subsequent upstream reads; an outer finally save alone is insufficient.
- Reschedule only schedule-affecting edits. Advance the logical date before the next successful-run jitter draw. Use deterministic clock/random tests for DST and retries.
- Validate supported own gateway keys and unexpired pending challenges.

## Compatibility

No storage version change is expected. Existing encrypted state remains readable. Parity and notifications also edit routes/engine/store; preserve their additions during integration. Separate commits allow reviewed reversions without deleting other work.

