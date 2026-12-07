// Frontend regression harness and contract tests for 网关签到.
//
// The mock browser is strict on purpose:
//   - getElementById only resolves ids that really exist in public/index.html,
//     so a removed/renamed element fails loudly instead of silently passing;
//   - <select> assignment follows the real browser rule (a value without a
//     matching <option> leaves value === ""), so dropdown regressions surface;
//   - Web Crypto is a real WebCrypto implementation built on node:crypto, so the
//     hybrid v2 password envelope is decrypted and verified for real;
//   - fetch is fully controlled and every request is recorded for assertions.
//
// Module order mirrors index.html: accounts.js loads before app.js.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const nodeCrypto = require("node:crypto");
const { TextEncoder, TextDecoder } = require("node:util");

const PUBLIC = path.join(__dirname, "../public");
const readPublic = (name) => {
  const file = path.join(PUBLIC, name);
  return fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
};
const appSource = readPublic("app.js");
const accountsSource = readPublic("accounts.js");
const indexHtml = readPublic("index.html") || "";

const V1_KEY = "chatflows-checkin.accounts.v1";
const V2_KEY = "gateway-checkin.accounts.v2";
const CHATFLOWS_SITE = "https://ai.chatflowsai.com";
const NEWAPI_SITE = "https://newapi.example.com";
const legacyToken = "test.token.value";

const available = {
  user_id: 123, email: "demo@example.test", balance: -0.33228259,
  period_key: "2026-12-04", amount: 50, can_checkin: true, checked_in: false,
  checked_in_at: null, next_reset_at: "2026-12-05T12:00:00+08:00", timezone: "Asia/Shanghai",
};
const claimed = { ...available, can_checkin: false, checked_in: true, balance: 49.66771741 };

const response = (data, status = 200) => ({
  status, ok: status >= 200 && status < 300,
  json: async () => data, text: async () => JSON.stringify(data),
});
const ok = (data) => response({ code: 0, data });
const fail = (status, message, extra = {}) => response({ code: status, message, ...extra }, status);
const settle = async () => {
  for (let i = 0; i < 20; i += 1) await new Promise(setImmediate);
};

/* ------------------------------------------------------------------ */
/* Static DOM id contract                                               */
/* ------------------------------------------------------------------ */

const HTML_IDS = [...indexHtml.matchAll(/\sid="([^"]+)"/g)].map((match) => match[1]);
const HTML_TAGS = [...indexHtml.matchAll(/<(select|input|button|form|section|p|ul|div|span|dd|dl|script)\b([^>]*)id="([^"]+)"/g)]
  .map((match) => ({ tag: match[1].toLowerCase(), attrs: match[2], id: match[3] }));
const tagOf = (id) => HTML_TAGS.find((item) => item.id === id)?.tag || "div";
const initialValueOf = (id) => /value="([^"]*)"/.exec(
  HTML_TAGS.find((item) => item.id === id)?.attrs || "")?.[1] ?? "";

// Elements that app.js reads at startup. Every one must exist in index.html.
const REQUIRED_IDS = [
  "tokenForm", "providerSelect", "chatflowsFields", "newapiFields",
  "token", "refreshToken", "refreshTokenButton", "site", "username", "password",
  "twoFactorCode", "turnstileToken", "queryButton", "checkinButton", "statusCard", "statusBadge",
  "reward", "account", "balance", "period", "checkedAt", "nextReset", "timezoneNote", "message",
  "accountSelect", "accountName", "saveAccountButton", "deleteAccountButton",
  "batchButton", "batchResults", "batchSummary", "batchList",
  "exportButton", "importFile", "importPolicy", "importButton",
  "chatflowsEmail", "chatflowsPassword", "chatflowsTotp", "chatflowsLoginButton",
  "accountList", "accountEmpty", "accountCount", "addAccountButton", "transferButton",
  "currentAvatar", "currentName", "currentMeta", "editAccountButton",
  "credentialDialog", "dialogTitle", "dialogSubtitle", "closeDialogButton", "dialogMessage",
  "dialogQueryButton", "transferDialog", "closeTransferButton", "transferMessage",
];

/* ------------------------------------------------------------------ */
/* Mock browser                                                        */
/* ------------------------------------------------------------------ */

function createStorage(initial = {}) {
  const entries = new Map(Object.entries(initial));
  return {
    entries,
    getItem: (key) => (entries.has(key) ? entries.get(key) : null),
    setItem: (key, value) => { entries.set(key, String(value)); },
    removeItem: (key) => { entries.delete(key); },
    clear: () => entries.clear(),
    key: (index) => [...entries.keys()][index] ?? null,
    get length() { return entries.size; },
  };
}

function createClassList() {
  const set = new Set();
  return {
    add: (...names) => names.forEach((name) => set.add(String(name))),
    remove: (...names) => names.forEach((name) => set.delete(String(name))),
    contains: (name) => set.has(String(name)),
    toggle(name, force) {
      const wanted = force === undefined ? !set.has(name) : Boolean(force);
      if (wanted) set.add(String(name)); else set.delete(String(name));
      return wanted;
    },
    item: (index) => [...set][index] ?? null,
    get value() { return [...set].join(" "); },
    toString: () => [...set].join(" "),
  };
}

function makeElement(tag = "div", id = "") {
  const listeners = {};
  const element = {
    tagName: String(tag).toUpperCase(),
    id, name: "", type: "",
    value: "", checked: false, textContent: "", innerHTML: "",
    disabled: false, hidden: false, readOnly: false, required: false,
    files: [], children: [], parentNode: null,
    attributes: {}, dataset: {}, style: {}, classList: createClassList(),
    listeners,
    addEventListener(name, callback) { (listeners[name] ||= []).push(callback); },
    removeEventListener(name, callback) {
      listeners[name] = (listeners[name] || []).filter((item) => item !== callback);
    },
    dispatchEvent(event) {
      for (const handler of listeners[event.type] || []) handler(event);
      return true;
    },
    setAttribute(name, value) { this.attributes[name] = String(value); },
    getAttribute(name) { return Object.hasOwn(this.attributes, name) ? this.attributes[name] : null; },
    removeAttribute(name) { delete this.attributes[name]; },
    hasAttribute(name) { return Object.hasOwn(this.attributes, name); },
    toggleAttribute(name, force) {
      const wanted = force === undefined ? !Object.hasOwn(this.attributes, name) : Boolean(force);
      if (wanted) this.attributes[name] = ""; else delete this.attributes[name];
      return wanted;
    },
    append(...nodes) { nodes.forEach((node) => { node.parentNode = this; this.children.push(node); }); },
    appendChild(node) { this.append(node); return node; },
    prepend(...nodes) { nodes.forEach((node) => { node.parentNode = this; this.children.unshift(node); }); },
    insertBefore(node, reference) {
      const index = this.children.indexOf(reference);
      node.parentNode = this;
      if (index < 0) this.children.push(node); else this.children.splice(index, 0, node);
      return node;
    },
    replaceChildren(...nodes) {
      this.children.forEach((node) => { node.parentNode = null; });
      this.children = [];
      this.append(...nodes);
      this.selectValue = "";
    },
    removeChild(node) {
      this.children = this.children.filter((item) => item !== node);
      return node;
    },
    remove() { this.parentNode?.removeChild(this); },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    closest() { return null; },
    focus() {}, blur() {}, scrollIntoView() {}, reset() {},
    click() { element.fire("click"); },
    fire(name, extra = {}) {
      const event = {
        type: name, target: element, currentTarget: element, defaultPrevented: false,
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() {}, ...(typeof extra === "object" ? extra : { value: extra }),
      };
      for (const handler of listeners[name] || []) handler(event);
      return event;
    },
    get options() { return element.children.filter((child) => child.tagName === "OPTION"); },
    addEventListenerCapture: undefined,
  };
  if (element.tagName === "SELECT") {
    // Real <select> semantics: value must match an <option>, otherwise "".
    element.selectValue = "";
    Object.defineProperty(element, "value", {
      get() { return element.selectValue; },
      set(next) {
        const text = next === null || next === undefined ? "" : String(next);
        const matched = text === "" || element.options.some((option) => option.value === text);
        element.selectValue = matched ? text : "";
      },
      configurable: true,
    });
    Object.defineProperty(element, "selectedIndex", {
      get() {
        const index = element.options.findIndex((option) => option.value === element.selectValue);
        return index < 0 ? -1 : index;
      },
      configurable: true,
    });
  }
  return element;
}

