import { test, expect } from "@playwright/test";

// These synthetic responses exercise the cluster UI boundaries, not the real
// multi-node protocol or server authorization. Those belong to backend suites.
const BASE_TIME = "2026-12-19T04:00:00.000Z";

function clusterSnapshot(model) {
  const onlinePeers = model.peers.filter((peer) => peer.status === "online").length;
  const role = model.coreNodeId === model.nodeId ? "core" : "standby";
  return {
    enabled: model.enabled,
    nodeId: model.nodeId,
    nodeName: model.nodeName,
    selfUrl: model.selfUrl,
    hasSecret: model.hasSecret,
    heartbeatIntervalMs: model.heartbeatIntervalMs,
    role,
    coreNodeId: model.coreNodeId,
    coreUpdatedAt: BASE_TIME,
    stateDigest: "digest-a",
    lastSyncAt: model.lastSyncAt,
    lastSyncError: model.lastSyncError,
    siteCount: 2,
    accountCount: 3,
    peers: model.peers.map((peer) => ({ ...peer })),
  };
}

function metaCluster(model) {
  const snapshot = clusterSnapshot(model);
  return {
    enabled: snapshot.enabled,
    nodeId: snapshot.nodeId,
    nodeName: snapshot.nodeName,
    role: snapshot.role,
    coreNodeId: snapshot.coreNodeId,
    coreNodeName: snapshot.coreNodeId === model.nodeId ? snapshot.nodeName : (snapshot.peers.find((peer) => peer.nodeId === snapshot.coreNodeId)?.name || ""),
    peerCount: snapshot.peers.length,
    onlinePeerCount: snapshot.peers.filter((peer) => peer.status === "online").length,
    canManageCluster: model.manager,
  };
}

function peerSnapshot(input) {
  return {
    nodeId: "peer-node-001",
    name: input.name || "new-peer.example.invalid",
    url: input.url,
    enabled: true,
    addedAt: BASE_TIME,
    status: "online",
    isCore: false,
    latencyMs: 18,
    lastSeenAt: BASE_TIME,
    lastHeartbeatAt: BASE_TIME,
    lastSyncAt: BASE_TIME,
    synced: true,
    siteCount: 1,
    accountCount: 2,
    version: "cluster-test",
    lastError: "",
  };
}

