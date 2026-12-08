import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
import {
  isMainThread, parentPort, Worker, workerData,
} from "node:worker_threads";

export const POW_LIMITS = Object.freeze({
  prefixBytes: 1024,
  difficulty: 30,
  concurrentWorkers: 2,
  defaultAttempts: 2 ** 22,
  maxAttempts: 2 ** 24,
  defaultTimeoutMs: 5000,
  maxTimeoutMs: 10000,
});

const MESSAGES = Object.freeze({
  POW_INVALID: "Invalid or unsupported proof-of-work parameters",
  POW_BUSY: "Proof-of-work capacity is full",
  POW_ABORTED: "Proof-of-work calculation was cancelled",
  POW_TIMEOUT: "Proof-of-work calculation deadline was reached",
  POW_EXHAUSTED: "Proof-of-work attempt limit was reached",
  POW_WORKER_FAILED: "Proof-of-work worker failed",
});

export class PowError extends Error {
  constructor(code) {
    super(MESSAGES[code] || MESSAGES.POW_WORKER_FAILED);
    this.name = "PowError";
    this.code = Object.hasOwn(MESSAGES, code) ? code : "POW_WORKER_FAILED";
  }
}

let activeWorkers = 0;

function leadingZeroBits(bytes, bits) {
  const whole = Math.floor(bits / 8);
  const remaining = bits % 8;
  for (let index = 0; index < whole; index += 1) {
    if (bytes[index] !== 0) return false;
  }
  return remaining === 0
    || (bytes[whole] & (0xff << (8 - remaining))) === 0;
}

/** SHA-256 predicate, also exposed for protocol-boundary regression tests. */
export function hasLeadingZeroBits(bytes, bits) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength !== 32
      || !Number.isInteger(bits) || bits < 0 || bits > 256) {
    throw new PowError("POW_INVALID");
  }
  return leadingZeroBits(bytes, bits);
}

function validate(challenge, options) {
  if (!challenge || typeof challenge !== "object" || Array.isArray(challenge)
      || !options || typeof options !== "object" || Array.isArray(options)) {
    throw new PowError("POW_INVALID");
  }

  const { prefix, difficulty } = challenge;
  const {
    maxAttempts = POW_LIMITS.defaultAttempts,
    timeoutMs = POW_LIMITS.defaultTimeoutMs,
    deadlineMs,
    signal,
  } = options;

  // Do not trim or normalize the prefix: its exact UTF-8 bytes are hashed.
  if (typeof prefix !== "string" || !prefix
      || prefix.length > POW_LIMITS.prefixBytes
      || Buffer.byteLength(prefix, "utf8") > POW_LIMITS.prefixBytes
      || !Number.isInteger(difficulty)
      || difficulty < 0 || difficulty > POW_LIMITS.difficulty
      || !Number.isSafeInteger(maxAttempts)
      || maxAttempts < 1 || maxAttempts > POW_LIMITS.maxAttempts
      || !Number.isInteger(timeoutMs)
      || timeoutMs < 1 || timeoutMs > POW_LIMITS.maxTimeoutMs
      || (deadlineMs !== undefined && !Number.isSafeInteger(deadlineMs))
      || (signal !== undefined && !(signal instanceof AbortSignal))) {
    throw new PowError("POW_INVALID");
  }

  if (signal?.aborted) throw new PowError("POW_ABORTED");

  const absoluteDeadline = Math.min(Date.now() + timeoutMs, deadlineMs ?? Number.MAX_SAFE_INTEGER);
  const budget = absoluteDeadline - Date.now();
  if (budget <= 0) throw new PowError("POW_TIMEOUT");

  return { prefix, difficulty, maxAttempts, budget, absoluteDeadline, signal };
}

/**
 * Compute only a supplied challenge. No network, credentials or check-in POSTs.
 *
 * deadlineMs is an optional caller-owned absolute UNIX-millisecond deadline.
 * It must not be invented from an unverified upstream expiry field.
 *
 * Resolves only after the worker has stopped, including abort/error paths.
 */
