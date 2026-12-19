import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createApp } from "./index.js";

const LEGACY_WORKSPACE = Object.freeze({ id: "legacy", kind: "legacy", displayName: "Legacy workspace" });
const WORKSPACE_ID = /^ws_[a-f0-9]{24}$/;
const MAX_REGISTRY_ENTRIES = 10000;

function safeDisplayName(principal) {
  const value = [principal.name, principal.email, principal.sub]
    .find((item) => typeof item === "string" && item.trim());
  return String(value || "SSO user").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 120) || "SSO user";
}

function validatePrincipal(principal) {
  if (!principal || typeof principal !== "object"
      || typeof principal.issuer !== "string" || !principal.issuer.trim() || principal.issuer.length > 2048
      || typeof principal.sub !== "string" || !principal.sub.trim() || principal.sub.length > 1024
      || /[\u0000-\u001f\u007f]/.test(principal.issuer + principal.sub)) {
    throw new TypeError("A validated issuer and subject are required to provision a workspace");
  }
  return { issuer: principal.issuer, sub: principal.sub };
}

/**
 * Owns durable issuer+subject identity mapping and isolated application graphs.
 * The legacy workspace always uses config.dataDir verbatim; user workspaces use
 * server-generated directories below DATA_DIR/workspaces.
 */
export class WorkspaceSupervisor {
  constructor({ config, box, log = console, fetchImpl, notificationNow, appFactory = createApp, trustedAuth }) {
    if (!config?.dataDir || !box) throw new TypeError("WorkspaceSupervisor requires config.dataDir and a SecretBox");
    this.config = config;
    this.box = box;
    this.log = log;
    this.fetchImpl = fetchImpl;
    this.notificationNow = notificationNow;
    this.appFactory = appFactory;
    this.trustedAuth = trustedAuth;
    this.registryFile = path.join(config.dataDir, "workspaces", "registry.json");
    this.entries = new Map();
    this.graphs = new Map();
    this.identityIndex = new Map();
    this.ensureQueue = Promise.resolve();
    this.initialized = false;
    this.started = false;
    this.closed = false;
  }

  async init() {
    if (this.initialized) return this;
    fs.mkdirSync(path.dirname(this.registryFile), { recursive: true });
    this.#loadRegistry();
    this.#createGraph(LEGACY_WORKSPACE.id, this.config.dataDir);
    for (const entry of this.entries.values()) this.#createGraph(entry.id, this.#workspaceDir(entry.id));
    this.initialized = true;
    return this;
  }

  ensure(principal) {
    const identity = validatePrincipal(principal);
    const key = this.#identityKey(identity);
    const operation = this.ensureQueue.then(async () => {
      this.#assertUsable();
      const existingId = this.identityIndex.get(key);
      if (existingId) {
        const entry = this.entries.get(existingId);
        const displayName = safeDisplayName(principal);
        if (entry.displayName !== displayName) {
          const updated = { ...entry, displayName, updatedAt: new Date().toISOString() };
          const nextEntries = new Map(this.entries);
          nextEntries.set(updated.id, updated);
          this.#writeRegistry(nextEntries);
          this.entries = nextEntries;
        }
        this.#createGraph(existingId, this.#workspaceDir(existingId));
        return this.#projection(this.entries.get(existingId));
      }
      if (this.entries.size >= MAX_REGISTRY_ENTRIES) throw new Error("Workspace registry capacity reached");
      let id;
      do { id = `ws_${crypto.randomBytes(12).toString("hex")}`; } while (this.entries.has(id));
      const now = new Date().toISOString();
      const entry = {
        id,
        identity,
        displayName: safeDisplayName(principal),
        createdAt: now,
        updatedAt: now,
      };
      // Construct the isolated graph before publishing the durable identity map.
      this.#createGraph(id, this.#workspaceDir(id));
      const nextEntries = new Map(this.entries);
      nextEntries.set(id, entry);
      try {
        this.#writeRegistry(nextEntries);
      } catch (error) {
        const graph = this.graphs.get(id);
        graph?.app.scheduler.stop();
        if (graph) await this.#drainGraph(graph).catch(() => {});
        graph?.app.close();
        this.graphs.delete(id);
        throw error;
      }
      this.entries = nextEntries;
      this.identityIndex.set(key, id);
      return this.#projection(entry);
    });
    this.ensureQueue = operation.catch(() => {});
    return operation;
  }

  get(id) {
    if (id === LEGACY_WORKSPACE.id) return { ...LEGACY_WORKSPACE };
    const entry = this.entries.get(id);
    return entry ? this.#projection(entry) : null;
  }