async function panel(page, { manager = true, authenticated = true, withCluster = true } = {}) {
  const model = {
    manager,
    authenticated,
    stateReads: 0,
    clusterReads: 0,
    failRead: false,
    generatedSecret: "one-time-cluster-secret-0001",
    clusterWrites: [],
    peerAdds: [],
    peerDeletes: [],
    heartbeats: 0,
    syncs: 0,
    coreWrites: [],
    enabled: false,
    nodeId: "core-node-001",
    nodeName: "本机核心机",
    selfUrl: "https://core.example.invalid",
    hasSecret: true,
    heartbeatIntervalMs: 30000,
    coreNodeId: "core-node-001",
    lastSyncAt: BASE_TIME,
    lastSyncError: "",
    peers: [],
    withCluster,
  };

  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;
    const send = (data, status = 200) => route.fulfill({ status, json: data });

    if (pathname === "/api/state") {
      model.stateReads += 1;
      const meta = {
        version: "cluster-test",
        now: BASE_TIME,
        authRequired: true,
        authed: model.authenticated,
        renewAheadMinutes: 30,
        canManageSso: model.authenticated && model.manager,
        canManageCluster: model.authenticated && model.manager,
        loginMethods: { password: true, oidc: false },
        currentUser: model.authenticated ? { name: "测试管理员", provider: "password" } : null,
        workspace: model.authenticated ? { id: "legacy", kind: "legacy", displayName: "原有工作区" } : null,
      };
      if (model.withCluster) meta.cluster = metaCluster(model);
      return send(model.authenticated
        ? { meta, settings: { timezone: "Asia/Shanghai" }, sites: [], accounts: [], activity: [], batch: null }
        : { meta });
    }

    if (pathname === "/api/auth/config") return send({
      passwordEnabled: true, mode: "admin-only",
      sso: { enabled: false, providerName: "", loginUrl: "/api/auth/oidc/login" },
    });

    if (pathname === "/api/notifications") return send({
      channels: {
        webhook: { enabled: false, hasUrl: false, hasHeaders: false },
        telegram: { enabled: false, hasBotToken: false, hasChatId: false },
        bark: { enabled: false, serverUrl: "https://api.day.app", hasDeviceKey: false },
      },
      events: { failure: true, attention: true, dailySummary: false, summaryTime: "21:00" },
    });

    if (pathname === "/api/cluster") {
      if (!model.manager) return send({ error: { code: "FORBIDDEN", message: "无权管理集群" } }, 403);
      if (request.method() === "GET") {
        model.clusterReads += 1;
        if (model.failRead) return send({ error: { code: "UNAVAILABLE", message: "集群配置读取失败" } }, 503);
        return send(clusterSnapshot(model));
      }
      if (request.method() === "PUT") {
        const input = request.postDataJSON();
        model.clusterWrites.push(input);
        if (input.enabled !== undefined) model.enabled = input.enabled === true;
        if (input.nodeName !== undefined) model.nodeName = input.nodeName;
        if (input.selfUrl !== undefined) model.selfUrl = input.selfUrl;
        if (input.heartbeatIntervalMs !== undefined) model.heartbeatIntervalMs = input.heartbeatIntervalMs;
        if (input.generateSecret) model.hasSecret = true;
        else if (input.clusterSecret) model.hasSecret = true;
        const snapshot = clusterSnapshot(model);
        if (input.generateSecret) snapshot.generatedSecret = model.generatedSecret;
        return send(snapshot);
      }
    }

    if (pathname === "/api/cluster/peers" && request.method() === "POST") {
      const input = request.postDataJSON();
      model.peerAdds.push(input);
      const peer = peerSnapshot(input);
      model.peers = [...model.peers.filter((item) => item.nodeId !== peer.nodeId), peer];
      model.lastSyncAt = BASE_TIME;
      return send({ cluster: clusterSnapshot(model), peer, synced: true });
    }

    const peerDelete = pathname.match(/^\/api\/cluster\/peers\/(.+)$/);
    if (peerDelete && request.method() === "DELETE") {
      const nodeId = decodeURIComponent(peerDelete[1]);
      model.peerDeletes.push(nodeId);
      model.peers = model.peers.filter((peer) => peer.nodeId !== nodeId);
      if (model.coreNodeId === nodeId) model.coreNodeId = model.nodeId;
      return send({ cluster: clusterSnapshot(model) });
    }

    if (pathname === "/api/cluster/heartbeat" && request.method() === "POST") {
      model.heartbeats += 1;
      model.peers = model.peers.map((peer) => ({
        ...peer,
        status: "online",
        latencyMs: peer.latencyMs === 18 ? 42 : 12,
        lastSeenAt: new Date().toISOString(),
        lastHeartbeatAt: new Date().toISOString(),
        lastError: "",
      }));
      return send({ cluster: clusterSnapshot(model) });
    }

    if (pathname === "/api/cluster/sync" && request.method() === "POST") {
      model.syncs += 1;
      model.peers = model.peers.map((peer) => ({
        ...peer, synced: true, lastSyncAt: new Date().toISOString(),
      }));
      model.lastSyncAt = new Date().toISOString();
      return send({
        cluster: clusterSnapshot(model),
        results: model.peers.map((peer) => ({ nodeId: peer.nodeId, name: peer.name, ok: true })),
      });
    }

    if (pathname === "/api/cluster/core" && request.method() === "PUT") {
      const input = request.postDataJSON();
      model.coreWrites.push(input);
      if (input.coreNodeId === model.nodeId || model.peers.some((peer) => peer.nodeId === input.coreNodeId)) {
        model.coreNodeId = input.coreNodeId;
      }
      model.peers = model.peers.map((peer) => ({ ...peer, isCore: peer.nodeId === model.coreNodeId }));
      return send({ cluster: clusterSnapshot(model) });
    }

    if (pathname === "/api/auth/logout") {
      model.authenticated = false;
      return send({ ok: true });
    }

    return send({ error: { code: "NOT_FOUND", message: "未模拟此接口" } }, 404);
  });

  await page.goto("/");
  return model;
}

const settingsDialog = (page) => page.getByRole("dialog", { name: "设置", exact: true });
const clusterDialog = (page) => page.getByRole("dialog", { name: "多机同步与集群", exact: true });