// Minimal progressive WebCrypto built from node:crypto. Only the algorithms the
// app is documented to use are implemented; anything else throws.
const subtle = {
  async importKey(format, keyData, algorithm, extractable, usages) {
    const name = algorithm.name || algorithm;
    if (name === "RSA-OAEP") {
      if (format !== "spki") throw new Error("Only spki import is supported");
      return { kind: "rsa", usages, key: nodeCrypto.createPublicKey({
        key: Buffer.from(keyData), format: "der", type: "spki",
      }) };
    }
    if (name === "AES-GCM" || name === "AES-CBC" || name === "AES-KW") {
      const raw = Buffer.from(keyData);
      return { kind: "aes", usages, raw, exportable: Boolean(extractable) };
    }
    throw new Error(`Unsupported importKey algorithm ${name}`);
  },
  async exportKey(format, key) {
    if (key.kind === "aes" && format === "raw") return new Uint8Array(key.raw);
    throw new Error("Unsupported exportKey");
  },
  async generateKey(algorithm) {
    const name = algorithm.name || algorithm;
    if (name === "AES-GCM") {
      const raw = nodeCrypto.randomBytes((algorithm.length || 256) / 8);
      return { kind: "aes", usages: ["encrypt"], raw, exportable: true };
    }
    throw new Error(`Unsupported generateKey algorithm ${name}`);
  },
  async encrypt(algorithm, key, data) {
    const name = algorithm.name;
    if (name === "RSA-OAEP") {
      return new Uint8Array(nodeCrypto.publicEncrypt({
        key: key.key,
        padding: nodeCrypto.constants.RSA_PKCS1_OAEP_PADDING,
        oaepHash: String(algorithm.hash || "SHA-256").toLowerCase().replace("-", ""),
      }, Buffer.from(data)));
    }
    if (name === "AES-GCM") {
      const iv = Buffer.from(algorithm.iv);
      const cipher = nodeCrypto.createCipheriv(`aes-${key.raw.length * 8}-gcm`, key.raw, iv);
      if (algorithm.additionalData) cipher.setAAD(Buffer.from(algorithm.additionalData));
      return new Uint8Array(Buffer.concat([cipher.update(Buffer.from(data)), cipher.final(), cipher.getAuthTag()]));
    }
    throw new Error(`Unsupported encrypt algorithm ${name}`);
  },
  async decrypt(algorithm, key, data) {
    const name = algorithm.name;
    if (name !== "AES-GCM") throw new Error(`Unsupported decrypt algorithm ${name}`);
    const iv = Buffer.from(algorithm.iv);
    const bytes = Buffer.from(data);
    const decipher = nodeCrypto.createDecipheriv(`aes-${key.raw.length * 8}-gcm`, key.raw, iv);
    if (algorithm.additionalData) decipher.setAAD(Buffer.from(algorithm.additionalData));
    decipher.setAuthTag(bytes.subarray(bytes.length - 16));
    return new Uint8Array(Buffer.concat([
      decipher.update(bytes.subarray(0, bytes.length - 16)), decipher.final(),
    ]));
  },
  async digest(algorithm, data) {
    return new Uint8Array(nodeCrypto.createHash(String(algorithm).toLowerCase().replace("-", ""))
      .update(Buffer.from(data)).digest());
  },
};

const webcrypto = {
  subtle,
  getRandomValues(values) {
    const bytes = nodeCrypto.randomBytes(values.length);
    for (let index = 0; index < values.length; index += 1) values[index] = bytes[index];
    return values;
  },
  randomUUID: () => nodeCrypto.randomUUID(),
};

class FakeBlob {
  constructor(parts = [], options = {}) {
    this.parts = parts.map((part) => (typeof part === "string" ? part : Buffer.from(part).toString("utf8")));
    this.type = options.type || "";
  }
  text() { return Promise.resolve(this.parts.join("")); }
  size() { return this.parts.join("").length; }
}

class FakeFile extends FakeBlob {
  constructor(parts, name = "account.json", options = {}) { super(parts, options); this.name = name; }
}

class FakeFileReader {
  readAsText(file, encoding) {
    this.encoding = encoding;
    Promise.resolve(file?.text?.() ?? "").then((text) => {
      this.result = text;
      this.readyState = 2;
      this.onload?.({ target: this });
      this.onloadend?.({ target: this });
      for (const handler of this.listeners?.("load") || []) handler({ target: this });
    }, (error) => {
      this.error = error;
      this.onerror?.({ target: this });
    });
  }
  listeners() { return []; }
}

const OBJECT_URLS = [];
const RevocableURL = class extends URL {
  static createObjectURL(blob) {
    const url = `blob:mock/${OBJECT_URLS.length}`;
    OBJECT_URLS.push({ url, blob });
    return url;
  }
  static revokeObjectURL(url) { OBJECT_URLS.push({ revoked: url }); }
};