  list() {
    return [
      { ...LEGACY_WORKSPACE },
      ...[...this.entries.values()].map((entry) => this.#projection(entry)),
    ];
  }

  graph(id) {
    const graph = this.graphs.get(id);
    if (!graph) return null;
    return graph.app;
  }

  async start() {
    await this.init();
    this.#assertUsable();
    if (this.started) return;
    this.started = true;
    for (const graph of this.graphs.values()) {
      graph.app.scheduler.start();
      graph.app.cluster?.start();
    }
  }

  stop() {
    this.started = false;
    for (const graph of this.graphs.values()) {
      graph.app.scheduler.stop();
      void graph.app.cluster?.stop().catch(() => {});
    }
  }

  close() {
    if (this.closePromise) return this.closePromise;
    this.closed = true;
    this.stop();
    this.closePromise = (async () => {
      await this.ensureQueue;
      const results = await Promise.allSettled([...this.graphs.values()].map(async (graph) => {
        const failures = [];
        try {
          for (const finish of [
            () => this.#drainGraph(graph),
            () => graph.app.notifications.flush(),
            () => graph.app.store.save(),
            () => graph.app.cluster?.close(),
          ]) {
            try { await finish(); } catch (error) { failures.push(error); }
          }
        } finally {
          graph.app.close();
        }
        if (failures.length) throw new AggregateError(failures, "Workspace flush failed");
      }));
      const errors = results.filter((result) => result.status === "rejected").map((result) => result.reason);
      if (errors.length) throw new AggregateError(errors, "One or more workspace graphs failed to flush");
    })();
    return this.closePromise;
  }

  async #drainGraph({ app, active }) {
    while (active.size || app.engine.batch?.running || app.engine.locks.size) {
      const pending = [...active, ...app.engine.locks.values()];
      await Promise.allSettled(pending.length ? pending : [new Promise((resolve) => setTimeout(resolve, 1))]);
    }
    await app.store.writing;
  }

  #workspaceDir(id) {
    return path.join(path.dirname(this.registryFile), id);
  }

  #identityKey(identity) {
    return JSON.stringify([identity.issuer, identity.sub]);
  }

  #projection(entry) {
    return { id: entry.id, kind: "user", displayName: entry.displayName };
  }

  #assertUsable() {
    if (this.closed) throw new Error("Workspace supervisor is closed");
  }

  #createGraph(id, dataDir) {
    const existing = this.graphs.get(id);
    if (existing) return existing;
    // Keep workspace paths and services fixed, but follow panel auth replacements.
    const panelConfig = this.config;
    const config = { ...panelConfig, dataDir, get auth() { return panelConfig.auth; } };
    const app = this.appFactory({
      config,
      log: this.log,
      fetchImpl: this.fetchImpl,
      notificationNow: this.notificationNow,
      requireTrustedAuth: true,
      workspaceId: id,
      trustedAuth: this.trustedAuth,
      workspaceRegistry: this,
      // Cluster sync belongs to the legacy workspace only; user workspaces stay isolated.
      cluster: id === LEGACY_WORKSPACE.id ? undefined : false,
    });
    const active = new Set();
    const track = (work) => {
      const pending = Promise.resolve().then(work);
      active.add(pending);
      pending.then(() => active.delete(pending), () => active.delete(pending));
      return pending;
    };
    const handle = app.handle.bind(app);
    app.handle = (...args) => track(() => handle(...args));
    const tick = app.scheduler.tick.bind(app.scheduler);
    app.scheduler.tick = (...args) => this.closed ? Promise.resolve() : track(() => tick(...args));
    const graph = { app, active };
    this.graphs.set(id, graph);
    if (this.started) {
      app.scheduler.start();
      app.cluster?.start();
    }
    return graph;
  }

  #loadRegistry() {
    if (!fs.existsSync(this.registryFile)) return;
    let document;
    try {
      document = JSON.parse(fs.readFileSync(this.registryFile, "utf8"));
    } catch {
      throw new Error("Workspace registry is unreadable; refusing to start without tenant mappings");
    }
    if (!document || document.version !== 1 || !Array.isArray(document.entries)
        || document.entries.length > MAX_REGISTRY_ENTRIES) {
      throw new Error("Workspace registry format is invalid; refusing to start");
    }
    const entries = new Map();
    const identities = new Map();
    for (const item of document.entries) {
      if (!item || !WORKSPACE_ID.test(item.id) || entries.has(item.id)
          || typeof item.identity !== "string" || typeof item.displayName !== "string"
          || item.displayName.length > 120) {
        throw new Error("Workspace registry entry is invalid; refusing to start");
      }
      let identity;
      try {
        identity = validatePrincipal(JSON.parse(this.box.open(item.identity)));
      } catch {
        throw new Error("Workspace registry identity cannot be verified; refusing to start");
      }
      const key = this.#identityKey(identity);
      if (identities.has(key)) throw new Error("Workspace registry contains duplicate identities; refusing to start");
      const entry = {
        id: item.id,
        identity,
        displayName: safeDisplayName({ name: item.displayName }),
        createdAt: typeof item.createdAt === "string" ? item.createdAt : "",
        updatedAt: typeof item.updatedAt === "string" ? item.updatedAt : "",
      };
      entries.set(entry.id, entry);
      identities.set(key, entry.id);
    }
    this.entries = entries;
    this.identityIndex = identities;
  }

  #writeRegistry(entries) {
    const document = {
      version: 1,
      entries: [...entries.values()].map((entry) => ({
        id: entry.id,
        identity: this.box.seal(JSON.stringify(entry.identity)),
        displayName: entry.displayName,
        createdAt: entry.createdAt,
        updatedAt: entry.updatedAt,
      })),
    };
    const temporary = `${this.registryFile}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`;
    fs.writeFileSync(temporary, `${JSON.stringify(document, null, 2)}\n`, { mode: 0o600 });
    fs.renameSync(temporary, this.registryFile);
  }
}

export { LEGACY_WORKSPACE };
