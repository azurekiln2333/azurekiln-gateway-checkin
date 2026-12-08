import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createApp } from "../server/index.js";

function tempApp() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "gc-transfer-"));
  const config = {
    host: "127.0.0.1", port: 0, dataDir, webDir: path.join(dataDir, "web"), adminPassword: "",
    secretKey: "", timezone: "Asia/Shanghai", renewAheadMinutes: 30, renewIntervalMinutes: 10, requestTimeoutMs: 5000,
  };
  const quiet = { log() {}, warn() {}, error() {} };
  return { app: createApp({ config, fetchImpl: async () => new Response("not used", { status: 503 }), log: quiet }), dataDir };
}

async function listen(app) {
  await new Promise((resolve) => app.server.listen(0, "127.0.0.1", resolve));
  const { port } = app.server.address();
  const call = async (method, pathname, body) => {
    const response = await fetch(`http://127.0.0.1:${port}${pathname}`, {
      method,
      headers: body === undefined ? {} : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { response, status: response.status, data: await response.json() };
  };
  return { call, close: () => new Promise((resolve) => app.server.close(resolve)) };
}

const oldV2 = {
  format: "gateway-checkin-accounts",
  version: 2,
  accounts: [
    {
      provider: "chatflows",
      site: "https://ai.chatflowsai.com",
      id: "42",
      name: "Chatflows 主号",
      email: "chat@example.invalid",
      token: "access-chatflows-42",
      refresh_token: "refresh-chatflows-42",
    },
    {
      provider: "newapi",
      site: "https://agent.example.invalid/api",
      id: "7",
      name: "Agent 主号",
      email: "agent@example.invalid",
      username: "agent-user",
      password: "newapi-password-7",
    },
  ],
};

async function importFile(http, document, policy = "skip") {
  return http.call("POST", "/api/import", { file: JSON.stringify(document), policy });
}

test("imports old v2 records into the two gateway/site/account hierarchy", async () => {
  const { app } = tempApp();
  const http = await listen(app);
  try {
    const result = await importFile(http, oldV2);
    assert.equal(result.status, 200, JSON.stringify(result.data));
    assert.equal(result.data.added, 2);
    assert.equal(result.data.updated, 0);
    assert.equal(result.data.skipped, 0);

    const state = (await http.call("GET", "/api/state")).data;
    assert.deepEqual(state.sites.map(({ gateway, baseUrl }) => ({ gateway, baseUrl })), [
      { gateway: "sub2api", baseUrl: "https://ai.chatflowsai.com" },
      { gateway: "newapi", baseUrl: "https://agent.example.invalid" },
    ]);
    const sub = state.accounts.find((account) => account.userId === "42");
    const newApi = state.accounts.find((account) => account.userId === "7");
    assert.equal(sub.authMode, "token");
    assert.equal(sub.has.accessToken, true);
    assert.equal(sub.has.refreshToken, true);
    assert.equal(newApi.authMode, "password");
    assert.equal(newApi.username, "agent-user");
    assert.equal(newApi.has.password, true);
    assert.equal(newApi.siteId !== sub.siteId, true);
  } finally {
    await http.close();
  }
});

test("rejects an invalid record as a whole and leaves state unchanged", async () => {
  const { app, dataDir } = tempApp();
  const http = await listen(app);
  try {
    const first = await importFile(http, oldV2);
    assert.equal(first.status, 200, JSON.stringify(first.data));
    // `meta.now` changes on every read, so compare the data that must not move.
    const snapshot = async () => {
      const { meta, ...rest } = (await http.call("GET", "/api/state")).data;
      assert.ok(meta);
      return JSON.stringify(rest);
    };
    const beforeState = await snapshot();
    const beforeDisk = fs.readFileSync(path.join(dataDir, "state.json"), "utf8");
    const invalid = {
      ...oldV2,
      accounts: [...oldV2.accounts, {
        provider: "newapi",
        site: "https://runanytime.example.invalid",
        id: "8",
        name: "非法记录",
        email: "invalid@example.invalid",
        username: "invalid-user",
      }],
    };
    const result = await importFile(http, invalid, "replace");
    assert.equal(result.status, 400);
    assert.match(result.data.error.message, /未导入|无效|密码/);
    assert.equal(await snapshot(), beforeState);
    assert.equal(fs.readFileSync(path.join(dataDir, "state.json"), "utf8"), beforeDisk);
  } finally {
    await http.close();
  }
});

test("exports credentials only through the explicit export endpoint and never through state", async () => {
  const { app } = tempApp();
  const http = await listen(app);
  try {
    const imported = await importFile(http, oldV2);
    assert.equal(imported.status, 200, JSON.stringify(imported.data));
    const exported = await http.call("GET", "/api/export");
    assert.equal(exported.status, 200);
    assert.match(exported.response.headers.get("content-disposition"), /attachment/);
    assert.equal(exported.data.format, "gateway-checkin-accounts");
    assert.equal(exported.data.version, 2);
    assert.equal(exported.data.accounts[0].token, "access-chatflows-42");
    assert.equal(exported.data.accounts[0].refresh_token, "refresh-chatflows-42");
    assert.equal(exported.data.accounts[1].password, "newapi-password-7");

    const stateText = JSON.stringify((await http.call("GET", "/api/state")).data);
    for (const secret of ["access-chatflows-42", "refresh-chatflows-42", "newapi-password-7"]) {
      assert.equal(stateText.includes(secret), false, `state leaks ${secret}`);
    }
  } finally {
    await http.close();
  }
});

test("export round-trips through import into a fresh instance", async () => {
  const source = tempApp();
  const sourceHttp = await listen(source.app);
  let exported;
  try {
    const imported = await importFile(sourceHttp, oldV2);
    assert.equal(imported.status, 200, JSON.stringify(imported.data));
    exported = await sourceHttp.call("GET", "/api/export");
    assert.equal(exported.status, 200);
  } finally {
    await sourceHttp.close();
  }

  const { app } = tempApp();
  const http = await listen(app);
  try {
    const result = await importFile(http, exported.data);
    assert.equal(result.status, 200, JSON.stringify(result.data));
    assert.equal(result.data.added, 2);
    const state = (await http.call("GET", "/api/state")).data;
    assert.deepEqual(state.sites.map(({ gateway, baseUrl }) => ({ gateway, baseUrl })), [
      { gateway: "sub2api", baseUrl: "https://ai.chatflowsai.com" },
      { gateway: "newapi", baseUrl: "https://agent.example.invalid" },
    ]);
    assert.equal(state.accounts.find((account) => account.userId === "42").has.refreshToken, true);
    assert.equal(state.accounts.find((account) => account.userId === "7").has.password, true);
  } finally {
    await http.close();
  }
});

test("import rejects malformed documents and size limits without writing", async () => {
  const { app, dataDir } = tempApp();
  const http = await listen(app);
  try {
    const beforeDisk = fs.existsSync(path.join(dataDir, "state.json"))
      ? fs.readFileSync(path.join(dataDir, "state.json"), "utf8") : "";
    const tooMany = {
      ...oldV2,
      accounts: Array.from({ length: 1001 }, (_, index) => ({ ...oldV2.accounts[0], id: String(index + 1) })),
    };
    for (const [label, payload, expected] of [
      ["not json", "{oops", /未导入|无效/],
      ["wrong format", { ...oldV2, format: "other-tool" }, /未导入|格式/],
      ["wrong version", { ...oldV2, version: 3 }, /未导入|版本/],
      ["unsupported provider", { ...oldV2, accounts: [{ ...oldV2.accounts[0], provider: "gogo" }] }, /未导入|无效/],
      ["duplicate identity", { ...oldV2, accounts: [oldV2.accounts[0], oldV2.accounts[0]] }, /未导入|重复/],
      ["too many accounts", tooMany, /未导入|1000/],
    ]) {
      const result = await http.call("POST", "/api/import", { file: typeof payload === "string" ? payload : JSON.stringify(payload), policy: "skip" });
      assert.equal(result.status, 400, `${label} should be rejected`);
      assert.match(result.data.error.message, expected, label);
    }
    const oversized = await http.call("POST", "/api/import", { file: "{\"pad\":\"" + "a".repeat(2 * 1024 * 1024) + "\"}", policy: "skip" });
    assert.equal(oversized.status, 400);
    assert.match(oversized.data.error.message, /2 MiB|未导入/);
    const afterDisk = fs.existsSync(path.join(dataDir, "state.json"))
      ? fs.readFileSync(path.join(dataDir, "state.json"), "utf8") : "";
    assert.equal(afterDisk, beforeDisk, "a rejected import must not touch state.json");
    const state = (await http.call("GET", "/api/state")).data;
    assert.equal(state.sites.length, 0);
    assert.equal(state.accounts.length, 0);
  } finally {
    await http.close();
  }
});

test("export uses the upstream account id so its own output re-imports", async () => {
  const { app } = tempApp();
  const http = await listen(app);
  try {
    await importFile(http, oldV2);
    const accounts = (await http.call("GET", "/api/state")).data.accounts;
    // Simulate a verified account: the upstream id wins over the local id.
    app.store.account(accounts[0].id).identity = { userId: "42", email: "chat@example.invalid", username: "" };
    const exported = await http.call("GET", "/api/export");
    assert.deepEqual(exported.data.accounts.map((item) => item.id).sort(), ["42", "7"]);

    // A local (unverified) id still round-trips instead of failing the import.
    const unverified = app.store.account(accounts[1].id);
    unverified.identity = null;
    unverified.userId = "";
    const second = await http.call("GET", "/api/export");
    assert.equal(second.data.accounts.find((item) => item.provider === "newapi").id, accounts[1].id);
    const roundTrip = await importFile(http, second.data, "replace");
    assert.equal(roundTrip.status, 200, JSON.stringify(roundTrip.data));
    assert.equal(roundTrip.data.added, 0, "both records already exist");
    assert.equal(roundTrip.data.updated, 2);
    const after = (await http.call("GET", "/api/state")).data.accounts;
    assert.equal(after.length, 2, "a round-trip never duplicates accounts");
  } finally {
    await http.close();
  }
});

test("round-trips both gateways and auth modes without dropping credential capability", async () => {
  const source = tempApp();
  const target = tempApp();
  const sourceHttp = await listen(source.app);
  const targetHttp = await listen(target.app);
  try {
    const totp = "JBSWY3DPEHPK3PXP";
    const entries = [];
    for (const provider of ["chatflows", "newapi"]) {
      for (const auth_mode of ["password", "token"]) {
        const id = String(entries.length + 10);
        entries.push({
          provider, auth_mode, site: `https://${provider}.example.invalid`, id,
          name: `${provider}-${auth_mode}`, email: `mail-${id}@example.invalid`, username: `user-${id}`,
          password: ` exact password ${id} `, token: `access-${id}`, refresh_token: `refresh-${id}`, totp,
        });
      }
    }
    const imported = await importFile(sourceHttp, { ...oldV2, accounts: entries });
    assert.equal(imported.status, 200, JSON.stringify(imported.data));
    const exported = (await sourceHttp.call("GET", "/api/export")).data;
    const roundTrip = await importFile(targetHttp, exported);
    assert.equal(roundTrip.status, 200, JSON.stringify(roundTrip.data));
    for (const entry of entries) {
      const account = target.app.store.accounts.find((item) => item.userId === entry.id);
      assert.ok(account);
      assert.equal(account.authMode, entry.auth_mode);
      assert.equal(account.username, entry.username);
      const secrets = target.app.store.secrets(account);
      assert.equal(secrets.password, entry.password);
      assert.equal(secrets.accessToken, entry.token);
      assert.equal(secrets.refreshToken, entry.refresh_token);
      assert.equal(secrets.totp, totp);
    }
    const text = JSON.stringify((await targetHttp.call("GET", "/api/state")).data);
    for (const entry of entries) for (const field of ["password", "token", "refresh_token", "totp"]) {
      assert.equal(text.includes(entry[field]), false);
    }
  } finally {
    await sourceHttp.close();
    await targetHttp.close();
  }
});

test("imports legacy labels and passwords byte-for-byte within their original limits", async () => {
  const { app } = tempApp();
  const http = await listen(app);
  try {
    for (const length of [40, 41, 60]) {
      const raw = { ...oldV2.accounts[1], id: String(length), username: `legacy-${length}`, name: "名".repeat(length), password: "  保留 空格\t " };
      const result = await importFile(http, { ...oldV2, accounts: [raw] });
      assert.equal(result.status, 200, JSON.stringify(result.data));
      const account = app.store.accounts.find((item) => item.userId === String(length));
      assert.equal(account.label, raw.name);
      assert.equal(app.store.secrets(account).password, raw.password);
    }
  } finally {
    await http.close();
  }
});

test("imports legacy New API usernames with the exact original 1–8192 contract", async () => {
  const { app } = tempApp();
  const http = await listen(app);
  try {
    for (const [index, username] of [" ", "  exact username  ", "u".repeat(255), "u".repeat(8192)].entries()) {
      const id = String(index + 200);
      const result = await importFile(http, { ...oldV2, accounts: [{ ...oldV2.accounts[1], id, username }] });
      assert.equal(result.status, 200, JSON.stringify(result.data));
      assert.equal(app.store.accounts.find((account) => account.userId === id).username, username);
      const exported = await http.call("GET", "/api/export");
      assert.equal(exported.data.accounts.find((account) => account.id === id).username, username);
    }
    for (const username of ["", "u".repeat(8193)]) {
      const before = JSON.stringify(app.store.state);
      const result = await importFile(http, { ...oldV2, accounts: [{ ...oldV2.accounts[1], id: "999", username }] });
      assert.equal(result.status, 400);
      assert.equal(JSON.stringify(app.store.state), before);
    }
  } finally {
    await http.close();
  }
});

test("import duplicate policy is site plus user identity, not provider alone", async () => {
  const { app } = tempApp();
  const http = await listen(app);
  try {
    const first = await importFile(http, oldV2);
    assert.equal(first.status, 200, JSON.stringify(first.data));
    const replacement = {
      ...oldV2,
      accounts: [{
        ...oldV2.accounts[0],
        name: "替换后的备注",
        token: "replacement-chatflows-42",
      }],
    };
    const result = await importFile(http, replacement, "replace");
    assert.equal(result.status, 200, JSON.stringify(result.data));
    assert.equal(result.data.updated, 1);
    const state = (await http.call("GET", "/api/state")).data;
    assert.equal(state.accounts.length, 2);
    assert.equal(state.accounts.find((account) => account.userId === "42").label, "替换后的备注");
  } finally {
    await http.close();
  }
});
