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
    const beforeState = JSON.stringify((await http.call("GET", "/api/state")).data);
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
    assert.equal(JSON.stringify((await http.call("GET", "/api/state")).data), beforeState);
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
