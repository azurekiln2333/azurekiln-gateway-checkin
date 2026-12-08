# Inline OTP continuation retrospective

## 1. Root cause category

**Cross-layer contract / coverage gap.** Newly issued challenges were originally
stored only on the no-code branch. An explicit code or saved TOTP took an inline
factor POST with no registered continuation, so the first rejection forced a new
password login instead of reusing its unexpired flow/temp token.

## 2. Why the earlier fixes were incomplete

1. Direct one-shot tests proved that New API did not reuse A, but their factor
   response succeeded without B. Already-pending fixtures did not exercise the
   password → initial inline factor → rejection boundary. A07/A08 test-first
   cases now require genuine rejection and reuse the actual issued challenge.
2. Saving every inline challenge correctly exposed an older context assumption:
   `clearPending?.()` silently does nothing under the pre-parity Engine, whose
   only API is destructive `takePending()`. That spent record was then reused by
   an intended automatic password login. Hosted `3216f11` reported the original
   re-login count `1 !== 2`; changing the expectation would hide a product bug.
3. The compatibility fix now clears after successful `adopt` with the explicit
   hook, falling back to the old destructive read only when the hook is absent.
   It does not move or clear the parity context on rejected factors.

## 3. Prevention mechanisms

| Priority | Mechanism | Evidence |
| --- | --- | --- |
| P0 | Initial password-to-inline rejection tests, not only pre-seeded pending | New API flow/legacy × manual/TOTP plus two Sub2API initial-inline cases. |
| P0 | Real missing-B/invalid-OTP rejection before successful retry | Same issued token/cookie/expiry, password login count one, no manual code retained. |
| P0 | Test both existing context shapes | Three destructive-context success cases and non-consuming+explicit-clear rejection/retry cases. |
| P0 | Preserve original integrated regressions | Sub2API automatic re-login and Alice/Bob identity-mark assertions unchanged. |
| P1 | Record executable contract and CI reference semantics | Backend adapter spec; exact push versus PR merge-ref matrix in verification.md. |

## 4. Systematic expansion

The same success cleanup applies to New API flow/legacy and Sub2API; all three
are covered. Shared hooks remain optional for direct contexts, and p3's explicit
clear plus non-consuming expiration contract stays authoritative after parity
integration. No new context flag/options input or Engine workaround was added.
A passing PR merge-ref must not be reported as a passing raw branch push: at
`bb7b216`, only the merge-ref includes p2's R05 repair.

## 5. Knowledge capture

The seven-section `.trellis/spec/backend/adapter-verification.md` records initial
registration, current-code retries, success-only clear/fallback, complete reason
masking and the public-sitekey/real-browser boundary. Test-first and fixed SHAs,
both OS counts and actual checkout merge-ref are in `verification.md`. This web
repository has no Trellis template-source mirror to update. All executable
checks ran on hosted Actions; no live operation was repeated.