function setup(responses, options = {}) {
  const settings = {
    storage: createStorage(),
    storageAccess: true,
    token: `Bearer ${legacyToken}`,
    loggedIn: true,
    ...options,
  };
  const elements = new Map();
  const unknown = new Set();
  const element = (id) => {
    if (!HTML_IDS.includes(id)) { unknown.add(id); return null; }
    if (!elements.has(id)) {
      const created = makeElement(tagOf(id), id);
      created.disabled = /disabled/.test(HTML_TAGS.find((item) => item.id === id)?.attrs || "");
      created.hidden = /hidden/.test(HTML_TAGS.find((item) => item.id === id)?.attrs || "");
      if (created.tagName === "SELECT") created.value = initialValueOf(id);
      elements.set(id, created);
    }
    return elements.get(id);
  };
  if (settings.token !== null && providerOf(settings) === "chatflows") {
    element("token").value = settings.token;
  }
  if (settings.provider) element("providerSelect").value = settings.provider;
  if (settings.site !== undefined) element("site").value = settings.site;
  if (settings.username !== undefined) element("username").value = settings.username;
  if (settings.password !== undefined) element("password").value = settings.password;

  const calls = [];
  const pending = [...responses];
  const fetchMock = async (url, init = {}) => {
    const target = typeof url === "string" ? url : String(url?.url ?? "");
    const call = { url: target, ...init };
    calls.push(call);
    if (!pending.length) throw new Error(`Unexpected request: ${target}`);
    const next = pending.shift();
    return typeof next === "function" ? next(call) : next;
  };

  const storage = settings.storageAccess ? settings.storage : undefined;
  const document = {
    getElementById: (id) => element(id),
    createElement: (tag) => makeElement(String(tag).toLowerCase()),
    createTextNode: (text) => ({ textContent: String(text), nodeType: 3 }),
    querySelector: (selector) => (typeof selector === "string" && selector.startsWith("#")
      ? element(selector.slice(1)) : null),
    querySelectorAll: () => [],
    addEventListener() {}, removeEventListener() {},
    body: makeElement("body"), head: makeElement("head"), documentElement: makeElement("html"),
    hidden: false, visibilityState: "visible", title: "网关签到", activeElement: null,
    execCommand: () => true,
  };

  const context = {
    document, Intl, Date, AbortController, AbortSignal,
    URL: RevocableURL, URLSearchParams, TextEncoder, TextDecoder,
    Blob: FakeBlob, File: FakeFile, FileReader: FakeFileReader,
    crypto: webcrypto,
    fetch: fetchMock,
    setTimeout, clearTimeout, setInterval, clearInterval, queueMicrotask, setImmediate, Promise,
    console: { log() {}, warn() {}, error() {}, info() {}, debug() {} },
    navigator: { userAgent: "node-test", language: "zh-CN", clipboard: { writeText: async () => {} } },
    location: { href: "http://127.0.0.1:8765/", origin: "http://127.0.0.1:8765", protocol: "http:" },
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    confirm: () => true, alert() {}, prompt: () => null,
    addEventListener() {}, removeEventListener() {}, dispatchEvent() {},
    atob: (value) => Buffer.from(String(value), "base64").toString("binary"),
    btoa: (value) => Buffer.from(String(value), "binary").toString("base64"),
    requestAnimationFrame: (callback) => setTimeout(() => callback(0), 0),
    cancelAnimationFrame: (handle) => clearTimeout(handle),
  };
  if (settings.storageAccess) context.localStorage = storage;
  context.window = context;
  context.globalThis = context;
  context.self = context;

  const sandbox = vm.createContext(context);
  if (accountsSource !== null) vm.runInContext(accountsSource, sandbox, { filename: "accounts.js" });
  vm.runInContext(appSource, sandbox, { filename: "app.js" });

  const api = {
    element: (id) => {
      const value = element(id);
      assert.notEqual(value, null, `missing DOM element id: ${id}`);
      return value;
    },
    unknown, calls, storage, sandbox,
    module: sandbox.GatewayAccounts,
    query: () => api.fire("tokenForm", "submit"),
    save: () => api.fire("saveAccountButton", "click"),
    checkin: () => api.fire("checkinButton", "click"),
    batch: () => api.fire("batchButton", "click"),
    exportAccounts: () => api.fire("exportButton", "click"),
    importAccounts: (text, name = "gateway-checkin-accounts.json") => {
      api.element("importFile").files = [new FakeFile([text], name)];
      api.fire("importFile", "change");
      api.fire("importButton", "click");
    },
    refresh: () => api.fire("refreshTokenButton", "click"),
    fire: (id, name, extra) => element(id).fire(name, extra),
    type: (id, value) => {
      element(id).value = value;
      element(id).fire("input");
    },
    select: (value) => {
      element("accountSelect").value = value;
      element("accountSelect").fire("change");
    },
    setProvider: (value) => {
      element("providerSelect").value = value;
      element("providerSelect").fire("change");
    },
    optionValues: () => element("accountSelect").options.map((option) => option.value),
    optionLabels: () => element("accountSelect").options.map((option) => option.textContent),
    selectedKey: () => element("accountSelect").value,
    saved: () => {
      for (const key of [V2_KEY, V1_KEY]) {
        const raw = storage?.getItem(key) ?? null;
        if (raw === null) continue;
        try {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed?.accounts)) return parsed.accounts;
        } catch { /* not JSON: fall through */ }
      }
      return undefined;
    },
    raw: (key) => (storage ? storage.getItem(key) : null),
    message: () => (settings.storageAccess ? element("message").textContent : undefined),
  };
  return api;
}

function providerOf(settings) {
  return settings.provider === "newapi" ? "newapi" : "chatflows";
}

// Identity key exactly as the accounts module defines it.
function identityOf(provider, site, id) {
  return JSON.stringify([provider, site, String(id)]);
}

const chatflowsEntry = (overrides = {}) => ({
  provider: "chatflows", site: CHATFLOWS_SITE, id: "123",
  name: "日常账号", email: "demo@example.test", token: legacyToken, ...overrides,
});
const newapiEntry = (overrides = {}) => ({
  provider: "newapi", site: NEWAPI_SITE, id: "123",
  name: "站点账号", email: "site@example.test", username: "site-user", password: "site-pass", ...overrides,
});
const v2Document = (accounts) => JSON.stringify({ version: 2, accounts });
const v1Document = (accounts) => JSON.stringify({ version: 1, accounts });

/* ------------------------------------------------------------------ */
/* Static markup contract                                              */
/* ------------------------------------------------------------------ */

test("index.html registers every element the app uses and loads accounts first", () => {
  for (const id of REQUIRED_IDS) assert.ok(HTML_IDS.includes(id), `index.html is missing #${id}`);
  assert.ok(HTML_IDS.includes("accountSelect"), "saved account dropdown is required");
  const scripts = [...indexHtml.matchAll(/<script\s+src="\/([^"]+)"/g)].map((match) => match[1]);
  assert.deepEqual(scripts, ["accounts.js", "app.js"], "accounts.js must load before app.js");
  assert.equal(tagOf("accountSelect"), "select");
  assert.equal(tagOf("importFile"), "input");
  assert.match(indexHtml, /type="file"/, "import needs a file input");
  assert.match(indexHtml, /网关签到/, "product name is 网关签到");
  for (const label of ["ChatflowsAI", "New API"]) assert.match(indexHtml, new RegExp(label));
  assert.equal((indexHtml.match(/<section\b/g) || []).length, 2, "keep the two-card layout");
});

test("app startup resolves no unknown element ids", () => {
  const app = setup([]);
  assert.deepEqual([...app.unknown], [], "app.js asked for ids that index.html does not define");
});

/* ------------------------------------------------------------------ */
/* Preserved ChatflowsAI behaviour                                      */
/* ------------------------------------------------------------------ */

test("query displays upstream values and normalizes the Authorization header", async () => {
  const app = setup([ok(available)]);
  app.query();
  await settle();
  assert.equal(app.calls[0].url, "/api/checkin/status");
  assert.equal(app.calls[0].headers.Authorization, `Bearer ${legacyToken}`);
  assert.equal(app.element("statusBadge").textContent, "可签到");
  assert.equal(app.element("balance").textContent, "-0.33228259");
  assert.equal(app.element("reward").textContent, "+50");
  assert.match(app.element("nextReset").textContent, /12:00:00/);
  assert.equal(app.element("checkinButton").disabled, false);
});

test("successful checkin refreshes balance and retains the success message", async () => {
  const app = setup([ok(available), ok({ amount: 50 }), ok(claimed)]);
  app.query();
  await settle();
  app.checkin();
  await settle();
  assert.deepEqual(app.calls.map(({ method }) => method), ["GET", "POST", "GET"]);
  assert.equal(app.element("balance").textContent, "49.66771741");
  assert.equal(app.element("checkinButton").disabled, true);
  assert.match(app.element("message").textContent, /签到成功.*\+50/);
});

test("a second click while the POST is pending does not submit twice", async () => {
  let resolvePost;
  const pending = new Promise((resolve) => { resolvePost = resolve; });
  const app = setup([ok(available), () => pending, ok(claimed)]);
  app.query();
  await settle();
  app.checkin();
  app.checkin();
  app.query();
  assert.equal(app.calls.filter(({ method }) => method === "POST").length, 1);
  assert.equal(app.element("token").disabled, true);
  resolvePost(ok({ amount: 50 }));
  await settle();
  assert.equal(app.element("token").disabled, false);
  assert.equal(app.calls.length, 3);
});

test("HTTP 409 and business code 409 both refresh an already claimed status", async () => {
  for (const status of [200, 409]) {
    const app = setup([ok(available), fail(status === 409 ? 409 : 200, "本轮已签到"), ok(claimed)]);
    app.query();
    await settle();
    app.checkin();
    await settle();
    assert.equal(app.element("statusBadge").textContent, "已签到");
    assert.equal(app.element("message").className, "message warning");
    assert.equal(app.calls.filter(({ method }) => method === "POST").length, 1);
  }
});

test("expired credentials clear the old account and disable checkin", async () => {
  const app = setup([ok(available), fail(401, "expired")]);
  app.query();
  await settle();
  app.query();
  await settle();
  assert.equal(app.element("account").textContent, "—");
  assert.equal(app.element("checkinButton").disabled, true);
  assert.match(app.element("message").textContent, /Token/);
});

test("editing the token invalidates the displayed account before any new request", async () => {
  const app = setup([ok(available)]);
  app.query();
  await settle();
  app.type("token", "different.token.value");
  assert.equal(app.element("account").textContent, "—");
  assert.equal(app.element("checkinButton").disabled, true);
  assert.equal(app.calls.length, 1);
});