export async function solvePow(challenge, options = {}) {
  const { prefix, difficulty, maxAttempts, budget, absoluteDeadline, signal } =
    validate(challenge, options);

  if (activeWorkers >= POW_LIMITS.concurrentWorkers) {
    throw new PowError("POW_BUSY");
  }

  const started = performance.now();
  const cancellation = new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT);
  const cancelled = new Int32Array(cancellation);
  activeWorkers += 1;

  let worker;
  try {
    worker = new Worker(new URL(import.meta.url), {
      workerData: {
        kind: "gateway-checkin-pow-v1",
        prefix,
        difficulty,
        maxAttempts,
        // A local safety deadline, not a claimed upstream response field.
        deadlineMs: absoluteDeadline,
        cancellation,
      },
      execArgv: [],
      env: {},
      resourceLimits: {
        maxOldGenerationSizeMb: 32,
        maxYoungGenerationSizeMb: 8,
        stackSizeMb: 2,
      },
    });
  } catch {
    activeWorkers -= 1;
    throw new PowError("POW_WORKER_FAILED");
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    let timer;

    const finish = (error, result) => {
      if (settled) return;
      settled = true;
      Atomics.store(cancelled, 0, 1);
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);

      // Keep error/exit handlers installed until termination completes, so an
      // already-queued worker error cannot become an unhandled EventEmitter error.
      void (async () => {
        let failure = error;
        try {
          await worker.terminate();
        } catch {
          failure ||= new PowError("POW_WORKER_FAILED");
        } finally {
          worker.removeListener("message", onMessage);
          worker.removeListener("error", onError);
          worker.removeListener("exit", onExit);
          activeWorkers -= 1;
        }
        if (!failure && (Date.now() >= absoluteDeadline || performance.now() - started >= budget)) failure = new PowError("POW_TIMEOUT");
        if (failure) reject(failure);
        else resolve(result);
      })();
    };

    const onAbort = () => finish(new PowError("POW_ABORTED"));
    const onError = () => finish(new PowError("POW_WORKER_FAILED"));
    const onExit = () => {
      if (!settled) finish(new PowError("POW_WORKER_FAILED"));
    };
    const onMessage = (message) => {
      if (settled) return;
      if (signal?.aborted) return onAbort();
      if (Date.now() >= absoluteDeadline || performance.now() - started >= budget) {
        finish(new PowError("POW_TIMEOUT"));
        return;
      }

      if (message?.error) {
        const code = ["POW_ABORTED", "POW_TIMEOUT", "POW_EXHAUSTED"]
          .includes(message.error) ? message.error : "POW_WORKER_FAILED";
        finish(new PowError(code));
        return;
      }

      const nonce = message?.nonce;
      const attempts = message?.attempts;
      if (typeof nonce !== "string" || !/^[0-9a-f]{8}$/.test(nonce)
          || !Number.isSafeInteger(attempts)
          || attempts < 1 || attempts > maxAttempts
          || Number.parseInt(nonce, 16) !== attempts - 1) {
        finish(new PowError("POW_WORKER_FAILED"));
        return;
      }
      finish(null, { nonce, attempts });
    };

    worker.on("message", onMessage);
    worker.on("error", onError);
    worker.on("exit", onExit);
    signal?.addEventListener("abort", onAbort, { once: true });

    // Includes worker startup time. No queue extends a challenge's lifetime.
    const remaining = budget - (performance.now() - started);
    if (signal?.aborted) onAbort();
    else if (remaining <= 0) finish(new PowError("POW_TIMEOUT"));
    else timer = setTimeout(
      () => finish(new PowError("POW_TIMEOUT")), remaining,
    );
  });
}

function search({ prefix, difficulty, maxAttempts, deadlineMs, cancellation }) {
  const cancelled = new Int32Array(cancellation);
  for (let counter = 0; counter < maxAttempts; counter += 1) {
    if ((counter & 255) === 0) {
      if (Atomics.load(cancelled, 0)) throw new PowError("POW_ABORTED");
      if (Date.now() >= deadlineMs) throw new PowError("POW_TIMEOUT");
    }

    // Exact encoding from the anonymously inspected upstream worker.
    const nonce = counter.toString(16).padStart(8, "0");
    const digest = createHash("sha256")
      .update(prefix, "utf8")
      .update(nonce, "ascii")
      .digest();

    if (leadingZeroBits(digest, difficulty)) {
      return { nonce, attempts: counter + 1 };
    }
  }
  throw new PowError("POW_EXHAUSTED");
}

if (!isMainThread && workerData?.kind === "gateway-checkin-pow-v1") {
  try {
    parentPort.postMessage(search(workerData));
  } catch (error) {
    const code = error instanceof PowError
      ? error.code : "POW_WORKER_FAILED";
    parentPort.postMessage({ error: code });
  } finally {
    parentPort.close();
  }
}
