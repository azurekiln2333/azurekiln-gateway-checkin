import { test } from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { setImmediate as immediate } from "node:timers/promises";
import {
  hasLeadingZeroBits, POW_LIMITS, PowError, solvePow,
} from "../server/pow.js";

// All executable work in this file belongs to GitHub-hosted Actions.
// This independent oracle uses WebCrypto and a bit-string predicate, not the
// solver's native hash/predicate implementation.
async function referenceDigest(prefix, counter) {
  const nonce = counter.toString(16).padStart(8, "0");
  return new Uint8Array(await webcrypto.subtle.digest(
    "SHA-256", new TextEncoder().encode(prefix + nonce),
  ));
}

function referenceAccepts(bytes, bits) {
  const binary = Array.from(bytes, (value) => value.toString(2).padStart(8, "0"))
    .join("");
  return binary.startsWith("0".repeat(bits));
}

async function referenceSolution(prefix, difficulty, limit = 65536) {
  for (let counter = 0; counter < limit; counter += 1) {
    if (referenceAccepts(await referenceDigest(prefix, counter), difficulty)) {
      return {
        nonce: counter.toString(16).padStart(8, "0"),
        attempts: counter + 1,
      };
    }
  }
  throw new Error("Synthetic hosted reference vector exceeded its test bound");
}

test("leading-zero predicate agrees with standard SHA-256 known digests", () => {
  // SHA-256("abc"): first bit is 1.
  const abc = Buffer.from(
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    "hex",
  );
  assert.equal(hasLeadingZeroBits(abc, 0), true);
  assert.equal(hasLeadingZeroBits(abc, 1), false);

  // SHA-256("hello"): 0x2c starts 00101100, exactly two leading zero bits.
  const hello = Buffer.from(
    "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824",
    "hex",
  );
  assert.equal(hasLeadingZeroBits(hello, 2), true);
  assert.equal(hasLeadingZeroBits(hello, 3), false);
});

test("leading-zero predicate handles whole bytes and high-bit remainder masks", () => {
  for (const leading of [0, 1, 7, 8, 9, 15, 16, 23, 24, 30, 255]) {
    const bytes = new Uint8Array(32);
    bytes[Math.floor(leading / 8)] = 0x80 >> (leading % 8);
    assert.equal(hasLeadingZeroBits(bytes, leading), true);
    assert.equal(hasLeadingZeroBits(bytes, leading + 1), false);
  }
  assert.equal(hasLeadingZeroBits(new Uint8Array(32), 256), true);
});

test("invalid digest predicates reject rather than reading outside SHA-256", () => {
  for (const bytes of [null, [], new Uint8Array(31), new Uint8Array(33)]) {
    assert.throws(() => hasLeadingZeroBits(bytes, 1), { code: "POW_INVALID" });
  }
  for (const bits of [-1, 257, 1.5, NaN, "8"]) {
    assert.throws(
      () => hasLeadingZeroBits(new Uint8Array(32), bits),
      { code: "POW_INVALID" },
    );
  }
});

test("counter starts at zero and returns the exact eight-character lowercase nonce", async () => {
  assert.deepEqual(
    await solvePow({ prefix: "synthetic-prefix:", difficulty: 0 }),
    { nonce: "00000000", attempts: 1 },
  );
});

for (const prefix of ["synthetic-kat:", " synthetic-雪-prefix:\n"]) {
  test(`solver matches an independently generated hosted known answer ${JSON.stringify(prefix)}`, async () => {
    const difficulty = 8;
    const expected = await referenceSolution(prefix, difficulty);
    const actual = await solvePow(
      { prefix, difficulty },
      { maxAttempts: 65536, timeoutMs: POW_LIMITS.maxTimeoutMs },
    );
    assert.deepEqual(actual, expected);
    assert.match(actual.nonce, /^[0-9a-f]{8}$/);
    const digest = await referenceDigest(prefix, actual.attempts - 1);
    assert.equal(referenceAccepts(digest, difficulty), true);
  });
}

test("attempt exhaustion is deterministic and does not return a guessed nonce", async () => {
  let prefix = "";
  for (let index = 0; index < 64; index += 1) {
    const candidate = `synthetic-exhaustion-${index}:`;
    if (!referenceAccepts(await referenceDigest(candidate, 0), 8)) {
      prefix = candidate;
      break;
    }
  }
  assert.ok(prefix, "hosted oracle must select a failing initial nonce");
  await assert.rejects(
    solvePow({ prefix, difficulty: 8 }, { maxAttempts: 1 }),
    { code: "POW_EXHAUSTED" },
  );
});