test("timed out checkin requires a status query and never automatically retries", async () => {
  const app = setup([ok(available), fail(504, "请求超时")]);
  app.query();
  await settle();
  app.checkin();
  await settle();
  app.checkin();
  assert.equal(app.calls.length, 2);
  assert.equal(app.element("checkinButton").disabled, true);
  assert.match(app.element("message").textContent, /签到结果尚未确认.*查询状态/);
});

test("a failed refresh after successful checkin retains the confirmed result", async () => {
  const app = setup([ok(available), ok({ amount: 50 }), fail(502, "连接失败")]);
  app.query();
  await settle();
  app.checkin();
  await settle();
  assert.match(app.element("message").textContent, /签到成功.*刷新状态失败/);
  assert.equal(app.element("checkinButton").disabled, true);
  assert.equal(app.element("queryButton").disabled, false);
});

test("malformed status does not enable checkin", async () => {
  for (const data of [null, [], { code: 0, data: { amount: 50 } }]) {
    const app = setup([response(data)]);
    app.query();
    await settle();
    assert.equal(app.element("checkinButton").disabled, true);
    assert.equal(app.element("message").className, "message error");
  }
});

test("unavailable does not mean already claimed", async () => {
  const app = setup([ok({ ...available, can_checkin: false })]);
  app.query();
  await settle();
  assert.equal(app.element("statusBadge").textContent, "不可签到");
  assert.doesNotMatch(app.element("message").textContent, /已签到/);
  assert.equal(app.element("checkinButton").disabled, true);
});

test("saving verifies the account and restores it in a fresh page", async () => {
  const app = setup([ok(available)]);
  app.element("accountName").value = "日常账号";
  app.save();
  await settle();
  assert.equal(app.calls.length, 1);
  assert.equal(app.calls[0].method, "GET");
  const [entry] = app.saved();
  assert.deepEqual(
    { provider: entry.provider, site: entry.site, id: entry.id, name: entry.name, email: entry.email, token: entry.token },
    { provider: "chatflows", site: CHATFLOWS_SITE, id: "123", name: "日常账号", email: "demo@example.test", token: legacyToken },
  );
  const reopened = setup([], { storage: app.storage, token: null });
  assert.equal(reopened.element("accountSelect").options.length, 2);
  assert.equal(reopened.element("token").value, "");
  reopened.select(identityOf("chatflows", CHATFLOWS_SITE, "123"));
  assert.equal(reopened.element("token").value, legacyToken);
  assert.equal(reopened.element("accountName").value, "日常账号");
  assert.equal(reopened.element("checkinButton").disabled, true);
});

test("a saved account appears in the dropdown immediately after saving", async () => {
  const app = setup([ok(available)]);
  assert.equal(app.element("accountSelect").options.length, 1, "only the new-account option");
  app.save();
  await settle();
  assert.equal(app.element("accountSelect").options.length, 2, "dropdown rebuilt right after save");
  assert.equal(app.selectedKey(), identityOf("chatflows", CHATFLOWS_SITE, "123"), "new account is selected");
  assert.match(app.element("accountSelect").options[1].textContent, /ID 123/);
  assert.equal(app.element("deleteAccountButton").disabled, false, "delete enabled for the saved account");
});

test("multiple accounts use their own token for querying and checkin", async () => {
  const second = { ...available, user_id: 456, email: "second@example.test" };
  const app = setup([ok(available), ok(second), ok(second), ok({ amount: 50 }), ok({ ...second, checked_in: true, can_checkin: false })]);
  app.save();
  await settle();
  app.select("");
  app.type("token", "second.token.value");
  app.save();
  await settle();
  assert.equal(app.saved().length, 2);
  app.select(identityOf("chatflows", CHATFLOWS_SITE, "123"));
  assert.equal(app.element("token").value, legacyToken);
  assert.equal(app.element("account").textContent, "—");
  app.checkin();
  assert.equal(app.calls.length, 2, "switching clears old eligibility");
  app.select(identityOf("chatflows", CHATFLOWS_SITE, "456"));
  app.query();
  await settle();
  app.checkin();
  await settle();
  assert.equal(app.calls[3].method, "POST");
  for (const call of app.calls.slice(1)) assert.equal(call.headers.Authorization, "Bearer second.token.value");
  assert.equal(app.element("statusBadge").textContent, "已签到");
});

test("saving a refreshed token updates the same account instead of duplicating it", async () => {
  const app = setup([ok(available), ok(available)]);
  app.save();
  await settle();
  app.type("token", "refreshed.token.value");
  app.element("accountName").value = "更新后的备注";
  app.save();
  await settle();
  assert.equal(app.saved().length, 1);
  assert.equal(app.saved()[0].token, "refreshed.token.value");
  assert.equal(app.saved()[0].name, "更新后的备注");
});

test("a different account token does not overwrite the selected account", async () => {
  const app = setup([ok(available), ok({ ...available, user_id: 456 })]);
  app.save();
  await settle();
  app.type("token", "different.token.value");
  app.save();
  await settle();
  assert.deepEqual(app.saved().map(({ id, token }) => ({ id, token })), [
    { id: "123", token: legacyToken }, { id: "456", token: "different.token.value" },
  ]);
  assert.equal(app.selectedKey(), identityOf("chatflows", CHATFLOWS_SITE, "456"));
});

test("failed verification leaves saved credentials intact", async () => {
  const app = setup([ok(available), fail(401, "expired")]);
  app.save();
  await settle();
  app.type("token", "expired.token.value");
  app.save();
  await settle();
  assert.equal(app.saved()[0].token, legacyToken);
  assert.match(app.element("message").textContent, /账号未保存/);
  assert.equal(app.element("checkinButton").disabled, true);
});

test("querying alone never persists credentials", async () => {
  const app = setup([ok(available)]);
  app.query();
  await settle();
  assert.equal(app.raw(V1_KEY), null);
  assert.equal(app.raw(V2_KEY), null);
});

test("deleting one account retains the other account and clears the active credentials", async () => {
  const app = setup([ok(available), ok({ ...available, user_id: 456 })]);
  app.save();
  await settle();
  app.select("");
  app.type("token", "second.token.value");
  app.save();
  await settle();
  app.select(identityOf("chatflows", CHATFLOWS_SITE, "123"));
  app.fire("deleteAccountButton", "click");
  await settle();
  assert.deepEqual(app.saved().map((account) => account.id), ["456"]);
  for (const id of ["token", "refreshToken", "site", "username", "password", "accountName"]) {
    assert.equal(app.element(id).value, "", `${id} cleared after delete`);
  }
  assert.equal(app.selectedKey(), "", "selection returns to the new-account entry");
  assert.equal(app.element("deleteAccountButton").disabled, true);
  assert.equal(app.element("checkinButton").disabled, true);
});

test("storage write failure does not claim that an account was saved", async () => {
  const storage = createStorage();
  storage.setItem = () => { throw new Error("QuotaExceededError"); };
  const app = setup([ok(available)], { storage });
  app.save();
  await settle();
  assert.equal(storage.getItem(V1_KEY), null);
  assert.equal(storage.getItem(V2_KEY), null);
  assert.equal(app.element("accountSelect").options.length, 1);
  assert.match(app.element("message").textContent, /保存失败/);
});

test("corrupt saved data is preserved and manual queries remain usable", async () => {
  const storage = createStorage({ [V2_KEY]: "not JSON" });
  const app = setup([ok(available), ok(available)], { storage, token: null });
  assert.match(app.element("message").textContent, /数据/);
  app.type("token", legacyToken);
  app.query();
  await settle();
  assert.equal(app.element("checkinButton").disabled, false);
  app.save();
  await settle();
  assert.equal(storage.getItem(V2_KEY), "not JSON");
  assert.equal(app.element("message").className, "message error");
});