async function openSettings(page) {
  await page.locator("header.topbar").getByRole("button", { name: "设置", exact: true }).click();
  return settingsDialog(page);
}

async function openCluster(page) {
  const settings = await openSettings(page);
  await expect(settings.getByRole("button", { name: "多机同步", exact: true })).toBeVisible();
  await settings.getByRole("button", { name: "多机同步", exact: true }).click();
  const dialog = clusterDialog(page);
  await expect(dialog.getByLabel("启用多机同步", { exact: true })).toBeVisible();
  return dialog;
}

async function assertFlatSurface(page, scope) {
  expect(await scope.locator("*").evaluateAll((elements) => elements.flatMap((element) => {
    const style = getComputedStyle(element);
    const findings = [];
    if (style.backgroundImage !== "none") findings.push(`${element.className || element.tagName}:background-image`);
    if (style.boxShadow !== "none") findings.push(`${element.className || element.tagName}:box-shadow`);
    return findings;
  }))).toEqual([]);
}

async function assertNoHorizontalOverflow(page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  const dialog = clusterDialog(page);
  expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  const clippedControls = await dialog.evaluate((element) => {
    const limit = element.getBoundingClientRect();
    return [...element.querySelectorAll("button, input, textarea")]
      .filter((control) => {
        const box = control.getBoundingClientRect();
        return box.width > 0 && (box.left < limit.left - 1 || box.right > limit.right + 1);
      })
      .map((control) => `${control.tagName}${control.className ? `.${control.className}` : ""}`);
  });
  expect(clippedControls).toEqual([]);
  // Single-line inputs and textareas scroll their own long value horizontally by design, so
  // their scrollWidth is not container overflow; their box must still stay inside the dialog.
  const overflowing = await dialog.evaluate((element) => [...element.querySelectorAll("button, input, textarea, .node-card, .section-title")]
    .filter((child) => child.tagName !== "INPUT" && child.tagName !== "TEXTAREA"
      && child.scrollWidth > child.clientWidth + 1)
    .map((child) => `${child.tagName}${child.className ? `.${child.className}` : ""}`));
  expect(overflowing).toEqual([]);
  const body = dialog.locator(".modal-body");
  expect(await body.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
}

test("管理员保存本机配置并生成一次性集群密钥", async ({ page }) => {
  const model = await panel(page);
  const settings = await openSettings(page);
  await expect(settings).toContainText("多机同步与集群");
  await expect(settings).toContainText("签到核心机 · 本机核心机 · 尚无对端节点");
  await settings.getByRole("button", { name: "多机同步", exact: true }).click();

  const dialog = clusterDialog(page);
  await expect(dialog.getByLabel("启用多机同步", { exact: true })).not.toBeChecked();
  await expect(dialog.getByLabel("节点名称", { exact: true })).toHaveValue("本机核心机");
  await expect(dialog.getByLabel("本机访问地址", { exact: true })).toHaveValue("https://core.example.invalid");
  await expect(dialog.getByLabel("心跳间隔（秒）", { exact: true })).toHaveValue("30");
  await expect(dialog.getByLabel("共享集群密钥", { exact: true })).toHaveValue("");
  await expect(dialog.getByLabel("共享集群密钥", { exact: true })).toHaveAttribute("placeholder", "已保存，留空保留");
  await expect(dialog).toContainText("独立存储本地数据并实时双向同步");
  await expect(dialog.locator(".node-card")).toHaveCount(1);
  await expect(dialog.locator(".node-card")).toContainText("本机");
  await expect(dialog.locator(".node-card")).toContainText("core-node-001");

  await dialog.getByLabel("启用多机同步", { exact: true }).check();
  await dialog.getByLabel("节点名称", { exact: true }).fill("香港核心机");
  await dialog.getByLabel("本机访问地址", { exact: true }).fill("https://hk.example.invalid");
  await dialog.getByLabel("心跳间隔（秒）", { exact: true }).fill("45");
  await dialog.getByRole("button", { name: "保存配置", exact: true }).click();

  await expect(dialog.getByRole("status")).toContainText("配置已保存");
  expect(model.clusterWrites).toEqual([{
    enabled: true, nodeName: "香港核心机", selfUrl: "https://hk.example.invalid", heartbeatIntervalMs: 45000,
  }]);

  // Generating a secret asks only for generateSecret and never echoes a stored secret back into the input.
  await dialog.getByRole("button", { name: "生成密钥", exact: true }).click();
  await expect(dialog.getByRole("note")).toContainText("one-time-cluster-secret-0001");
  await expect(dialog.getByRole("status")).toContainText("已生成新的集群密钥");
  expect(model.clusterWrites[1]).toEqual({ generateSecret: true });
  await expect(dialog.getByLabel("共享集群密钥", { exact: true })).toHaveValue("");

  // Closing refreshes global state so the entry summary mirrors the saved node name/role.
  const stateReads = model.stateReads;
  await dialog.getByLabel("关闭", { exact: true }).click();
  await expect(clusterDialog(page)).toHaveCount(0);
  await expect.poll(() => model.stateReads).toBeGreaterThan(stateReads);
  await expect(settings).toContainText("香港核心机");
});

test("绑定节点后展示心跳、延迟与同步状态并可在本机与远端核心机之间切换", async ({ page }) => {
  const peerUrl = "https://peer.example.invalid";
  const model = await panel(page);
  const dialog = await openCluster(page);
  await expect(dialog.getByLabel("集群密钥", { exact: true })).toHaveCount(1);
  // Before binding, the settings entry keeps the no-peer summary.
  await expect(settingsDialog(page)).toContainText("尚无对端节点");

  await dialog.getByLabel("对端节点地址", { exact: true }).fill(peerUrl);
  await dialog.getByLabel("对端备注名", { exact: true }).fill("新加坡灾备");
  await dialog.getByLabel("集群密钥", { exact: true }).fill("peer-shared-secret");
  await dialog.getByRole("button", { name: "绑定并同步", exact: true }).click();

  await expect(dialog.getByRole("status")).toContainText("已绑定并完成首次同步");
  const peerCard = dialog.locator('.node-card[data-node-id="peer-node-001"]');
  await expect(peerCard).toBeVisible();
  expect(model.peerAdds).toEqual([{ url: peerUrl, name: "新加坡灾备", clusterSecret: "peer-shared-secret" }]);
  await expect(dialog.getByLabel("对端节点地址", { exact: true })).toHaveValue("");
  await expect(dialog.locator(".node-card")).toHaveCount(2);
  await expect(peerCard).toContainText("新加坡灾备");
  await expect(peerCard).toContainText("在线");
  await expect(peerCard).toContainText("18 ms");
  await expect(peerCard).toContainText("已同步");
  await expect(peerCard).toContainText("1 / 2");
  await expect(peerCard).toContainText("2026-12-19 12:00");
  // The settings entry behind the dialog reflects the freshly bound peer after refresh().
  await expect(settingsDialog(page)).toContainText("1 / 1 个对端在线");

  // Manual heartbeat refreshes latency with a fresh server value.
  await dialog.getByRole("button", { name: "立即心跳", exact: true }).click();
  await expect(dialog.getByRole("status")).toContainText("已完成一次集群心跳检测");
  await expect(peerCard).toContainText("42 ms");
  expect(model.heartbeats).toBe(1);

  // Manual sync reports completion and keeps every peer synced.
  await dialog.getByRole("button", { name: "立即同步", exact: true }).click();
  await expect(dialog.getByRole("status")).toContainText("已完成一次全节点数据同步");
  await expect(peerCard).toContainText("已同步");
  expect(model.syncs).toBe(1);

  // Switch the remote node to core, then switch back to the local node.
  await peerCard.getByRole("button", { name: "设为签到核心机", exact: true }).click();
  await expect(dialog.getByRole("status")).toContainText("已将「新加坡灾备」设为签到核心机");
  expect(model.coreWrites).toEqual([{ coreNodeId: "peer-node-001" }]);
  await expect(dialog.locator(".cluster-overview")).toContainText("灾备同步节点");
  await expect(peerCard.getByRole("button", { name: "当前核心机", exact: true })).toBeDisabled();
  await expect(peerCard.locator(".node-head")).toContainText("签到核心机");

  const selfCard = dialog.locator('.node-card[data-node-id="core-node-001"]');
  await expect(selfCard.locator(".node-head")).toContainText("灾备节点");
  await selfCard.getByRole("button", { name: "设为签到核心机", exact: true }).click();
  await expect(dialog.getByRole("status")).toContainText("已将「本机核心机」设为签到核心机");
  expect(model.coreWrites[1]).toEqual({ coreNodeId: "core-node-001" });
  await expect(dialog.locator(".cluster-overview")).toContainText("签到核心机");
  await expect(selfCard.getByRole("button", { name: "当前核心机", exact: true })).toBeDisabled();

  // Unbinding requires confirmation and removes the peer card.
  page.once("dialog", (confirmation) => confirmation.accept());
  await peerCard.getByRole("button", { name: "解绑", exact: true }).click();
  await expect(dialog.getByRole("status")).toContainText("已解绑节点「新加坡灾备」");
  expect(model.peerDeletes).toEqual(["peer-node-001"]);
  await expect(dialog.locator(".node-card")).toHaveCount(1);
  await expect(dialog.locator('.node-card[data-node-id="peer-node-001"]')).toHaveCount(0);
  await expect(settingsDialog(page)).toContainText("尚无对端节点");
});

test("普通非管理员用户不显示集群管理入口且不发起集群请求", async ({ page }) => {
  const model = await panel(page, { manager: false, withCluster: false });
  const settings = await openSettings(page);
  await expect(settings.getByRole("button", { name: "多机同步", exact: true })).toHaveCount(0);
  await expect(settings).not.toContainText("多机同步与集群");
  await expect(settings).toContainText("签到通知");
  expect(model.clusterReads).toBe(0);
  await expect(page.getByRole("dialog", { name: "多机同步与集群", exact: true })).toHaveCount(0);
});

test("集群配置读取失败只允许重试，重试成功后显示节点状态", async ({ page }) => {
  const model = await panel(page);
  model.failRead = true;
  const settings = await openSettings(page);
  await settings.getByRole("button", { name: "多机同步", exact: true }).click();
  const dialog = clusterDialog(page);
  await expect(dialog.getByRole("alert")).toContainText("集群配置读取失败");
  await expect(dialog.getByRole("button", { name: "保存配置", exact: true })).toHaveCount(0);
  await expect(dialog.locator(".node-card")).toHaveCount(0);
  expect(model.clusterWrites).toEqual([]);
  model.failRead = false;
  await dialog.getByRole("button", { name: "重试读取", exact: true }).click();
  await expect(dialog.getByLabel("启用多机同步", { exact: true })).toBeVisible();
  await expect(dialog.locator(".node-card")).toHaveCount(1);
  await expect(dialog.getByRole("button", { name: "当前核心机", exact: true })).toBeDisabled();
});

for (const width of [390, 1440]) {
  test(`${width}px 集群弹窗无横向溢出且保持纯色扁平风格`, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    const model = await panel(page);
    const dialog = await openCluster(page);

    await dialog.getByLabel("启用多机同步", { exact: true }).check();
    await dialog.getByLabel("对端节点地址", { exact: true }).fill("https://peer-with-a-very-long-host-name.example.invalid");
    await dialog.getByLabel("对端备注名", { exact: true }).fill("一个名称很长的灾备同步节点用于检查换行和布局");
    await dialog.getByRole("button", { name: "绑定并同步", exact: true }).click();
    await expect(dialog.locator(".node-card")).toHaveCount(2);
    await dialog.getByRole("button", { name: "生成密钥", exact: true }).click();
    await expect(dialog.getByRole("note")).toContainText("one-time-cluster-secret-0001");

    await assertNoHorizontalOverflow(page);
    await assertFlatSurface(page, dialog);
    // The topmost backdrop belongs to the cluster dialog; the settings dialog stays behind it.
    await assertFlatSurface(page, page.locator(".modal-backdrop").last());
    expect(model.peerAdds).toEqual([{
      url: "https://peer-with-a-very-long-host-name.example.invalid",
      name: "一个名称很长的灾备同步节点用于检查换行和布局",
    }]);

    // The settings dialog keeps its flat surface and the entry summary remains visible.
    await dialog.getByLabel("关闭", { exact: true }).click();
    await expect(clusterDialog(page)).toHaveCount(0);
    await assertFlatSurface(page, settingsDialog(page));
    await expect(settingsDialog(page)).toContainText("1 / 1 个对端在线");
  });
}
