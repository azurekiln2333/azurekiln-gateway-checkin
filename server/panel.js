import http from "node:http";
import { pathToFileURL } from "node:url";
import { loadConfig } from "./config.js";
import { SecretBox } from "./crypto.js";
import { createPanelAuth } from "./panel-auth.js";
import { WorkspaceSupervisor } from "./tenancy.js";

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);
const MAX_BODY = 64 * 1024;
const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; "
    + "connect-src 'self'; font-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
};

class PanelHttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function send(res, status, body, headers = {}) {
  if (res.headersSent) return;
  const payload = typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...headers,
  });
  res.end(payload);
}

async function readBody(req) {
  if (req.method === "GET" || req.method === "HEAD" || req.method === "DELETE") return {};
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw new PanelHttpError(413, "TOO_LARGE", "请求体过大");
    chunks.push(chunk);
  }
  if (!size) return {};
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error();
    return body;
  } catch {
    throw new PanelHttpError(400, "BAD_REQUEST", "请求体必须是 JSON 对象");
  }
}

function hostName(value = "") {
  const lower = String(value).toLowerCase();
  if (lower.startsWith("[")) return lower.slice(0, lower.indexOf("]") + 1);
  return lower.split(":")[0];
}

function safeMessage(error) {
  if (error?.code === "AUTH_REQUIRED") return "请先登录";
  if (error?.code === "WORKSPACE_FORBIDDEN") return "工作区访问被拒绝";
  if (error?.code === "BAD_PASSWORD") return "管理密码不正确";
  if (error?.status && error?.message) return String(error.message);
  return "服务器内部错误";
}

function authError(value) {
  if (!value) return null;
  if (value.status && value.code) return value;
  if (value.error?.status && value.error?.code) return value.error;
  return null;
}

function publicHost(config) {
  try { return hostName(new URL(config.auth?.publicUrl || "").host); } catch { return ""; }
}

/**
 * Compose the public panel with the auth service and one fixed child server per
 * workspace. Auth routes never reach a child graph; ordinary routes receive an
 * immutable server-side context as a JavaScript argument.
 */