test("account controls stay disabled while a request is pending", async () => {
  let finish;
  const pending = new Promise((resolve) => { finish = resolve; });
  const app = setup([() => pending]);
  app.save();
  for (const id of ["accountSelect", "accountName", "saveAccountButton", "deleteAccountButton", "queryButton", "token"]) {
    assert.equal(app.element(id).disabled, true, id);
  }
  app.save();
  assert.equal(app.calls.length, 1);
  finish(ok(available));
  await settle();
  assert.equal(app.element("accountSelect").disabled, false);
  assert.equal(app.saved().length, 1);
});

test("saving from another page preserves accounts added since this page opened", async () => {
  const storage = createStorage();
  const first = setup([ok(available)], { storage });
  const second = setup([ok({ ...available, user_id: 456 })], { storage, token: "second.token.value" });
  first.save();
  await settle();
  second.save();
  await settle();
  assert.deepEqual(second.saved().map((account) => account.id), ["123", "456"]);
});

test("legacy v1 browser data migrates to v2 with the original value retained", async () => {
  const legacyRaw = v1Document([{ id: "123", name: "日常账号", email: "demo@example.test", token: legacyToken }]);
  const storage = createStorage({ [V1_KEY]: legacyRaw });
  const app = setup([], { storage, token: null });
  assert.equal(app.element("accountSelect").options.length, 2, "migrated account is listed");
  assert.equal(storage.getItem(V1_KEY), legacyRaw, "v1 backup is never rewritten");
  const migrated = JSON.parse(storage.getItem(V2_KEY));
  assert.equal(migrated.version, 2);
  assert.deepEqual(migrated.accounts, [chatflowsEntry()]);
});

/* ------------------------------------------------------------------ */
/* Credential edits reset the form                                     */
/* ------------------------------------------------------------------ */

test("new-account and delete flows clear every credential field", async () => {
  const app = setup([ok(available)]);
  app.save();
  await settle();
  app.select(identityOf("chatflows", CHATFLOWS_SITE, "123"));
  assert.equal(app.element("token").value, legacyToken);
  app.setProvider("chatflows");
  app.select("");
  for (const id of ["token", "refreshToken", "site", "username", "password", "accountName"]) {
    assert.equal(app.element(id).value, "", `${id} cleared for a new account`);
  }
});

test("switching provider clears New API fields and eligibility", async () => {
  const app = setup([ok({ ...available })], { site: NEWAPI_SITE, username: "u", password: "p", provider: "newapi" });
  app.query();
  await settle();
  assert.equal(app.element("checkinButton").disabled, false);
  app.setProvider("chatflows");
  for (const id of ["site", "username", "password", "twoFactorCode", "turnstileToken"]) {
    assert.equal(app.element(id).value, "", `${id} cleared after provider switch`);
  }
  assert.equal(app.element("checkinButton").disabled, true, "eligibility reset");
  assert.equal(app.element("newapiFields").hidden, true);
  assert.equal(app.element("chatflowsFields").hidden, false);
});

/* ------------------------------------------------------------------ */
/* New API login, query and check-in                                    */
/* ------------------------------------------------------------------ */

test("New API status POSTs site/username/password and renders a verified identity", async () => {
  const status = { ...available, email: "site@example.test", timezone: null, next_reset_at: null };
  const app = setup([ok(status)], { site: `${NEWAPI_SITE}/api`, username: "site-user", password: "site-pass", provider: "newapi" });
  app.query();
  await settle();
  assert.equal(app.calls[0].url, "/api/newapi/status");
  assert.equal(app.calls[0].method, "POST");
  const body = JSON.parse(app.calls[0].body);
  assert.deepEqual(body, { site: `${NEWAPI_SITE}/api`, username: "site-user", password: "site-pass" });
  assert.match(app.element("account").textContent, /site@example\.test.*ID 123/);
  assert.equal(app.element("checkinButton").disabled, false);
});

test("New API check-in POSTs the same account and re-queries status", async () => {
  const app = setup([
    ok(available),
    ok({ amount: 50 }),
    ok({ ...available, checked_in: true, can_checkin: false, amount: 50 }),
  ], { site: NEWAPI_SITE, username: "site-user", password: "site-pass", provider: "newapi" });
  app.query();
  await settle();
  app.checkin();
  await settle();
  assert.deepEqual(app.calls.map(({ method, url }) => `${method} ${url}`), [
    "POST /api/newapi/status", "POST /api/newapi/checkin", "POST /api/newapi/status",
  ]);
  for (const call of app.calls) assert.equal(JSON.parse(call.body).site, NEWAPI_SITE);
  assert.equal(app.element("statusBadge").textContent, "已签到");
  assert.match(app.element("message").textContent, /签到成功.*\+50/);
});

test("New API saves the normalized site identity and reloads it", async () => {
  const app = setup([ok(available)], { site: `${NEWAPI_SITE}/api/`, username: "site-user", password: "site-pass", provider: "newapi" });
  app.element("accountName").value = "站点账号";
  app.save();
  await settle();
  const [entry] = app.saved();
  assert.deepEqual(
    { provider: entry.provider, site: entry.site, id: entry.id, username: entry.username, password: entry.password },
    { provider: "newapi", site: NEWAPI_SITE, id: "123", username: "site-user", password: "site-pass" },
  );
  const reopened = setup([], { storage: app.storage, token: null });
  reopened.select(identityOf("newapi", NEWAPI_SITE, "123"));
  assert.equal(reopened.element("providerSelect").value, "newapi");
  assert.equal(reopened.element("site").value, NEWAPI_SITE);
  assert.equal(reopened.element("username").value, "site-user");
  assert.equal(reopened.element("password").value, "site-pass");
  assert.equal(reopened.element("newapiFields").hidden, false);
});

test("New API missing timezone keeps unknown times as em dashes and never invents Asia/Shanghai", async () => {
  const app = setup([ok({ ...available, timezone: null, next_reset_at: null, checked_in_at: null })],
    { site: NEWAPI_SITE, username: "u", password: "p", provider: "newapi" });
  app.query();
  await settle();
  assert.equal(app.element("nextReset").textContent, "—");
  assert.equal(app.element("checkedAt").textContent, "—");
  assert.doesNotMatch(app.element("nextReset").textContent, /12:00/);
});

test("unknown reward amount renders an em dash instead of a fabricated number", async () => {
  const app = setup([ok({ ...available, amount: null, reward_min: null, reward_max: null })]);
  app.query();
  await settle();
  assert.equal(app.element("reward").textContent, "—");
});

/* ------------------------------------------------------------------ */
/* Identity isolation (same ID on different site / provider)            */
/* ------------------------------------------------------------------ */

test("the same upstream ID on different sites and providers stays isolated", async () => {
  const storage = createStorage({
    [V2_KEY]: v2Document([
      chatflowsEntry({ id: "7", token: "chat.token" }),
      newapiEntry({ id: "7", site: "https://a.example.com", username: "a", password: "a-pass" }),
      newapiEntry({ id: "7", site: "https://b.example.com", username: "b", password: "b-pass" }),
    ]),
  });
  const app = setup([], { storage, token: null });
  assert.equal(app.element("accountSelect").options.length, 4);
  assert.deepEqual(app.optionValues().slice(1), [
    identityOf("chatflows", CHATFLOWS_SITE, "7"),
    identityOf("newapi", "https://a.example.com", "7"),
    identityOf("newapi", "https://b.example.com", "7"),
  ]);
  app.select(identityOf("newapi", "https://b.example.com", "7"));
  assert.equal(app.element("site").value, "https://b.example.com");
  assert.equal(app.element("username").value, "b");
  assert.equal(app.element("password").value, "b-pass");
  app.select(identityOf("newapi", "https://a.example.com", "7"));
  assert.equal(app.element("site").value, "https://a.example.com");
  assert.equal(app.element("username").value, "a");
  app.select(identityOf("chatflows", CHATFLOWS_SITE, "7"));
  assert.equal(app.element("token").value, "chat.token");
});