test("untrusted challenge parameters are bounded before worker allocation", async () => {
  const invalid = [
    null, [], {},
    { prefix: "", difficulty: 1 },
    { prefix: {}, difficulty: 1 },
    { prefix: "x".repeat(POW_LIMITS.prefixBytes + 1), difficulty: 1 },
    { prefix: "雪".repeat(POW_LIMITS.prefixBytes), difficulty: 1 },
    { prefix: "p", difficulty: -1 },
    { prefix: "p", difficulty: POW_LIMITS.difficulty + 1 },
    { prefix: "p", difficulty: 1.5 },
    { prefix: "p", difficulty: "8" },
  ];
  for (const challenge of invalid) {
    await assert.rejects(solvePow(challenge), { code: "POW_INVALID" });
  }
});

test("caller resource options cannot exceed implementation ceilings", async () => {
  const challenge = { prefix: "synthetic-bounds:", difficulty: 0 };
  for (const options of [
    null, [],
    { maxAttempts: 0 },
    { maxAttempts: POW_LIMITS.maxAttempts + 1 },
    { maxAttempts: 1.5 },
    { timeoutMs: 0 },
    { timeoutMs: POW_LIMITS.maxTimeoutMs + 1 },
    { deadlineMs: Infinity },
    { signal: {} },
  ]) {
    await assert.rejects(solvePow(challenge, options), { code: "POW_INVALID" });
  }
});

test("an expired absolute deadline rejects before doing work", async () => {
  await assert.rejects(
    solvePow(
      { prefix: "synthetic-expired:", difficulty: 0 },
      { deadlineMs: Date.now() - 1 },
    ),
    { code: "POW_TIMEOUT" },
  );
});

test("the original absolute deadline rejects a proof after the parent clock advances", async (t) => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const operation = solvePow({ prefix: "synthetic-clock-advance:", difficulty: 0 }, { deadlineMs: now + 5000 });
  now += 5001;
  await assert.rejects(operation, { code: "POW_TIMEOUT" });
});

test("pre-aborted input never echoes the caller's cancellation reason", async () => {
  const controller = new AbortController();
  controller.abort(new Error("synthetic-private-cancellation-reason"));
  await assert.rejects(
    solvePow(
      { prefix: "synthetic-abort:", difficulty: 0 },
      { signal: controller.signal },
    ),
    (error) => {
      assert.ok(error instanceof PowError);
      assert.equal(error.code, "POW_ABORTED");
      assert.doesNotMatch(error.message, /synthetic-private/);
      return true;
    },
  );
});

test("real calculation leaves the server event loop responsive and supports cancellation", async () => {
  const controller = new AbortController();
  let settled = false;
  const operation = solvePow(
    { prefix: "synthetic-event-loop:", difficulty: POW_LIMITS.difficulty },
    {
      maxAttempts: POW_LIMITS.maxAttempts,
      timeoutMs: POW_LIMITS.maxTimeoutMs,
      signal: controller.signal,
    },
  );
  operation.then(() => { settled = true; }, () => { settled = true; });

  await immediate();
  assert.equal(settled, false, "calculation must not complete by blocking the caller");
  controller.abort(new Error("synthetic-sensitive-reason"));
  await assert.rejects(operation, { code: "POW_ABORTED" });

  // Cancellation resolves only after termination and releases the capacity slot.
  assert.deepEqual(
    await solvePow({ prefix: "synthetic-after-abort:", difficulty: 0 }),
    { nonce: "00000000", attempts: 1 },
  );
});

test("real worker startup/calculation is included in the time budget", async () => {
  await assert.rejects(
    solvePow(
      { prefix: "synthetic-time-limit:", difficulty: POW_LIMITS.difficulty },
      { timeoutMs: 1, maxAttempts: POW_LIMITS.maxAttempts },
    ),
    { code: "POW_TIMEOUT" },
  );
  await solvePow({ prefix: "synthetic-after-timeout:", difficulty: 0 });
});

test("concurrency is capped without an unbounded queue and recovers after cancellation", async () => {
  const controllers = Array.from(
    { length: POW_LIMITS.concurrentWorkers },
    () => new AbortController(),
  );
  const operations = controllers.map((controller, index) => solvePow(
    { prefix: `synthetic-capacity-${index}:`, difficulty: POW_LIMITS.difficulty },
    {
      signal: controller.signal,
      timeoutMs: POW_LIMITS.maxTimeoutMs,
      maxAttempts: POW_LIMITS.maxAttempts,
    },
  ));

  // Attach handlers immediately; cancellation must not create unhandled rejections.
  const outcomes = Promise.allSettled(operations);
  try {
    await assert.rejects(
      solvePow({ prefix: "synthetic-over-capacity:", difficulty: 0 }),
      { code: "POW_BUSY" },
    );
  } finally {
    for (const controller of controllers) controller.abort();
  }

  for (const result of await outcomes) {
    assert.equal(result.status, "rejected");
    assert.equal(result.reason.code, "POW_ABORTED");
  }
  await solvePow({ prefix: "synthetic-capacity-recovered:", difficulty: 0 });
});
