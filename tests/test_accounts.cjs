"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const sourcePath = path.join(__dirname, "../public/accounts.js");
const source = fs.readFileSync(sourcePath, "utf8");
const Accounts = require(sourcePath);

const KEY = "gateway-checkin.accounts.v2";
const LEGACY_KEY = "chatflows-checkin.accounts.v1";
const SITE = "https://ai.chatflowsai.com";

// ---------------------------------------------------------------------------
// Fixtures and mocks
// ---------------------------------------------------------------------------

// Account field names stay literal (provider "chatflows"/"newapi" and the
// chatflows token field) because they are storage protocol identifiers, not
// product branding. Displayed errors never contain them.

function createStorage(seed = {}, options = {}) {
  const entries = new Map(Object.entries(seed));
  const record = {
    writes: 0,
    getItem(key) {
      if (options.failRead) throw new Error("read denied");
      return entries.has(key) ? entries.get(key) : null;
    },
    setItem(key, value) {
      record.writes += 1;
      if (options.failWrite) throw new Error("quota exceeded");
      entries.set(key, String(value));
    },
    removeItem(key) {
      entries.delete(key);
    },
    raw(key) {
      return entries.has(key) ? entries.get(key) : null;
    },
  };
  return record;
}

function chatflows(overrides = {}) {
  return {
    provider: "chatflows",
    site: SITE,
    id: "101",
    name: "主账号",
    email: "one@example.test",
    token: "access.token.value",
    ...overrides,
  };
}

function newapi(overrides = {}) {
  return {
    provider: "newapi",
    site: "https://api.example.test",
    id: "202",
    name: "备用站点",
    email: "two@example.test",
    username: "demo-user",
    password: "p@ss word!",
    ...overrides,
  };
}

function legacyDocument(accounts) {
  return JSON.stringify({ version: 1, accounts });
}

function portable(accounts, extra = {}) {
  return JSON.stringify({ format: "gateway-checkin-accounts", version: 2, accounts, ...extra });
}