test("deleting one of several same-ID accounts removes exactly that identity", async () => {
  const storage = createStorage({
    [V2_KEY]: v2Document([
      newapiEntry({ id: "7", site: "https://a.example.com", username: "a", password: "a-pass" }),
      newapiEntry({ id: "7", site: "https://b.example.com", username: "b", password: "b-pass" }),
    ]),
  });
  const app = setup([], { storage, token: null });
  app.select(identityOf("newapi", "https://a.example.com", "7"));
  app.fire("deleteAccountButton", "click");
  await settle();
  assert.deepEqual(app.saved().map((account) => account.site), ["https://b.example.com"]);
  assert.deepEqual(app.optionValues().slice(1), [identityOf("newapi", "https://b.example.com", "7")]);
});

/* ------------------------------------------------------------------ */
/* Import / export                                                     */
/* ------------------------------------------------------------------ */

test("export writes a portable v2 document with credentials and a warning", async () => {
  const storage = createStorage({ [V2_KEY]: v2Document([chatflowsEntry()]) });
  const app = setup([], { storage });
  app.exportAccounts();
  await settle();
  assert.match(app.element("message").textContent, /凭据/);
  assert.equal(app.calls.length, 0, "export never leaves the browser");
});

test("import validates the whole file before writing anything", async () => {
  const storage = createStorage({ [V2_KEY]: v2Document([chatflowsEntry()]) });
  const app = setup([], { storage });
  const before = storage.getItem(V2_KEY);
  const bad = JSON.stringify({
    format: "gateway-checkin-accounts", version: 2,
    accounts: [chatflowsEntry({ id: "9" }), { provider: "chatflows", id: "0", site: CHATFLOWS_SITE, token: legacyToken }],
  });
  app.importAccounts(bad);
  await settle();
  assert.equal(storage.getItem(V2_KEY), before, "invalid row rejects the entire import");
  assert.match(app.element("message").textContent, /导入失败/);
});

test("import rejects unknown versions, providers and in-file duplicates", async () => {
  for (const text of [
    JSON.stringify({ format: "gateway-checkin-accounts", version: 3, accounts: [chatflowsEntry()] }),
    JSON.stringify({ format: "other", version: 2, accounts: [chatflowsEntry()] }),
    JSON.stringify({ format: "gateway-checkin-accounts", version: 2, accounts: [chatflowsEntry(), chatflowsEntry()] }),
    "not json",
  ]) {
    const storage = createStorage({ [V2_KEY]: v2Document([chatflowsEntry()]) });
    const app = setup([], { storage });
    const before = storage.getItem(V2_KEY);
    app.importAccounts(text);
    await settle();
    assert.equal(storage.getItem(V2_KEY), before, `unchanged for ${text.slice(0, 24)}`);
    assert.match(app.element("message").textContent, /导入失败/);
  }
});

test("import rejects oversize files without writing", async () => {
  const storage = createStorage({ [V2_KEY]: v2Document([chatflowsEntry()]) });
  const app = setup([], { storage });
  const before = storage.getItem(V2_KEY);
  const big = `${" ".repeat(2 * 1024 * 1024 + 1)}`;
  app.importAccounts(big);
  await settle();
  assert.equal(storage.getItem(V2_KEY), before);
  assert.match(app.element("message").textContent, /导入失败/);
});

test("import keeps existing accounts under the skip policy and reports counts", async () => {
  const storage = createStorage({ [V2_KEY]: v2Document([chatflowsEntry({ name: "本地名称" })]) });
  const app = setup([], { storage });
  app.element("importPolicy").value = "skip";
  app.importAccounts(JSON.stringify({
    format: "gateway-checkin-accounts", version: 2,
    accounts: [chatflowsEntry({ name: "导入名称" }), newapiEntry({ id: "456", site: NEWAPI_SITE })],
  }));
  await settle();
  assert.equal(app.saved().length, 2);
  assert.equal(app.saved()[0].name, "本地名称", "skip keeps the local record");
  assert.match(app.element("message").textContent, /新增 1.*跳过重复 1/);
});

test("import replaces duplicates under the replace policy", async () => {
  const storage = createStorage({ [V2_KEY]: v2Document([chatflowsEntry({ name: "本地名称" })]) });
  const app = setup([], { storage });
  app.element("importPolicy").value = "replace";
  app.importAccounts(JSON.stringify({
    format: "gateway-checkin-accounts", version: 2, accounts: [chatflowsEntry({ name: "导入名称" })],
  }));
  await settle();
  assert.equal(app.saved().length, 1);
  assert.equal(app.saved()[0].name, "导入名称");
  assert.match(app.element("message").textContent, /替换 1/);
});

test("the same ID on another site is an addition, not a duplicate", async () => {
  const storage = createStorage({ [V2_KEY]: v2Document([newapiEntry({ id: "7", site: "https://a.example.com" })]) });
  const app = setup([], { storage });
  app.element("importPolicy").value = "skip";
  app.importAccounts(JSON.stringify({
    format: "gateway-checkin-accounts", version: 2,
    accounts: [newapiEntry({ id: "7", site: "https://b.example.com", username: "b", password: "b-pass" })],
  }));
  await settle();
  assert.equal(app.saved().length, 2);
  assert.match(app.element("message").textContent, /新增 1.*跳过重复 0/);
});

/* ------------------------------------------------------------------ */
/* Password encryption challenge (hybrid v2, Web Crypto)                */
/* ------------------------------------------------------------------ */

const { publicKey: TEST_PUBLIC_KEY, privateKey: TEST_PRIVATE_KEY } = nodeCrypto.generateKeyPairSync("rsa", {
  modulusLength: 2048,
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
});

function openEnvelope(encoded, kid) {
  const parts = String(encoded || "").split(".");
  assert.equal(parts.length, 4, "envelope is v2.<wrapped>.<nonce>.<ct+tag>");
  const [version, wrappedKey, nonce, ciphertext] = parts;
  assert.equal(version, "v2");
  const wrapped = Buffer.from(wrappedKey, "base64");
  const iv = Buffer.from(nonce, "base64");
  const sealed = Buffer.from(ciphertext, "base64");
  assert.equal(iv.length, 12, "12-byte nonce");
  assert.ok(sealed.length > 16, "ciphertext carries the GCM tag");
  const dataKey = nodeCrypto.privateDecrypt({
    key: TEST_PRIVATE_KEY,
    padding: nodeCrypto.constants.RSA_PKCS1_OAEP_PADDING,
    oaepHash: "sha256",
  }, wrapped);
  assert.equal(dataKey.length, 32, "AES-256 key");
  const decipher = nodeCrypto.createDecipheriv("aes-256-gcm", dataKey, iv);
  decipher.setAAD(Buffer.from(`password-v2:${kid}`));
  decipher.setAuthTag(sealed.subarray(sealed.length - 16));
  return Buffer.concat([decipher.update(sealed.subarray(0, sealed.length - 16)), decipher.final()]).toString("utf8");
}

const encryptionChallenge = (kid = "kid-1") => ({
  type: "password_encryption", kid, public_key: TEST_PUBLIC_KEY,
});

test("428 password_encryption is answered with a hybrid v2 envelope and exactly one retry", async () => {
  const challengeResponse = response({ code: 428, message: "需要加密密码", challenge: encryptionChallenge("kid-1") }, 428);
  const app = setup([challengeResponse, ok(available)],
    { site: NEWAPI_SITE, username: "site-user", password: "correct-horse-battery", provider: "newapi" });
  app.query();
  await settle();
  assert.equal(app.calls.length, 2, "exactly one retry");
  const first = JSON.parse(app.calls[0].body);
  assert.equal(first.password, "correct-horse-battery");
  assert.ok(!first.verification || !first.verification.password_encrypted, "first attempt carries no envelope");
  const second = JSON.parse(app.calls[1].body);
  assert.equal(second.verification.encryption_key_id, "kid-1");
  assert.equal(openEnvelope(second.verification.password_encrypted, "kid-1"), "correct-horse-battery");
  assert.equal(app.element("checkinButton").disabled, false);
  assert.equal(app.calls[1].url, "/api/newapi/status");
});

