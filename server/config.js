import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function intFrom(value, fallback, min, max) {
  const parsed = Number.parseInt(value ?? "", 10);
  return Number.isInteger(parsed) && parsed >= min && parsed <= max ? parsed : fallback;
}

/**
 * Runtime configuration from the environment. Defaults keep the server private
 * to this machine; Docker sets HOST=0.0.0.0 and publishes the port on 127.0.0.1.
 */
export function loadConfig(env = process.env, argv = process.argv.slice(2)) {
  const portArg = argv.find((item) => item.startsWith("--port="))?.slice(7)
    ?? (argv.includes("--port") ? argv[argv.indexOf("--port") + 1] : undefined);
  const dataDir = path.resolve(env.DATA_DIR || path.join(ROOT, "data"));
  return {
    root: ROOT,
    host: env.HOST || "127.0.0.1",
    port: intFrom(portArg ?? env.PORT, 8765, 1, 65535),
    dataDir,
    webDir: path.resolve(env.WEB_DIR || path.join(ROOT, "web", "dist")),
    // Optional login gate for the panel. Strongly recommended when HOST is not loopback.
    adminPassword: env.ADMIN_PASSWORD || "",
    // Optional base64 32-byte key; otherwise data/secret.key is generated on first start.
    secretKey: env.APP_SECRET || "",
    timezone: env.TZ_DEFAULT || "Asia/Shanghai",
    // Renew a session when it expires within this many minutes.
    renewAheadMinutes: intFrom(env.RENEW_AHEAD_MINUTES, 30, 1, 1440),
    // Background renewal sweep interval.
    renewIntervalMinutes: intFrom(env.RENEW_INTERVAL_MINUTES, 10, 1, 720),
    requestTimeoutMs: intFrom(env.REQUEST_TIMEOUT_MS, 20000, 2000, 120000),
  };
}