function legacyAccount(overrides = {}) {
  return {
    id: "101",
    name: "主账号",
    email: "one@example.test",
    token: "access.token.value",
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Module surface
// ---------------------------------------------------------------------------

test("module exposes the documented API without requiring a DOM", () => {
  const expected = [
    "read", "write", "key", "normalizeSite", "validateAccount", "upsert", "remove",
    "parseImport", "merge", "exportText",
  ];
  for (const name of expected) assert.equal(typeof Accounts[name], "function", name);
  // No undocumented extras: the surface is exactly the agreed contract plus constants.
  const allowed = new Set([...expected, "STORAGE_KEY", "LEGACY_STORAGE_KEY", "EXPORT_FORMAT",
    "VERSION", "LEGACY_VERSION", "CHATFLOWS_SITE", "MAX_ACCOUNTS", "MAX_IMPORT_BYTES"]);
  for (const name of Object.keys(Accounts)) assert.ok(allowed.has(name), `unexpected export ${name}`);
  assert.equal(Accounts.STORAGE_KEY, KEY);
  assert.equal(Accounts.LEGACY_STORAGE_KEY, LEGACY_KEY);
  assert.equal(Accounts.EXPORT_FORMAT, "gateway-checkin-accounts");
  assert.equal(Accounts.VERSION, 2);
  assert.equal(Accounts.CHATFLOWS_SITE, SITE);
  assert.equal(Accounts.MAX_ACCOUNTS, 1000);
  assert.equal(Accounts.MAX_IMPORT_BYTES, 2 * 1024 * 1024);
  assert.ok(Object.isFrozen(Accounts));
});

test("loading the script in a bare context only publishes the global", () => {
  const context = { console };
  context.globalThis = context;
  vm.runInNewContext(source, context);
  const api = context.GatewayAccounts;
  assert.equal(typeof api.read, "function");
  assert.equal(typeof api.exportText, "function");
  // No DOM or network access happens at load time.
  assert.deepEqual(Object.keys(context).sort(), ["GatewayAccounts", "console", "globalThis"]);
});

// ---------------------------------------------------------------------------
// Site normalization
// ---------------------------------------------------------------------------

test("normalizeSite strips a trailing /api and trailing slashes", () => {
  const cases = [
    ["https://api.example.test", "https://api.example.test"],
    ["https://api.example.test/", "https://api.example.test"],
    ["https://api.example.test/api", "https://api.example.test"],
    ["https://api.example.test/api/", "https://api.example.test"],
    ["https://api.example.test/api//", "https://api.example.test"],
    ["https://api.example.test/API/", "https://api.example.test"],
    ["  https://api.example.test/gw/api//  ", "https://api.example.test/gw"],
    ["https://API.Example.test/Gw/", "https://api.example.test/Gw"],
    ["https://api.example.test:8443/sub/api", "https://api.example.test:8443/sub"],
    ["https://api.example.test:8443/sub/api/", "https://api.example.test:8443/sub"],
    ["https://api.example.test/gateway/", "https://api.example.test/gateway"],
    ["https://api.example.test/apix", "https://api.example.test/apix"],
    ["https://api.example.test/x/api/y", "https://api.example.test/x/api/y"],
  ];
  for (const [input, expected] of cases) {
    assert.equal(Accounts.normalizeSite(input), expected, input);
  }
});

test("normalizeSite requires an explicit scheme instead of inventing one", () => {
  for (const value of ["api.example.test", "api.example.test/api/", "localhost:3000",
    "127.0.0.1:8080", "[::1]:8080"]) {
    assert.throws(() => Accounts.normalizeSite(value), /https:\/\//, value);
  }
});

test("normalizeSite allows HTTP only for loopback development hosts", () => {
  assert.equal(Accounts.normalizeSite("http://localhost:3000/api/"), "http://localhost:3000");
  assert.equal(Accounts.normalizeSite("http://localhost"), "http://localhost");
  assert.equal(Accounts.normalizeSite("http://127.0.0.1:8080"), "http://127.0.0.1:8080");
  assert.equal(Accounts.normalizeSite("http://127.255.255.254/api"), "http://127.255.255.254");
  assert.equal(Accounts.normalizeSite("http://[::1]:8080/api"), "http://[::1]:8080");
  const rejected = [
    "http://api.example.test",
    "http://8.8.8.8",
    "http://8.8.8.8/api",
    "http://192.168.1.10",
    "http://10.0.0.5/api",
    "http://128.0.0.1",
    "http://0.0.0.0",
    "http://172.16.0.1:8080",
  ];
  for (const value of rejected) {
    assert.throws(() => Accounts.normalizeSite(value), /回环/, value);
  }
});

test("normalizeSite rejects credentials, query, fragment and malformed hosts", () => {
  const rejected = [
    "https://user:secret@api.example.test",
    "https://user@api.example.test",
    "https://api.example.test?token=1",
    "https://api.example.test/api?next=1",
    "https://api.example.test#fragment",
    "ftp://api.example.test",
    "javascript:alert(1)",
    "https://",
    "https://-bad-.example.test",
    "https://api..example.test",
    "//api.example.test",
    "not a url",
    "",
    "   ",
  ];
  for (const value of rejected) {
    assert.throws(() => Accounts.normalizeSite(value), TypeError, value);
  }
  for (const value of [null, undefined, 42, {}, []]) {
    assert.throws(() => Accounts.normalizeSite(value), TypeError);
  }
});

// ---------------------------------------------------------------------------
// Account validation
// ---------------------------------------------------------------------------

test("validateAccount copies accepted fields and drops unknown ones", () => {
  const input = {
    ...chatflows({ name: "备注", site: "https://ai.chatflowsai.com/api/" }),
    session: { cookies: "session=secret" },
    challenge: { type: "turnstile", flow_token: "abc" },
    lastStatus: { balance: 3 },
  };
  const accepted = Accounts.validateAccount(input);
  assert.deepEqual(accepted, {
    provider: "chatflows",
    site: SITE,
    id: "101",
    name: "备注",
    email: "one@example.test",
    token: "access.token.value",
  });
  assert.notEqual(accepted, input);
});

test("validateAccount enforces provider, ID, name and email bounds", () => {
  assert.throws(() => Accounts.validateAccount(null), TypeError);
  assert.throws(() => Accounts.validateAccount([]), TypeError);
  assert.throws(() => Accounts.validateAccount(chatflows({ provider: "other" })), /提供方/);
  assert.throws(() => Accounts.validateAccount(chatflows({ id: "0" })), /正整数/);
  assert.throws(() => Accounts.validateAccount(chatflows({ id: "0123" })), /正整数/);
  assert.throws(() => Accounts.validateAccount(chatflows({ id: "1.5" })), /正整数/);
  assert.throws(() => Accounts.validateAccount(chatflows({ id: "-7" })), /正整数/);
  assert.throws(() => Accounts.validateAccount(chatflows({ id: true })), /正整数/);
  assert.throws(() => Accounts.validateAccount(chatflows({ id: "1".repeat(21) })), /正整数/);
  assert.throws(() => Accounts.validateAccount(chatflows({ name: "x".repeat(61) })), /60/);
  assert.throws(() => Accounts.validateAccount(chatflows({ name: undefined })), /字符串/);
  assert.throws(() => Accounts.validateAccount(chatflows({ email: "x".repeat(255) })), /254/);
  assert.equal(Accounts.validateAccount(chatflows({ name: "x".repeat(60) })).name.length, 60);
  assert.equal(Accounts.validateAccount(chatflows({ email: "x".repeat(254) })).email.length, 254);
});

test("account IDs are positive integer strings and are never rounded", () => {
  // Numeric IDs are schema drift, not an accepted alternative.
  assert.throws(() => Accounts.validateAccount(chatflows({ id: 101 })), /正整数/);
  assert.throws(() => Accounts.validateAccount(newapi({ id: 202 })), /正整数/);
  assert.throws(() => Accounts.key({ provider: "chatflows", site: SITE, id: 101 }), /正整数/);
  // The 20-digit maximum stays byte-identical, even beyond Number.MAX_SAFE_INTEGER.
  const twenty = "99999999999999999999";
  assert.equal(Accounts.validateAccount(chatflows({ id: twenty })).id, twenty);
  assert.equal(Accounts.key(chatflows({ id: twenty })), JSON.stringify(["chatflows", SITE, twenty]));
  // No padding, signs, exponents or whitespace.
  for (const id of ["007", " 1", "1 ", "+1", "1e3", "0x10", "", "١٢"]) {
    assert.throws(() => Accounts.validateAccount(chatflows({ id })), /正整数/, id);
  }
});

test("chatflows accounts are pinned to the fixed service site", () => {
  assert.throws(() => Accounts.validateAccount(chatflows({ site: "https://other.example.test" })), /固定站点/);
  assert.equal(Accounts.validateAccount(chatflows({ site: "https://ai.chatflowsai.com/" })).site, SITE);
  assert.equal(
    Accounts.validateAccount(chatflows({ site: "https://ai.chatflowsai.com/api" })).site,
    SITE,
  );
  assert.equal(
    Accounts.validateAccount(chatflows({ site: "https://ai.chatflowsai.com/api/" })).site,
    SITE,
  );
});

test("chatflows accounts reject any custom base path on the service host", () => {
  const rejected = [
    "https://ai.chatflowsai.com/gw",
    "https://ai.chatflowsai.com/gw/api",
    "https://ai.chatflowsai.com/v2",
    "https://ai.chatflowsai.com:8443",
    "http://ai.chatflowsai.com",
    "https://ai.chatflowsai.com.evil.test",
    "https://evil.test/ai.chatflowsai.com",
  ];
  for (const site of rejected) {
    assert.throws(() => Accounts.validateAccount(chatflows({ site })), TypeError, site);
  }
});

test("chatflows token and refresh_token are validated and preserved", () => {
  assert.throws(() => Accounts.validateAccount(chatflows({ token: "" })), /访问令牌/);
  assert.throws(() => Accounts.validateAccount(chatflows({ token: "bad token" })), /访问令牌/);
  assert.throws(() => Accounts.validateAccount(chatflows({ token: "x".repeat(8193) })), /访问令牌/);
  assert.equal(Accounts.validateAccount(chatflows({ token: "x".repeat(8192) })).token.length, 8192);

  const withRefresh = Accounts.validateAccount(chatflows({ refresh_token: "refresh.token.value" }));
  assert.equal(withRefresh.refresh_token, "refresh.token.value");
  const withoutRefresh = Accounts.validateAccount(chatflows());
  assert.equal("refresh_token" in withoutRefresh, false);
  // A present key must always hold a valid token; null/undefined are rejected.
  assert.throws(() => Accounts.validateAccount(chatflows({ refresh_token: null })), /刷新令牌/);
  assert.throws(() => Accounts.validateAccount(chatflows({ refresh_token: undefined })), /刷新令牌/);

  for (const refresh of ["", "has space", "x".repeat(8193), 12, null]) {
    assert.throws(() => Accounts.validateAccount(chatflows({ refresh_token: refresh })), /刷新令牌/);
  }
});

test("newapi accounts require nonempty username and password", () => {
  const accepted = Accounts.validateAccount(newapi({ site: "https://api.example.test/api/" }));
  assert.deepEqual(accepted, {
    provider: "newapi",
    site: "https://api.example.test",
    id: "202",
    name: "备用站点",
    email: "two@example.test",
    username: "demo-user",
    password: "p@ss word!",
  });
  assert.throws(() => Accounts.validateAccount(newapi({ username: "" })), /用户名/);
  assert.throws(() => Accounts.validateAccount(newapi({ password: "" })), /密码/);
  assert.throws(() => Accounts.validateAccount(newapi({ password: "x".repeat(8193) })), /密码/);
  assert.throws(() => Accounts.validateAccount(newapi({ username: "x".repeat(8193) })), /用户名/);
  // The contract is nonempty and bounded only; other characters stay valid.
  assert.equal(Accounts.validateAccount(newapi({ password: "line\nbreak" })).password, "line\nbreak");
  assert.equal(Accounts.validateAccount(newapi({ password: "x".repeat(8192) })).password.length, 8192);
  // Chatflows-only fields never leak into a New API record.
  const accepted2 = Accounts.validateAccount(newapi({ token: "access.token.value" }));
  assert.equal("token" in accepted2, false);
  // New API uses the same site contract; the provider separates the identity.
  assert.equal(Accounts.validateAccount(newapi({ site: "http://localhost:8080/api" })).site,
    "http://localhost:8080");
  assert.throws(() => Accounts.validateAccount(newapi({ site: SITE, provider: undefined })), /提供方/);
});

test("New API may use the fixed service host; provider keeps identities apart", () => {
  const shared = Accounts.validateAccount(newapi({ site: SITE, id: "101" }));
  assert.equal(shared.site, SITE);
  assert.equal(shared.provider, "newapi");
  assert.notEqual(Accounts.key(shared), Accounts.key(chatflows({ id: "101" })));
  const merged = Accounts.merge([chatflows({ id: "101" })], [shared], "skip");
  assert.equal(merged.accounts.length, 2);
  assert.equal(merged.added, 1);
  assert.equal(merged.skipped, 0);
});

// ---------------------------------------------------------------------------
// Identity
// ---------------------------------------------------------------------------

test("identity is provider + normalized site + ID", () => {
  assert.equal(
    Accounts.key({ provider: "chatflows", site: SITE, id: "101" }),
    JSON.stringify(["chatflows", SITE, "101"]),
  );
  assert.equal(
    Accounts.key({ provider: "newapi", site: "https://api.example.test/api/", id: "7" }),
    JSON.stringify(["newapi", "https://api.example.test", "7"]),
  );
  // Site spelling differences do not create a second identity.
  assert.equal(
    Accounts.key({ provider: "newapi", site: "https://API.example.test/", id: "7" }),
    Accounts.key({ provider: "newapi", site: "https://api.example.test", id: "7" }),
  );
  assert.throws(() => Accounts.key({ provider: "chatflows", site: SITE, id: "x" }), TypeError);
  assert.throws(() => Accounts.key({ provider: "nope", site: SITE, id: "1" }), TypeError);
});

test("the same numeric ID on different providers or sites stays separate", () => {
  const a = chatflows({ id: "7" });
  const b = newapi({ id: "7" });
  const c = newapi({ id: "7", site: "https://second.example.test" });
  const identities = [Accounts.key(a), Accounts.key(b), Accounts.key(c)];
  assert.equal(new Set(identities).size, 3);

  const merged = Accounts.merge([a], [b, c], "skip");
  assert.equal(merged.accounts.length, 3);
  assert.equal(merged.added, 2);
  assert.equal(merged.skipped, 0);
});

// ---------------------------------------------------------------------------
// Storage: v2 read/write
// ---------------------------------------------------------------------------

test("read returns [] for empty storage and the validated v2 document otherwise", () => {
  assert.deepEqual(Accounts.read(createStorage()), []);

  const stored = [chatflows(), newapi()];
  const storage = createStorage({ [KEY]: JSON.stringify({ version: 2, accounts: stored, extra: true }) });
  const read = Accounts.read(storage);
  assert.deepEqual(read, stored);
  assert.equal(storage.writes, 0);
});

test("write stores the v2 document and returns the validated accounts", () => {
  const storage = createStorage();
  const written = Accounts.write(storage, [chatflows(), newapi()]);
  assert.equal(written.length, 2);
  const parsed = JSON.parse(storage.raw(KEY));
  assert.deepEqual(parsed, { version: 2, accounts: written });
  assert.equal(storage.raw(LEGACY_KEY), null);
});

test("damaged v2 storage is reported and never overwritten", () => {
  const damaged = [
    "{not json",
    "null",
    "[]",
    JSON.stringify({ version: 1, accounts: [] }),
    JSON.stringify({ version: 3, accounts: [] }),
    JSON.stringify({ version: 2 }),
    JSON.stringify({ version: 2, accounts: "no" }),
    JSON.stringify({ version: 2, accounts: [chatflows({ id: "0" })] }),
    JSON.stringify({ version: 2, accounts: [chatflows(), chatflows()] }),
  ];
  for (const raw of damaged) {
    const storage = createStorage({ [KEY]: raw });
    assert.throws(() => Accounts.read(storage), TypeError, raw);
    assert.throws(() => Accounts.write(storage, []), TypeError, raw);
    assert.equal(storage.raw(KEY), raw, "damaged data must survive");
    assert.equal(storage.writes, 0, "no write may happen for damaged data");
  }
});

test("writing performs exactly one setItem and never restores speculatively", () => {
  const storage = createStorage({ [KEY]: JSON.stringify({ version: 2, accounts: [chatflows()] }) });
  const calls = [];
  const originalSet = storage.setItem;
  storage.setItem = (key, value) => {
    calls.push(key);
    originalSet.call(storage, key, value);
  };
  // A spy that would catch the forbidden speculative cleanup.
  const deletes = [];
  storage.removeItem = (key) => {
    deletes.push(key);
  };
  Accounts.write(storage, [newapi()]);
  assert.deepEqual(calls, [KEY], "exactly one atomic write");
  assert.deepEqual(deletes, [], "no speculative removal");
  const stored = JSON.parse(storage.getItem(KEY)).accounts;
  assert.equal(stored.length, 1);
  assert.equal(stored[0].provider, "newapi");
  assert.equal(storage.writes, 1);
});

test("a failed write never deletes or restores another tab's value", () => {
  const previous = JSON.stringify({ version: 2, accounts: [chatflows()] });
  const storage = createStorage({ [KEY]: previous }, { failWrite: true });
  const deletes = [];
  storage.removeItem = (key) => {
    deletes.push(key);
  };
  assert.throws(() => Accounts.write(storage, [newapi()]), /保存失败/);
  assert.deepEqual(deletes, [], "no removeItem after a failed write");
  assert.equal(storage.getItem(KEY), previous);
  assert.equal(storage.writes, 1, "one attempted write, no retry");
});

test("unavailable storage raises a storage error without touching data", () => {
  assert.throws(() => Accounts.read(undefined), /存储/);
  assert.throws(() => Accounts.read({}), /存储/);
  assert.throws(() => Accounts.read(createStorage({}, { failRead: true })), /存储/);
  assert.throws(() => Accounts.write({ getItem: () => null }, []), /存储/);
});

// ---------------------------------------------------------------------------
// Storage: legacy v1 migration
// ---------------------------------------------------------------------------

test("a v1 document migrates to v2 once and keeps the legacy value", () => {
  const raw = legacyDocument([legacyAccount(), legacyAccount({ id: "102", token: "second.token.value" })]);
  const storage = createStorage({ [LEGACY_KEY]: raw });

  const read = Accounts.read(storage);
  assert.equal(read.length, 2);
  assert.deepEqual(read[0], {
    provider: "chatflows",
    site: SITE,
    id: "101",
    name: "主账号",
    email: "one@example.test",
    token: "access.token.value",
  });
  assert.deepEqual(JSON.parse(storage.raw(KEY)), { version: 2, accounts: read });
  assert.equal(storage.raw(LEGACY_KEY), raw, "v1 must remain as a rollback backup");

  // The second read uses v2 and never rewrites.
  const writes = storage.writes;
  assert.deepEqual(Accounts.read(storage), read);
  assert.equal(storage.writes, writes);
});

test("v2 wins over v1 and the legacy value is not consulted", () => {
  const v2 = [newapi()];
  const storage = createStorage({
    [KEY]: JSON.stringify({ version: 2, accounts: v2 }),
    [LEGACY_KEY]: legacyDocument([legacyAccount()]),
  });
  assert.deepEqual(Accounts.read(storage), v2);
  assert.equal(storage.writes, 0);
});

test("legacy entries keep an optional refresh_token through migration", () => {
  const raw = legacyDocument([
    legacyAccount(),
    legacyAccount({ id: "103", token: "third.token.value", refresh_token: "refresh.third.value" }),
  ]);
  const storage = createStorage({ [LEGACY_KEY]: raw });
  const read = Accounts.read(storage);
  assert.equal("refresh_token" in read[0], false);
  assert.equal(read[1].refresh_token, "refresh.third.value");
  assert.equal(JSON.parse(storage.raw(KEY)).accounts[1].refresh_token, "refresh.third.value");
});

test("an invalid legacy entry aborts the whole migration without writing", () => {
  const damaged = [
    "{broken",
    JSON.stringify({ version: 2, accounts: [] }),
    JSON.stringify({ version: 1 }),
    legacyDocument([legacyAccount(), legacyAccount({ id: "0" })]),
    legacyDocument([legacyAccount(), legacyAccount({ id: "0", token: "second.token.value" })]),
    legacyDocument([legacyAccount(), legacyAccount({ id: "106", token: "bad token" })]),
    legacyDocument([legacyAccount(), legacyAccount({ id: "102" })]),
    legacyDocument([legacyAccount(), legacyAccount({ id: "104", provider: "newapi" })]),
    legacyDocument([legacyAccount(), legacyAccount({ id: "103", token: "x.y.z", refresh_token: "" })]),
    legacyDocument([legacyAccount(), legacyAccount({ id: "105", site: "https://other.example.test" })]),
    legacyDocument([legacyAccount(), null]),
  ];
  for (const raw of damaged) {
    const storage = createStorage({ [LEGACY_KEY]: raw });
    assert.throws(() => Accounts.read(storage), TypeError, raw.slice(0, 80));
    assert.equal(storage.raw(LEGACY_KEY), raw);
    assert.equal(storage.raw(KEY), null);
    assert.equal(storage.writes, 0);
  }
});

test("a legacy entry carrying the fixed service site is accepted after normalization", () => {
  const raw = legacyDocument([
    legacyAccount(),
    legacyAccount({ id: "107", token: "legacy.site.token", site: "https://ai.chatflowsai.com/api/" }),
  ]);
  const storage = createStorage({ [LEGACY_KEY]: raw });
  const read = Accounts.read(storage);
  assert.equal(read.length, 2);
  assert.equal(read[1].site, SITE);
  assert.equal(read[1].token, "legacy.site.token");
  assert.equal(storage.raw(LEGACY_KEY), raw);
});

test("a legacy document is validated before the first v2 write", () => {
  const raw = legacyDocument([legacyAccount({ token: "" })]);
  const storage = createStorage({ [LEGACY_KEY]: raw });
  assert.throws(() => Accounts.write(storage, [newapi()]), TypeError);
  assert.equal(storage.raw(LEGACY_KEY), raw);
  assert.equal(storage.raw(KEY), null);
  assert.equal(storage.writes, 0);
});

test("writing over a valid legacy document keeps the backup and the new accounts", () => {
  const raw = legacyDocument([legacyAccount()]);
  const storage = createStorage({ [LEGACY_KEY]: raw });
  const written = Accounts.write(storage, [newapi()]);
  assert.deepEqual(JSON.parse(storage.raw(KEY)).accounts, written);
  assert.equal(storage.raw(LEGACY_KEY), raw);
});

test("a failed reread aborts the write instead of overwriting foreign data", () => {
  const raw = legacyDocument([legacyAccount({ token: "" })]);
  const storage = createStorage({ [LEGACY_KEY]: raw });
  assert.throws(() => Accounts.write(storage, [newapi()]), TypeError);
  assert.equal(storage.raw(LEGACY_KEY), raw);
  assert.equal(storage.raw(KEY), null);
  assert.equal(storage.writes, 0);
});

// ---------------------------------------------------------------------------
// Collection helpers
// ---------------------------------------------------------------------------

test("upsert appends new identities and replaces existing ones", () => {
  const start = [chatflows()];
  const appended = Accounts.upsert(start, newapi());
  assert.equal(appended.length, 2);

  const replaced = Accounts.upsert(start, chatflows({ token: "new.token.value", name: "改名" }));
  assert.equal(replaced.length, 1);
  assert.equal(replaced[0].token, "new.token.value");
  assert.equal(replaced[0].name, "改名");
  assert.equal(start[0].token, "access.token.value", "input array is not mutated");
  assert.throws(() => Accounts.upsert(start, chatflows({ id: "0" })), TypeError);
});

test("upsert enforces the account limit", () => {
  const full = Array.from({ length: Accounts.MAX_ACCOUNTS }, (_, index) =>
    chatflows({ id: String(index + 1), token: `token.${index}` }));
  assert.equal(Accounts.upsert(full, chatflows({ id: "1" })).length, Accounts.MAX_ACCOUNTS);
  assert.throws(() => Accounts.upsert(full, newapi()), /1000/);
});

test("remove deletes exactly one identity", () => {
  const start = [chatflows({ id: "7" }), newapi({ id: "7" })];
  const afterFirst = Accounts.remove(start, Accounts.key(start[0]));
  assert.equal(afterFirst.length, 1);
  assert.equal(afterFirst[0].provider, "newapi");
  assert.throws(() => Accounts.remove(start, Accounts.key(chatflows({ id: "999" }))), /没有找到/);
  assert.throws(() => Accounts.remove(start, 5), TypeError);
});

test("credential edits flow through upsert and keep the identity", () => {
  const start = [chatflows(), newapi()];
  const rotated = Accounts.upsert(start, {
    ...start[0],
    token: "rotated.token.value",
    refresh_token: "rotated.refresh.value",
  });
  assert.equal(rotated.length, 2);
  assert.equal(rotated[0].token, "rotated.token.value");
  assert.equal(rotated[0].refresh_token, "rotated.refresh.value");
  assert.equal(Accounts.key(rotated[0]), Accounts.key(start[0]));
  assert.deepEqual(rotated[1], start[1]);
  assert.equal(start[0].token, "access.token.value");
  // Editing the site creates a different identity rather than mutating one.
  const moved = Accounts.upsert(start, { ...start[1], site: "https://moved.example.test" });
  assert.equal(moved.length, 3);
});

// ---------------------------------------------------------------------------
// Import
// ---------------------------------------------------------------------------

test("parseImport validates a portable document", () => {
  const accounts = [chatflows(), newapi()];
  assert.deepEqual(Accounts.parseImport(portable(accounts)), accounts);
  assert.deepEqual(Accounts.parseImport(portable([])), []);
});

test("parseImport rejects unknown format, version and structure", () => {
  const rejected = [
    "{}",
    "[]",
    "null",
    "{broken",
    JSON.stringify({ version: 2, accounts: [] }),
    JSON.stringify({ format: "other", version: 2, accounts: [] }),
    JSON.stringify({ format: "gateway-checkin-accounts", version: 1, accounts: [] }),
    JSON.stringify({ format: "gateway-checkin-accounts", version: 3, accounts: [] }),
    JSON.stringify({ format: "gateway-checkin-accounts", version: 2 }),
    JSON.stringify({ format: "gateway-checkin-accounts", version: 2, accounts: {} }),
    legacyDocument([legacyAccount()]),
  ];
  for (const text of rejected) {
    assert.throws(() => Accounts.parseImport(text), TypeError, text.slice(0, 60));
  }
  assert.throws(() => Accounts.parseImport(null), TypeError);
  assert.throws(() => Accounts.parseImport(undefined), TypeError);
});

test("parseImport rejects any invalid or duplicate entry as a whole", () => {
  assert.throws(() => Accounts.parseImport(portable([chatflows(), chatflows({ id: "0" })])), /第 2 个账号/);
  assert.throws(() => Accounts.parseImport(portable([chatflows(), chatflows()])), /重复/);
  assert.throws(
    () => Accounts.parseImport(portable([newapi(), newapi({ site: "https://API.example.test/" })])),
    /重复/,
  );
  assert.throws(() => Accounts.parseImport(portable([{ ...newapi(), provider: "other" }])), /提供方/);
  const oversize = Array.from({ length: Accounts.MAX_ACCOUNTS + 1 }, (_, index) => chatflows({ id: String(index + 1) }));
  assert.throws(() => Accounts.parseImport(portable(oversize)), /1000/);
});

test("parseImport enforces the 2 MiB limit before parsing", () => {
  const filler = "x".repeat(Accounts.MAX_IMPORT_BYTES + 1);
  const oversize = JSON.stringify({ format: "gateway-checkin-accounts", version: 2, accounts: [], padding: filler });
  assert.ok(oversize.length > Accounts.MAX_IMPORT_BYTES);
  assert.throws(() => Accounts.parseImport(oversize), /2 MiB/);

  // Multibyte characters count by encoded bytes, not code units.
  const multibyte = JSON.stringify({ format: "gateway-checkin-accounts", version: 2, accounts: [],
    padding: "\u4e00".repeat(Accounts.MAX_IMPORT_BYTES / 3 + 10) });
  assert.throws(() => Accounts.parseImport(multibyte), /2 MiB/);
});

// ---------------------------------------------------------------------------
// Merge policies
// ---------------------------------------------------------------------------

test("merge keeps existing records under the skip policy", () => {
  const existing = [chatflows()];
  const incoming = [chatflows({ token: "incoming.token.value" }), newapi()];
  const result = Accounts.merge(existing, incoming, "skip");
  assert.equal(result.added, 1);
  assert.equal(result.updated, 0);
  assert.equal(result.skipped, 1);
  assert.equal(result.accounts.length, 2);
  assert.equal(result.accounts[0].token, "access.token.value");
});

test("merge replaces existing records under the replace policy", () => {
  const existing = [chatflows()];
  const incoming = [chatflows({ token: "incoming.token.value", name: "新备注" })];
  const result = Accounts.merge(existing, incoming, "replace");
  assert.equal(result.added, 0);
  assert.equal(result.updated, 1);
  assert.equal(result.skipped, 0);
  assert.equal(result.accounts[0].token, "incoming.token.value");
  assert.equal(result.accounts[0].name, "新备注");
  assert.equal(existing[0].token, "access.token.value");
});

test("merge rejects an unsupported policy and invalid inputs", () => {
  assert.throws(() => Accounts.merge([], [], "overwrite"), /策略/);
  assert.throws(() => Accounts.merge([], [], undefined), /策略/);
  assert.throws(() => Accounts.merge([], [chatflows({ id: "0" })], "skip"), TypeError);
  assert.throws(() => Accounts.merge([chatflows(), chatflows()], [], "skip"), /重复/);
});

test("merge respects the account limit across both sides", () => {
  const existing = Array.from({ length: Accounts.MAX_ACCOUNTS }, (_, index) =>
    chatflows({ id: String(index + 1), token: `token.${index}` }));
  // Duplicates never grow the collection, so the limit is not breached.
  assert.equal(Accounts.merge(existing, [chatflows({ id: "1" })], "skip").skipped, 1);
  assert.equal(Accounts.merge(existing, [chatflows({ id: "1" })], "replace").updated, 1);
  assert.throws(() => Accounts.merge(existing, [newapi()], "skip"), /1000/);
});

test("an import is validated in full before the caller writes anything", () => {
  const raw = JSON.stringify({ version: 2, accounts: [chatflows()] });
  const storage = createStorage({ [KEY]: raw });
  // The documented frontend flow: reread, parseImport, merge, then one write.
  const current = Accounts.read(storage);
  const incoming = Accounts.parseImport(portable([chatflows({ name: "更新" }), newapi()]));
  const result = Accounts.merge(current, incoming, "replace");
  assert.deepEqual(
    { added: result.added, updated: result.updated, skipped: result.skipped },
    { added: 1, updated: 1, skipped: 0 },
  );
  Accounts.write(storage, result.accounts);
  const stored = JSON.parse(storage.raw(KEY)).accounts;
  assert.equal(stored.length, 2);
  assert.equal(stored[0].name, "更新");
  assert.equal(stored[1].provider, "newapi");
});

test("an invalid import never reaches storage", () => {
  const raw = JSON.stringify({ version: 2, accounts: [chatflows()] });
  const storage = createStorage({ [KEY]: raw });
  assert.throws(() => Accounts.parseImport(portable([newapi(), newapi()])), /重复/);
  assert.equal(storage.writes, 0);
  assert.equal(storage.raw(KEY), raw);
});

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------

test("exportText produces a portable document with the format marker", () => {
  const accounts = [chatflows({ refresh_token: "refresh.token.value" }), newapi()];
  const text = Accounts.exportText(accounts);
  const parsed = JSON.parse(text);
  assert.equal(parsed.format, "gateway-checkin-accounts");
  assert.equal(parsed.version, 2);
  assert.deepEqual(parsed.accounts, accounts);
  assert.deepEqual(Accounts.parseImport(text), accounts);
});

test("export redacts session state and challenge material", () => {
  const dirty = {
    ...chatflows({ refresh_token: "refresh.token.value" }),
    session: { cookie: "new_api_refresh=secret", sid: "s-1" },
    challenge: { type: "password_encryption", kid: "k1", public_key: "RSA" },
    flow_token: "flow-1",
    turnstile: "turnstile-1",
    verification: { password_encrypted: "v2.x.y.z", encryption_key_id: "k1" },
    lastStatus: { balance: 12, checked_in: true },
    token_expires_at: "2030-01-01T00:00:00Z",
  };
  const text = Accounts.exportText([dirty]);
  for (const leaked of ["new_api_refresh", "flow-1", "turnstile-1", "password_encrypted",
    "public_key", "lastStatus", "token_expires_at", "sid"]) {
    assert.equal(text.includes(leaked), false, leaked);
  }
  const exported = JSON.parse(text).accounts[0];
  assert.deepEqual(Object.keys(exported).sort(),
    ["email", "id", "name", "provider", "refresh_token", "site", "token"]);
});

test("export never carries immutable snapshot state from a batch run", () => {
  const text = Accounts.exportText([newapi()]);
  const parsed = JSON.parse(text);
  assert.deepEqual(Object.keys(parsed).sort(), ["accounts", "format", "version"]);
  assert.equal(JSON.stringify(parsed).includes("result"), false);
});

test("exportText rejects invalid accounts instead of silently dropping them", () => {
  assert.throws(() => Accounts.exportText([chatflows({ id: "0" })]), TypeError);
  assert.throws(() => Accounts.exportText(null), TypeError);
});

// ---------------------------------------------------------------------------
// Round trip
// ---------------------------------------------------------------------------

test("a full round trip keeps provider, site, ID and credentials", () => {
  const storage = createStorage({ [LEGACY_KEY]: legacyDocument([legacyAccount()]) });
  const migrated = Accounts.read(storage);
  const withNew = Accounts.upsert(migrated, newapi({ site: "http://localhost:8080/api/" }));
  Accounts.write(storage, withNew);

  const exported = Accounts.exportText(Accounts.read(storage));
  const target = createStorage();
  for (const account of Accounts.parseImport(exported)) {
    Accounts.write(target, Accounts.upsert(Accounts.read(target), account));
  }
  assert.deepEqual(Accounts.read(target), Accounts.read(storage));
  assert.equal(Accounts.read(target)[1].site, "http://localhost:8080");
});

test("whitespace inside a site URL is rejected rather than silently encoded", () => {
  assert.throws(() => Accounts.validateAccount(newapi({ site: "https://api.example.test/gw x" })), /空白/);
  assert.throws(() => Accounts.normalizeSite("https://api.example.test/gw\u00a0x"), /空白/);
  assert.equal(Accounts.normalizeSite("https://api.example.test/gw%20x"), "https://api.example.test/gw%20x");
});

test("a batch snapshot can be re-validated without mutating stored state", () => {
  const snapshot = [chatflows(), newapi()];
  const frozenCopy = JSON.parse(JSON.stringify(snapshot));
  snapshot.forEach((account) => Accounts.validateAccount(account));
  assert.deepEqual(JSON.parse(JSON.stringify(snapshot)), frozenCopy);
  assert.equal(Accounts.key(snapshot[0]), Accounts.key(frozenCopy[0]));
});