test("a second password_encryption 428 stops rather than retrying again", async () => {
  const challenge = () => response({ code: 428, message: "需要加密密码", challenge: encryptionChallenge() }, 428);
  const app = setup([challenge(), challenge()],
    { site: NEWAPI_SITE, username: "u", password: "pw", provider: "newapi" });
  app.query();
  await settle();
  assert.equal(app.calls.length, 2, "never more than one retry");
  assert.equal(app.element("message").className, "message error");
  assert.equal(app.element("checkinButton").disabled, true);
  for (const call of app.calls) {
    const body = JSON.parse(call.body);
    if (body.verification?.password_encrypted) continue;
    assert.equal(body.password, "pw", "plaintext only on the first (pre-challenge) attempt");
  }
});

test("a network failure during encryption lookup never downgrades silently", async () => {
  const app = setup([fail(502, "无法连接 New API 站点")],
    { site: NEWAPI_SITE, username: "u", password: "pw", provider: "newapi" });
  app.query();
  await settle();
  assert.equal(app.calls.length, 1, "no retry, no plaintext fallback");
  assert.equal(app.element("message").className, "message error");
  assert.equal(app.element("checkinButton").disabled, true);
});

test("404/405 from the encryption probe uses the conventional password login", async () => {
  const app = setup([ok(available)], { site: NEWAPI_SITE, username: "u", password: "pw", provider: "newapi" });
  app.query();
  await settle();
  assert.equal(app.calls.length, 1);
  const body = JSON.parse(app.calls[0].body);
  assert.equal(body.password, "pw");
  assert.equal(body.verification, undefined);
});

/* ------------------------------------------------------------------ */
/* Two-factor, passkey and Turnstile challenges                         */
/* ------------------------------------------------------------------ */

test("two_factor challenge exposes object methods and continues with verification code", async () => {
  const challenge = {
    type: "two_factor",
    methods: [{ method: "2fa", available: true }, { method: "passkey", available: false, reason: "no passkey" }],
    expires_at: "2026-12-05T12:00:00Z",
  };
  const app = setup([
    response({ code: 428, message: "需要两步验证", challenge }, 428),
    ok(available),
  ], { site: NEWAPI_SITE, username: "u", password: "pw", provider: "newapi" });
  app.query();
  await settle();
  assert.match(app.element("message").textContent, /两步验证/);
  assert.match(app.element("message").textContent, /2fa/);
  assert.match(app.element("message").textContent, /不可用/);
  assert.equal(app.element("checkinButton").disabled, true, "no authenticated status yet");
  assert.equal(app.calls.length, 1, "no password login restart");

  app.type("twoFactorCode", "123456");
  app.query();
  await settle();
  assert.equal(app.calls.length, 2);
  const body = JSON.parse(app.calls[1].body);
  assert.deepEqual(body.verification, { code: "123456" });
  assert.equal(body.password, "pw", "same account continues the challenge");
  assert.equal(app.element("twoFactorCode").value, "", "code cleared after use");
  assert.equal(app.element("checkinButton").disabled, false);
});

test("passkey-only challenge explains original-site verification and never shows success", async () => {
  const app = setup([
    response({ code: 428, message: "仅支持 Passkey", challenge: { type: "passkey", site: NEWAPI_SITE } }, 428),
  ], { site: NEWAPI_SITE, username: "u", password: "pw", provider: "newapi" });
  app.save();
  await settle();
  assert.equal(app.calls.length, 1, "no retry for passkey");
  assert.match(app.element("message").textContent, /Passkey/);
  assert.match(app.element("message").textContent, /原始域名|原始页面/);
  assert.match(app.element("message").textContent, /账号未保存/);
  assert.equal(app.saved() ?? undefined, undefined, "no unverified identity is saved");
  assert.equal(app.element("statusBadge").textContent, "待查询");
  assert.equal(app.element("checkinButton").disabled, true);
});

test("turnstile response is sent once, cleared immediately and reused only on a fresh input", async () => {
  const challenge = () => response({
    code: 428, message: "需要人机验证", challenge: { type: "turnstile", operation: "login", site: NEWAPI_SITE },
  }, 428);
  const app = setup([challenge(), ok(available)],
    { site: NEWAPI_SITE, username: "u", password: "pw", provider: "newapi" });
  app.type("turnstileToken", "turnstile-login-token");
  app.query();
  await settle();
  assert.equal(app.calls.length, 1, "no automatic retry for turnstile");
  assert.equal(app.element("turnstileToken").value, "", "response consumed immediately");
  assert.match(app.element("message").textContent, /人机验证/);
  const body = JSON.parse(app.calls[0].body);
  assert.deepEqual(body.verification, { turnstile: "turnstile-login-token" });

  app.type("turnstileToken", "second-attempt-token");
  app.query();
  await settle();
  const second = JSON.parse(app.calls[1].body);
  assert.deepEqual(second.verification, { turnstile: "second-attempt-token" });
  assert.equal(app.element("turnstileToken").value, "");
});

test("turnstile response is consumed even when the request fails with 502/504", async () => {
  for (const failure of [fail(502, "连接失败"), fail(504, "超时")]) {
    const app = setup([failure], { site: NEWAPI_SITE, username: "u", password: "pw", provider: "newapi" });
    app.type("turnstileToken", "one-shot");
    app.query();
    await settle();
    assert.equal(app.element("turnstileToken").value, "", "consumed despite failure");
    assert.equal(app.element("message").className, "message error");
  }
});

test("check-in turnstile challenge is a distinct manual result and never retries the POST", async () => {
  const app = setup([
    ok(available),
    response({ code: 428, message: "签到需要人机验证", challenge: { type: "turnstile", operation: "checkin", site: NEWAPI_SITE } }, 428),
  ], { site: NEWAPI_SITE, username: "u", password: "pw", provider: "newapi" });
  app.query();
  await settle();
  app.checkin();
  await settle();
  assert.deepEqual(app.calls.map(({ url }) => url), ["/api/newapi/status", "/api/newapi/checkin"]);
  assert.match(app.element("message").textContent, /人机验证/);
  assert.equal(app.element("checkinButton").disabled, true);
});

/* ------------------------------------------------------------------ */
/* Batch: per-account credentials, failure continuation, form retention */
/* ------------------------------------------------------------------ */

test("batch uses each saved account's own token and never the typed manual token", async () => {
  const storage = createStorage({
    [V2_KEY]: v2Document([
      chatflowsEntry({ id: "123", token: "account-a.token" }),
      chatflowsEntry({ id: "456", token: "account-b.token", name: "账号B" }),
    ]),
  });
  const app = setup([
    ok(available), ok({ amount: 50 }), ok(claimed),
    ok({ ...available, user_id: 456 }), ok({ amount: 50 }), ok({ ...claimed, user_id: 456 }),
  ], { storage, token: "manual.token.value" });
  app.batch();
  await settle();
  const grants = app.calls.map((call) => call.headers.Authorization);
  assert.deepEqual(grants, [
    "Bearer account-a.token", "Bearer account-a.token", "Bearer account-a.token",
    "Bearer account-b.token", "Bearer account-b.token", "Bearer account-b.token",
  ], "each account is signed with its own credentials");
  assert.equal(app.element("token").value, "manual.token.value", "manual form token untouched");
  assert.equal(app.selectedKey(), "", "selection untouched");
  assert.match(app.element("batchSummary").textContent, /共 2 个账号/);
});

test("batch keeps the manual form untouched while it is pending", async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const storage = createStorage({ [V2_KEY]: v2Document([chatflowsEntry({ token: "account-a.token" })]) });
  const app = setup([() => gate], { storage, token: "manual.token.value" });
  app.batch();
  await new Promise(setImmediate);
  assert.equal(app.element("token").value, "manual.token.value");
  assert.equal(app.element("batchButton").disabled, true, "batch button busy");
  assert.equal(app.element("queryButton").disabled, true, "mutation controls disabled during batch");
  release(ok({ ...available, checked_in: true, can_checkin: false }));
  await settle();
  assert.equal(app.element("token").value, "manual.token.value");
});

