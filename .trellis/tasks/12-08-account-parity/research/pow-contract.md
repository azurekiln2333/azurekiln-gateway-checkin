# Runanytime PoW: inspected protocol and bounded solver

## Source evidence

Anonymous static source:
https://runanytime.hxi.me/static/js/async/6051.4a9b51ae05.js

Retained outside Git:
E:/MyNewProjects/Temp/azurekiln-gateway-checkin-sites-20261208-research/runanytime/public_6051.4a9b51ae05.js

HTTP 200 on the first anonymous GET; response Date:
2026-12-08 10:59:24 GMT.

SHA-256:
993e41a7cb619c748630a7295074b64cb2712aa122a5f89f236858846a5be160

The 836-character worker was read as text, not executed.

## Exact algorithm

- Counter starts at zero and the upstream worker permits counters through
  0xffffffff inclusive.
- nonce = counter.toString(16).padStart(8, "0").
- Hash input is TextEncoder(prefix + nonce), without a delimiter or trimming.
- Digest is SHA-256.
- difficulty is the number of leading zero bits:
  every complete leading byte must equal zero; any remainder checks the high
  bits of the next byte.
- Success returns nonce and attempts = counter + 1.
- Progress messages do not renew a challenge.
- The inspected worker contains no challenge-expiration field.

The Node implementation hashes the exact prefix UTF-8 bytes followed by the
ASCII nonce. It does not use decimal nonce, binary uint32 encoding, base64, or
a guessed nonce.

## Observed request flow

The retained main bundle calls:

GET /api/user/pow/challenge?action=checkin

The frontend reads challenge_id, prefix and difficulty and sends prefix and
difficulty to its worker. It appends pow_challenge=challenge_id and
pow_nonce=nonce to the eventual POST /api/user/checkin query.

The original button and Security Check callback can automatically run PoW and
POST. The extension must never invoke either original path. Its owned widget
returns only a fresh Turnstile answer through protected extension IPC.

The public capture reports pow_enabled=true and pow_mode=replace. The inspected
frontend requires PoW for replace and supplement; fallback requires PoW when
Turnstile is not enabled. These are frontend source facts, not independent
verification of the live server's middleware policy.

## Solver interface

solvePow(
  { prefix: string, difficulty: integer },
  {
    maxAttempts?: integer,
    timeoutMs?: integer,
    deadlineMs?: integer,
    signal?: AbortSignal
  }
): Promise<{ nonce: string, attempts: integer }>

This module performs no HTTP request and accepts no credentials, CookieJar,
Turnstile answer or account object.

Limits:
- Prefix: nonempty, at most 1024 UTF-8 bytes, preserved exactly.
- Difficulty: integer 0 through 30. Zero is useful for a protocol boundary test;
  the inspected administration UI advertises a narrower 10–30 setting.
- Default attempt cap: 2^22; hard cap: 2^24.
- Default time budget: 5 seconds; hard cap: 10 seconds.
- At most two workers per server isolate, with no waiting queue.
- Each worker has bounded V8 memory/stack and an empty copied environment.
- Startup counts against the parent deadline.
- Abort, timeout and completion terminate the worker before releasing its slot.
- Calculation runs in worker_threads, not in the server event loop.

deadlineMs is a local/caller deadline in UNIX milliseconds, not an invented
upstream response property. Parent validation fixes one absolute deadline, sends
it unchanged to the worker, and checks both that deadline and a monotonic time
cap before accepting/returning a proof (including worker termination). A parent
clock advance cannot turn an expired proof into success. The adapter must include request elapsed time and
any subsequently proven upstream deadline when choosing this value. No
unverified expires_at or challenge TTL is assumed.

## Fixed failure codes

- POW_INVALID: unsupported parameters or bounds.
- POW_BUSY: bounded worker capacity reached.
- POW_ABORTED: cancellation.
- POW_TIMEOUT: local deadline/budget exhausted.
- POW_EXHAUSTED: attempt cap reached without a proof.
- POW_WORKER_FAILED: startup, execution or result-channel failure.

Errors never echo prefix, raw exceptions, credentials or cancellation reasons.

## Adapter integration gate

server/gateways/newapi.js is not edited in this delivery.

After the authorized baseline merge and adapter-file handoff:
1. Read the real challenge using the retained panel-server upstream session and
   existing bounded requestJson transport. Preserve TLS and origin rules.
2. Validate challenge_id/prefix/difficulty before allocating work; register
   challenge material with the operation secret scope.
3. Compute a real proof within the operation deadline; cancellation or any
   resource failure prevents the check-in POST.
4. Obtain a distinct fresh Turnstile answer when the actual policy requires it.
   The sole answer input remains ctx.creds.turnstile.
5. Capture/remember/clear that answer at the protected POST construction and
   submit the real challenge ID/nonce once.
6. Preserve all A07/A08 pending, cookie, code and success-cleanup contracts.
   Do not log in again merely to obtain a check-in answer.
7. Confirm an ambiguous POST by status, never by replaying the POST or proof.

Synthetic module success is not live acceptance. Challenge lifetime, server
policy and cross-egress IP/session redemption still require actual evidence.

## Validation

test/pow.test.js includes:
- Standard SHA-256 digest and whole-byte/remainder-bit predicate vectors.
- Independent hosted WebCrypto oracle for real synthetic known answers,
  including exact Unicode/whitespace prefix preservation.
- Deterministic attempt exhaustion.
- Invalid input, UTF-8 size and resource-option bounds.
- Pre-abort, real event-loop responsiveness and cancellation.
- Real time-budget enforcement and bounded concurrency/capacity recovery.

All executable validation runs only on GitHub-hosted Actions. No local solver,
test, build, analyzer, dependency installation or live check-in was executed.
Git ownership remains p3.