export async function createPanel(options = {}) {
  const config = options.config || loadConfig();
  const log = options.log || console;
  const box = options.box || SecretBox.load(config.dataDir, config.secretKey);
  const supervisor = new WorkspaceSupervisor({
    config, box, log, fetchImpl: options.fetchImpl, notificationNow: options.notificationNow,
  });
  const authFactory = options.authFactory || createPanelAuth;
  const auth = authFactory({
    config,
    dataDir: config.dataDir,
    box,
    log,
    fetchImpl: options.fetchImpl,
    now: options.now,
    workspaces: supervisor,
  });
  supervisor.trustedAuth = auth;
  try {
    await auth.init();
    await supervisor.init();
    await supervisor.start();
  } catch (error) {
    await auth.close().catch(() => {});
    await supervisor.close().catch(() => {});
    throw error;
  }

  const allowedHosts = new Set([
    ...LOOPBACK,
    hostName(config.host),
    ...(process.env.ALLOWED_HOSTS || "").split(",").map((item) => item.trim().toLowerCase()).filter(Boolean),
  ].filter(Boolean));
  const authPaths = new Set([
    "/api/auth/config", "/api/auth/login", "/api/auth/logout", "/api/auth/oidc/login",
    "/api/auth/oidc/callback", "/api/auth/session", "/api/auth/workspaces", "/api/auth/workspace",
    "/api/auth/sso-settings",
  ]);
  let closed = false;
  let closePromise;
  const active = new Set();

  function originAllowed(req) {
    if (!req.headers.origin || req.method === "GET" || req.method === "HEAD") return true;
    try {
      return new URL(req.headers.origin).host.toLowerCase() === String(req.headers.host || "").toLowerCase();
    } catch {
      return false;
    }
  }

  function hostAllowed(req) {
    const host = hostName(req.headers.host);
    return allowedHosts.has(host) || Boolean(host && host === publicHost(config));
  }

  async function authRoute(req, res, url) {
    if (url.pathname === "/api/auth/config" && req.method === "GET") {
      return send(res, 200, auth.publicConfig());
    }
    if (url.pathname === "/api/auth/sso-settings" && req.method === "GET") {
      return send(res, 200, await auth.ssoSettings(req));
    }
    if (url.pathname === "/api/auth/sso-settings" && req.method === "PUT") {
      const body = await readBody(req);
      return send(res, 200, await auth.updateSsoSettings(req, body));
    }
    if (url.pathname === "/api/auth/login" && req.method === "POST") {
      const body = await readBody(req);
      const result = await auth.loginPassword(req, res, body.password);
      return send(res, 200, result || { ok: true });
    }
    if (url.pathname === "/api/auth/logout" && req.method === "POST") {
      const result = await auth.logout(req, res);
      return send(res, 200, result || { ok: true });
    }
    if (url.pathname === "/api/auth/oidc/login" && req.method === "GET") {
      await auth.beginOidc(req, res);
      return;
    }
    if (url.pathname === "/api/auth/oidc/callback" && req.method === "GET") {
      await auth.completeOidc(req, res);
      return;
    }
    if (url.pathname === "/api/auth/session" && req.method === "GET") {
      const context = auth.session(req);
      return send(res, 200, {
        authenticated: Boolean(context),
        user: context?.principal ? {
          name: context.principal.name || "",
          email: context.principal.email || "",
          picture: context.principal.picture || "",
          provider: "oidc",
        } : context?.authKind === "password" ? { name: "本地管理员", email: "", picture: "", provider: "password" } : null,
        workspace: context ? supervisor.get(context.selectedWorkspaceId) : null,
        isSsoAdmin: context?.isSsoAdmin === true,
        canSelectWorkspace: context?.canSelectWorkspace === true,
      });
    }
    if (url.pathname === "/api/auth/workspaces" && req.method === "GET") {
      const result = await auth.workspaces(req);
      const failure = authError(result);
      if (failure) throw new PanelHttpError(failure.status, failure.code, failure.message);
      return send(res, 200, { workspaces: result || [] });
    }
    if (url.pathname === "/api/auth/workspace" && req.method === "POST") {
      const body = await readBody(req);
      const result = await auth.selectWorkspace(req, body.workspaceId);
      const failure = authError(result);
      if (failure) throw new PanelHttpError(failure.status, failure.code, failure.message);
      return send(res, 200, result?.workspace ? result : { workspace: result });
    }
    return null;
  }

  async function handle(req, res) {
    if (closed) return send(res, 503, { error: { code: "SHUTTING_DOWN", message: "服务正在关闭" } });
    const url = new URL(req.url, "http://panel.local");
    // Node-to-node cluster routes authenticate with an HMAC signature, never with
    // browser cookies, Origin or Host allowlists; the legacy graph owns them.
    if (url.pathname.startsWith("/api/cluster/internal/")) {
      const legacy = supervisor.graph("legacy");
      if (!legacy) return send(res, 503, { error: { code: "WORKSPACE_UNAVAILABLE", message: "工作区尚未就绪" } });
      return legacy.handle(req, res);
    }
    if (!hostAllowed(req)) {
      return send(res, 403, { error: { code: "HOST_FORBIDDEN", message: "请求 Host 不被允许" } });
    }
    if (!originAllowed(req)) {
      return send(res, 403, { error: { code: "ORIGIN_FORBIDDEN", message: "跨站请求被拒绝" } });
    }
    if (authPaths.has(url.pathname)) {
      try {
        const handled = await authRoute(req, res, url);
        if (handled !== null) return handled;
      } catch (error) {
        if (res.headersSent) return;
        const status = error.status || (error.code === "AUTH_REQUIRED" ? 401 : 400);
        return send(res, status, { error: { code: error.code || "AUTH_FAILED", message: safeMessage(error) } });
      }
    }
    const context = auth.session(req);
    if (!context) {
      if (url.pathname.startsWith("/api/") && url.pathname !== "/api/state") {
        return send(res, 401, { error: { code: "AUTH_REQUIRED", message: "请先登录" } });
      }
      // The child exposes only metadata when its trusted session is absent.
      const graph = supervisor.graph("legacy");
      return graph.handle(req, res);
    }
    const graph = supervisor.graph(context.selectedWorkspaceId);
    if (!graph) return send(res, 403, { error: { code: "WORKSPACE_FORBIDDEN", message: "工作区访问被拒绝" } });
    return graph.handle(req, res, context);
  }

  const dispatch = (req, res) => {
    const pending = handle(req, res);
    active.add(pending);
    pending.then(() => active.delete(pending), () => active.delete(pending));
    return pending;
  };
  const server = http.createServer((req, res) => {
    dispatch(req, res).catch((error) => {
      log.error?.(`[panel] ${error.stack || error.message}`);
      if (!res.headersSent) send(res, error.status || 500, {
        error: { code: error.code || "INTERNAL", message: safeMessage(error) },
      });
    });
  });

  return {
    server,
    auth,
    supervisor,
    config,
    get graph() { return supervisor.graph("legacy"); },
    start: async () => supervisor.start(),
    handle: dispatch,
    close: () => {
      if (closePromise) return closePromise;
      closed = true;
      supervisor.stop();
      closePromise = (async () => {
        await Promise.allSettled([...active]);
        try { await auth.close(); }
        finally { await supervisor.close(); }
      })();
      return closePromise;
    },
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  createPanel().then((panel) => {
    const { config } = panel;
    panel.server.listen(config.port, config.host);
  }).catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