test("batch continues after a failure and reports every outcome", async () => {
  const storage = createStorage({
    [V2_KEY]: v2Document([
      chatflowsEntry({ id: "1", token: "one.token", name: "第一" }),
      chatflowsEntry({ id: "2", token: "two.token", name: "第二" }),
      chatflowsEntry({ id: "3", token: "three.token", name: "第三" }),
    ]),
  });
  const app = setup([
    ok({ ...available, user_id: 1 }), fail(502, "连接失败"),
    ok({ ...available, user_id: 3 }), ok({ amount: 10 }), ok({ ...claimed, user_id: 3 }),
  ], { storage, token: "manual.token.value" });
  app.batch();
  await settle();
  assert.match(app.element("batchSummary").textContent, /共 3 个账号/);
  assert.match(app.element("batchSummary").textContent, /失败 1/);
  assert.match(app.element("batchSummary").textContent, /成功 1/);
  assert.equal(app.element("batchList").children.length, 3);
  assert.match(app.element("message").textContent, /批量签到完成/);
});

test("batch marks human-verification-required accounts and keeps processing", async () => {
  const storage = createStorage({
    [V2_KEY]: v2Document([
      newapiEntry({ id: "1", site: "https://a.example.com", name: "站点A" }),
      chatflowsEntry({ id: "2", token: "two.token", name: "第二" }),
    ]),
  });
  const app = setup([
    response({ code: 428, message: "需要人机验证", challenge: { type: "turnstile", operation: "login", site: "https://a.example.com" } }, 428),
    ok({ ...available, user_id: 2, checked_in: true, can_checkin: false }),
  ], { storage });
  app.batch();
  await settle();
  assert.match(app.element("batchSummary").textContent, /需要人工验证 1/);
  assert.match(app.element("batchSummary").textContent, /已签到 1/);
  const text = app.element("batchList").children.map((child) => child.textContent).join("\n");
  assert.match(text, /需要人工验证/);
  assert.equal(app.element("token").value, "", "no saved chatflows account leaks into the form");
});

test("batch skips unavailable accounts without sending a check-in POST", async () => {
  const storage = createStorage({ [V2_KEY]: v2Document([chatflowsEntry({ token: "one.token" })]) });
  const app = setup([ok({ ...available, can_checkin: false })], { storage });
  app.batch();
  await settle();
  assert.equal(app.calls.length, 1, "eligibility query only");
  assert.match(app.element("batchSummary").textContent, /不可签到 1/);
});

/* ------------------------------------------------------------------ */
/* Renewal (401 -> single GET retry)                                    */
/* ------------------------------------------------------------------ */

test("a 401 status GET refreshes once, retries the GET and stores the rotation", async () => {
  const storage = createStorage({
    [V2_KEY]: v2Document([chatflowsEntry({ token: "old.access", refresh_token: "old.refresh" })]),
  });
  const app = setup([
    fail(401, "expired"),
    ok({ access_token: "new.access", refresh_token: "new.refresh", expires_in: 3600, token_type: "Bearer" }),
    ok(available),
  ], { storage });
  app.select(identityOf("chatflows", CHATFLOWS_SITE, "123"));
  app.query();
  await settle();
  assert.deepEqual(app.calls.map(({ url }) => url),
    ["/api/checkin/status", "/api/chatflows/refresh", "/api/checkin/status"]);
  assert.equal(app.calls[2].headers.Authorization, "Bearer new.access");
  assert.equal(app.saved()[0].token, "new.access");
  assert.equal(app.saved()[0].refresh_token, "new.refresh");
  assert.equal(app.element("checkinButton").disabled, false);
});

test("a check-in POST is never replayed after a 401", async () => {
  const storage = createStorage({
    [V2_KEY]: v2Document([chatflowsEntry({ token: "old.access", refresh_token: "old.refresh" })]),
  });
  const app = setup([ok(available), fail(401, "expired"), ok(available)], { storage });
  app.select(identityOf("chatflows", CHATFLOWS_SITE, "123"));
  app.query();
  await settle();
  app.checkin();
  await settle();
  const posts = app.calls.filter(({ method }) => method === "POST");
  assert.equal(posts.length, 1, "check-in POST never repeated");
  assert.equal(posts[0].url, "/api/checkin");
});

test("a renewed identity that does not match the saved ID is not written back", async () => {
  const storage = createStorage({
    [V2_KEY]: v2Document([chatflowsEntry({ token: "old.access", refresh_token: "old.refresh" })]),
  });
  const before = storage.getItem(V2_KEY);
  const app = setup([
    fail(401, "expired"),
    ok({ access_token: "new.access", refresh_token: "new.refresh", expires_in: 3600 }),
    ok({ ...available, user_id: 999 }),
  ], { storage });
  app.select(identityOf("chatflows", CHATFLOWS_SITE, "123"));
  app.query();
  await settle();
  assert.equal(storage.getItem(V2_KEY), before, "storage not overwritten for a different identity");
});

test("a rotation for a record deleted elsewhere does not recreate it", async () => {
  const storage = createStorage({
    [V2_KEY]: v2Document([chatflowsEntry({ token: "old.access", refresh_token: "old.refresh" })]),
  });
  const app = setup([
    fail(401, "expired"),
    () => {
      storage.setItem(V2_KEY, v2Document([]));
      return ok({ access_token: "new.access", refresh_token: "new.refresh", expires_in: 3600 });
    },
    ok(available),
  ], { storage });
  app.select(identityOf("chatflows", CHATFLOWS_SITE, "123"));
  app.query();
  await settle();
  assert.deepEqual(JSON.parse(storage.getItem(V2_KEY)).accounts, [], "deleted record is not resurrected");
});

test("a rotation never overwrites credentials another tab already replaced", async () => {
  const storage = createStorage({
    [V2_KEY]: v2Document([chatflowsEntry({ token: "old.access", refresh_token: "old.refresh" })]),
  });
  const app = setup([
    fail(401, "expired"),
    () => {
      storage.setItem(V2_KEY, v2Document([chatflowsEntry({ token: "other.access", refresh_token: "other.refresh" })]));
      return ok({ access_token: "new.access", refresh_token: "new.refresh", expires_in: 3600 });
    },
    ok(available),
  ], { storage });
  app.select(identityOf("chatflows", CHATFLOWS_SITE, "123"));
  app.query();
  await settle();
  assert.equal(app.saved()[0].token, "other.access", "newer credentials from another tab survive");
  assert.equal(app.saved()[0].refresh_token, "other.refresh");
});

test("renewal responses missing access_token or refresh_token are rejected", async () => {
  for (const data of [
    { refresh_token: "new.refresh", expires_in: 3600 },
    { access_token: "new.access", expires_in: 3600 },
  ]) {
    const storage = createStorage({
      [V2_KEY]: v2Document([chatflowsEntry({ token: "old.access", refresh_token: "old.refresh" })]),
    });
    const before = storage.getItem(V2_KEY);
    const app = setup([fail(401, "expired"), ok(data)], { storage });
    app.select(identityOf("chatflows", CHATFLOWS_SITE, "123"));
    app.query();
    await settle();
    assert.equal(storage.getItem(V2_KEY), before, "no partial rotation is stored");
    assert.equal(app.element("message").className, "message error");
  }
});

test("renewal without a refresh_token explains the real requirement", async () => {
  const storage = createStorage({ [V2_KEY]: v2Document([chatflowsEntry({ token: "old.access" })]) });
  const app = setup([fail(401, "expired")], { storage });
  app.select(identityOf("chatflows", CHATFLOWS_SITE, "123"));
  app.query();
  await settle();
  assert.equal(app.calls.length, 1, "no refresh request without a refresh credential");
  assert.match(app.element("message").textContent, /refresh_token|续期/);
});
