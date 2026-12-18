<script setup>
import { computed, onBeforeUnmount, onMounted, reactive, ref } from "vue";
import BaseModal from "./BaseModal.vue";
import Icon from "./Icon.vue";
import { api, del, post, put } from "../api.js";
import { refresh, state, toast } from "../state.js";
import { stamp } from "../format.js";

const emit = defineEmits(["close"]);

const ROLE_LABEL = { standalone: "单机模式", core: "签到核心机", standby: "灾备同步节点" };
const STATUS_LABEL = { online: "在线", offline: "离线", unknown: "未知" };

const loading = ref(true);
const loadError = ref("");
const busy = ref("");
const error = ref("");
const notice = ref("");
const generatedSecret = ref("");
const generatedCopied = ref(false);
const cluster = ref(null);
const actions = reactive({});
const form = reactive({
  enabled: false,
  nodeName: "",
  selfUrl: "",
  heartbeatSeconds: 30,
  clusterSecret: "",
});
const bind = reactive({ url: "", name: "", clusterSecret: "" });

const tz = computed(() => state.settings.timezone);
const roleLabel = (role) => ROLE_LABEL[role] || ROLE_LABEL.standalone;
const statusLabel = (status) => STATUS_LABEL[status] || STATUS_LABEL.unknown;
const statusTone = (status) => (status === "online" ? "ok" : status === "offline" ? "danger" : "warn");

const roleSummary = computed(() => {
  const data = cluster.value;
  const role = roleLabel(data?.role);
  const peers = data?.peers || [];
  if (!peers.length) return `${role} · 暂无对端节点`;
  // The local node is always online; only peers can miss their heartbeat.
  const online = peers.filter((peer) => peer.status === "online").length + 1;
  return `${role} · ${online} / ${peers.length + 1} 个节点在线`;
});

const nodes = computed(() => {
  const data = cluster.value;
  if (!data) return [];
  const self = {
    isSelf: true,
    nodeId: data.nodeId,
    name: data.nodeName || data.nodeId || "本机节点",
    url: data.selfUrl || "本机",
    isCore: data.role !== "standby" && (data.role === "core" || data.role === "standalone"),
    status: "online",
    latencyMs: null,
    lastSeenAt: data.coreUpdatedAt || null,
    lastHeartbeatAt: data.coreUpdatedAt || null,
    lastSyncAt: data.lastSyncAt || null,
    // The local node reports its own sync error instead of a peer status flag.
    synced: !data.lastSyncError,
    siteCount: data.siteCount ?? 0,
    accountCount: data.accountCount ?? 0,
    version: "",
    lastError: data.lastSyncError || "",
    enabled: data.enabled === true,
  };
  const peers = (data.peers || []).map((peer) => ({
    ...peer,
    isSelf: false,
    isCore: peer.isCore === true || peer.nodeId === data.coreNodeId,
  }));
  return [self, ...peers];
});

const canSubmitConfig = computed(() => !loading.value && !loadError.value && !busy.value);

function clearMessages() {
  error.value = "";
  notice.value = "";
}

function apply(data) {
  cluster.value = data;
  form.enabled = data.enabled === true;
  form.nodeName = data.nodeName ?? "";
  form.selfUrl = data.selfUrl ?? "";
  form.heartbeatSeconds = Math.max(1, Math.round((Number(data.heartbeatIntervalMs) || 30000) / 1000));
  form.clusterSecret = "";
  generatedCopied.value = false;
  clearMessages();
}

async function load() {
  loading.value = true;
  loadError.value = "";
  clearMessages();
  try {
    apply(await api("/api/cluster"));
  } catch (e) {
    loadError.value = e.message || "集群配置读取失败";
    if (e.status === 403) await refresh();
  } finally {
    loading.value = false;
  }
}
onMounted(load);
onBeforeUnmount(() => { generatedSecret.value = ""; });

async function save() {
  if (!canSubmitConfig.value) return;
  clearMessages();
  const body = {
    enabled: form.enabled,
    nodeName: form.nodeName.trim(),
    selfUrl: form.selfUrl.trim(),
    heartbeatIntervalMs: Math.max(1, Math.round(Number(form.heartbeatSeconds) || 30)) * 1000,
  };
  if (form.clusterSecret.trim()) body.clusterSecret = form.clusterSecret.trim();
  busy.value = "save";
  try {
    const data = await put("/api/cluster", body);
    const secret = data?.generatedSecret || "";
    if (secret) generatedSecret.value = secret;
    apply(data);
    if (secret) notice.value = "配置已保存，请立即复制并妥善保存一次性集群密钥";
    else notice.value = "集群配置已保存";
    toast("集群配置已保存", "success");
    await refresh();
  } catch (e) {
    error.value = e.message || "集群配置保存失败";
    if (e.status === 403) await refresh();
  } finally {
    busy.value = "";
  }
}

async function generateSecret() {
  if (busy.value) return;
  clearMessages();
  busy.value = "secret";
  try {
    const data = await put("/api/cluster", { generateSecret: true });
    const secret = data?.generatedSecret || "";
    if (secret) generatedSecret.value = secret;
    apply(data);
    if (secret) notice.value = "已生成新的集群密钥，仅显示一次，请立即复制并同步到其他节点";
    else notice.value = "集群密钥已重新生成";
    await refresh();
  } catch (e) {
    error.value = e.message || "集群密钥生成失败";
    if (e.status === 403) await refresh();
  } finally {
    busy.value = "";
  }
}

async function copySecret() {
  if (!generatedSecret.value) return;
  try {
    await navigator.clipboard.writeText(generatedSecret.value);
    generatedCopied.value = true;
    notice.value = "一次性集群密钥已复制到剪贴板";
  } catch {
    generatedCopied.value = false;
    notice.value = "浏览器不允许自动复制，请手动选中并复制一次性集群密钥";
  }
}

async function bindPeer() {
  if (!bind.url.trim() || busy.value) return;
  clearMessages();
  busy.value = "bind";
  try {
    const body = { url: bind.url.trim() };
    if (bind.name.trim()) body.name = bind.name.trim();
    if (bind.clusterSecret.trim()) body.clusterSecret = bind.clusterSecret.trim();
    const result = await post("/api/cluster/peers", body);
    if (result?.cluster) apply(result.cluster);
    const peerName = result?.peer?.name || result?.peer?.url || "新节点";
    notice.value = result?.synced === false
      ? `${peerName} 已绑定，但首次同步未完成，请稍后点击「立即同步」重试`
      : `${peerName} 已绑定并完成首次同步`;
    bind.url = "";
    bind.name = "";
    bind.clusterSecret = "";
    toast("节点已绑定", "success");
    await refresh();
  } catch (e) {
    error.value = e.message || "节点绑定失败";
    if (e.status === 403) await refresh();
  } finally {
    busy.value = "";
  }
}

async function runHeartbeat() {
  if (busy.value) return;
  clearMessages();
  busy.value = "heartbeat";
  try {
    const result = await post("/api/cluster/heartbeat", {});
    if (result?.cluster) apply(result.cluster);
    notice.value = "已完成一次集群心跳检测";
    await refresh();
  } catch (e) {
    error.value = e.message || "集群心跳失败";
    if (e.status === 403) await refresh();
  } finally {
    busy.value = "";
  }
}

async function runSync() {
  if (busy.value) return;
  clearMessages();
  busy.value = "sync";
  try {
    const result = await post("/api/cluster/sync", {});
    if (result?.cluster) apply(result.cluster);
    const results = Array.isArray(result?.results) ? result.results : [];
    const failed = results.filter((item) => item?.ok === false || item?.error || item?.errorMessage);
    notice.value = failed.length
      ? `同步完成，其中 ${failed.length} 个节点同步失败：${failed.map((item) => item?.name || item?.nodeId || item?.url || "节点").join("、")}`
      : "已完成一次全节点数据同步";
    toast(failed.length ? "部分节点同步失败" : "集群同步完成", failed.length ? "warning" : "success");
    await refresh();
  } catch (e) {
    error.value = e.message || "集群同步失败";
    if (e.status === 403) await refresh();
  } finally {
    busy.value = "";
  }
}

async function setCore(node) {
  if (!node || node.isCore || actions[node.nodeId] || busy.value) return;
  clearMessages();
  actions[node.nodeId] = "core";
  try {
    const result = await put("/api/cluster/core", { coreNodeId: node.nodeId });
    if (result?.cluster) apply(result.cluster);
    notice.value = `已将「${node.name}」设为签到核心机`;
    toast("签到核心机已切换", "success");
    await refresh();
  } catch (e) {
    error.value = e.message || "切换签到核心机失败";
    if (e.status === 403) await refresh();
  } finally {
    delete actions[node.nodeId];
  }
}

async function unbindPeer(node) {
  if (!node || node.isSelf || actions[node.nodeId] || busy.value) return;
  const label = node.name || node.url || node.nodeId;
  const tip = node.siteCount || node.accountCount
    ? `该节点当前有 ${node.siteCount ?? 0} 个站点、${node.accountCount ?? 0} 个账号。`
    : "";
  if (!window.confirm(`确定解绑节点「${label}」？${tip}`)) return;
  clearMessages();
  actions[node.nodeId] = "remove";
  try {
    const result = await del(`/api/cluster/peers/${encodeURIComponent(node.nodeId)}`);
    if (result?.cluster) apply(result.cluster);
    notice.value = `已解绑节点「${label}」`;
    toast("节点已解绑", "success");
    await refresh();
  } catch (e) {
    error.value = e.message || "解绑节点失败";
    if (e.status === 403) await refresh();
  } finally {
    delete actions[node.nodeId];
  }
}

function close() {
  generatedSecret.value = "";
  refresh();
  emit("close");
}

const heartbeatText = (node) => (node.lastHeartbeatAt ? stamp(node.lastHeartbeatAt, tz.value) : "—");
const syncText = (node) => (node.synced ? "已同步" : "待同步");
const latencyText = (node) => (Number.isFinite(node.latencyMs) ? `${node.latencyMs} ms` : "—");
const roleTone = (node) => (node.isCore ? "accent" : "warn");
</script>

<template>
  <BaseModal title="多机同步与集群" :close-on-backdrop="false" @close="close">
    <div v-if="loadError" class="alert danger" role="alert">
      <Icon name="alert" />
      <span class="grow">{{ loadError }}</span>
      <button class="btn sm" type="button" @click="load">重试读取</button>
    </div>
    <p v-else-if="loading" class="cluster-state">正在读取集群配置…</p>

    <template v-else-if="cluster">
      <p v-if="error" class="alert danger cluster-message" role="alert">
        <Icon name="alert" /><span class="grow">{{ error }}</span>
      </p>
      <p v-else-if="notice" class="alert ok cluster-message" role="status">
        <Icon name="checkCircle" /><span class="grow">{{ notice }}</span>
      </p>

      <section class="form-section cluster-overview" aria-label="本机角色">
        <div class="section-title"><Icon name="server" />{{ roleSummary }}</div>
        <p class="small muted cluster-desc">
          所有节点独立存储本地数据并实时双向同步；定时签到与手动签到统一由签到核心机发起，其余节点仅做数据同步与灾备。
        </p>
        <dl class="cluster-facts">
          <div><dt>本机 nodeId</dt><dd class="mono">{{ cluster.nodeId }}</dd></div>
          <div><dt>本机角色</dt><dd><span class="pill" :class="cluster.role === 'standby' ? 'accent' : 'ok'">{{ roleLabel(cluster.role) }}</span></dd></div>
          <div><dt>签到核心机</dt><dd class="mono">{{ cluster.coreNodeName || cluster.coreNodeId || "—" }}</dd></div>
          <div><dt>集群状态</dt><dd>{{ cluster.enabled ? "多机同步已启用" : "多机同步未启用" }}</dd></div>
        </dl>
      </section>

      <section class="form-section" aria-label="本机节点配置">
        <div class="section-title"><Icon name="settings" />本机节点配置</div>
        <div class="grid-2 cluster-grid">
          <div class="field">
            <label class="switch-row" for="cluster-enabled">
              <input id="cluster-enabled" v-model="form.enabled" type="checkbox" :disabled="!!busy" />
              <span>启用多机同步</span>
            </label>
            <span class="hint">关闭后本机不发起同步也不响应其他节点。</span>
          </div>
          <div class="field">
            <label for="cluster-node-name">节点名称</label>
            <input id="cluster-node-name" v-model="form.nodeName" class="input" type="text" autocomplete="off"
              placeholder="例如：香港核心机" :disabled="!!busy" />
          </div>
          <div class="field">
            <label for="cluster-self-url">本机访问地址</label>
            <input id="cluster-self-url" v-model="form.selfUrl" class="input mono" type="url" autocomplete="off"
              spellcheck="false" placeholder="https://gateway.example.com" :disabled="!!busy" />
            <span class="hint">其他节点用来回连与推送同步结果。</span>
          </div>
          <div class="field">
            <label for="cluster-interval">心跳间隔（秒）</label>
            <input id="cluster-interval" v-model.number="form.heartbeatSeconds" class="input" type="number"
              min="1" step="1" :disabled="!!busy" />
            <span class="hint">默认 30 秒，用于检测节点在线状态与延迟。</span>
          </div>
          <div class="field cluster-wide">
            <label for="cluster-secret">共享集群密钥</label>
            <div class="input-row">
              <input id="cluster-secret" v-model="form.clusterSecret" class="input mono" type="password"
                autocomplete="new-password" spellcheck="false"
                :placeholder="cluster.hasSecret ? '已保存，留空保留' : '尚未配置集群密钥'"
                :disabled="!!busy" />
              <button class="btn" type="button" :disabled="!!busy" @click="generateSecret">生成密钥</button>
            </div>
            <span class="hint">{{ cluster.hasSecret ? "已保存密钥不会回显；留空即保留当前密钥。" : "生成后仅显示一次，需同步到所有节点。" }}</span>
          </div>
        </div>
        <p v-if="generatedSecret" class="alert ok cluster-secret" role="note" aria-label="一次性集群密钥">
          <Icon name="key" />
          <span class="grow">
            <b>一次性集群密钥：</b><code class="mono" id="cluster-generated-secret">{{ generatedSecret }}</code>
            <span class="hint">仅显示这一次，关闭或刷新后不再展示。</span>
          </span>
          <button class="btn sm" type="button" @click="copySecret">{{ generatedCopied ? "已复制" : "复制密钥" }}</button>
        </p>
        <div class="cluster-actions">
          <button class="btn primary" type="button" :disabled="!canSubmitConfig" @click="save">
            {{ busy === "save" ? "正在保存…" : "保存配置" }}
          </button>
        </div>
      </section>

      <section class="form-section" aria-label="绑定新节点">
        <div class="section-title"><Icon name="plus" />绑定新节点</div>
        <div class="grid-2 cluster-grid">
          <div class="field">
            <label for="cluster-peer-url">对端节点地址</label>
            <input id="cluster-peer-url" v-model="bind.url" class="input mono" type="url" autocomplete="off"
              spellcheck="false" placeholder="https://peer.example.com" :disabled="!!busy" />
          </div>
          <div class="field">
            <label for="cluster-peer-name">对端备注名</label>
            <input id="cluster-peer-name" v-model="bind.name" class="input" type="text" autocomplete="off"
              placeholder="可选，例如：新加坡灾备" :disabled="!!busy" />
          </div>
          <div class="field cluster-wide">
            <label for="cluster-peer-secret">集群密钥</label>
            <input id="cluster-peer-secret" v-model="bind.clusterSecret" class="input mono" type="password"
              autocomplete="new-password" spellcheck="false"
              :placeholder="cluster.hasSecret ? '留空则使用本机已保存密钥' : '对端节点要求的共享密钥（可选）'" :disabled="!!busy" />
          </div>
        </div>
        <div class="cluster-actions">
          <button class="btn primary" type="button" :disabled="!bind.url.trim() || !!busy" @click="bindPeer">
            {{ busy === "bind" ? "正在绑定…" : "绑定并同步" }}
          </button>
        </div>
      </section>

      <section class="form-section" aria-label="集群节点与心跳状态">
        <div class="cluster-toolbar">
          <div class="section-title"><Icon name="server" />集群节点与心跳状态</div>
          <div class="cluster-toolbar-actions">
            <button class="btn sm" type="button" :disabled="!!busy" @click="runHeartbeat">
              {{ busy === "heartbeat" ? "心跳中…" : "立即心跳" }}
            </button>
            <button class="btn sm" type="button" :disabled="!!busy" @click="runSync">
              {{ busy === "sync" ? "同步中…" : "立即同步" }}
            </button>
          </div>
        </div>

        <p v-if="error" class="alert danger" role="alert">
          <Icon name="alert" /><span class="grow">{{ error }}</span>
        </p>

        <ul class="node-list">
          <li v-for="node in nodes" :key="node.nodeId" class="node-card" :data-node-id="node.nodeId">
            <div class="node-head">
              <span class="node-dot" :class="statusTone(node.status)" aria-hidden="true"></span>
              <strong class="node-name">{{ node.name }}</strong>
              <span v-if="node.isSelf" class="pill">本机</span>
              <span class="pill" :class="roleTone(node)">{{ node.isCore ? "签到核心机" : "灾备节点" }}</span>
              <span class="pill" :class="statusTone(node.status)">{{ statusLabel(node.status) }}</span>
            </div>
            <p class="node-url mono">{{ node.url || "—" }}</p>
            <dl class="node-facts">
              <div><dt>nodeId</dt><dd class="mono">{{ node.nodeId }}</dd></div>
              <div><dt>心跳延迟</dt><dd>{{ latencyText(node) }}</dd></div>
              <div><dt>站点 / 账号</dt><dd>{{ node.siteCount ?? 0 }} / {{ node.accountCount ?? 0 }}</dd></div>
              <div><dt>同步状态</dt><dd :class="node.synced ? 'ok' : 'warn'">{{ syncText(node) }}</dd></div>
              <div><dt>上次心跳</dt><dd>{{ heartbeatText(node) }}</dd></div>
              <div><dt>上次同步</dt><dd>{{ node.lastSyncAt ? stamp(node.lastSyncAt, tz) : "—" }}</dd></div>
            </dl>
            <p v-if="node.lastError" class="alert danger node-error" role="alert">
              <Icon name="alert" /><span class="grow">{{ node.lastError }}</span>
            </p>
            <div class="node-actions">
              <button class="btn sm" type="button" :disabled="node.isCore || !!actions[node.nodeId] || !!busy" @click="setCore(node)">
                {{ node.isCore ? "当前核心机" : (actions[node.nodeId] === "core" ? "切换中…" : "设为签到核心机") }}
              </button>
              <button v-if="!node.isSelf" class="btn sm danger" type="button"
                :disabled="!!actions[node.nodeId] || !!busy" @click="unbindPeer(node)">
                {{ actions[node.nodeId] === "remove" ? "解绑中…" : "解绑" }}
              </button>
            </div>
          </li>
        </ul>
      </section>
    </template>

    <template #footer>
      <button class="btn" type="button" @click="close">关闭</button>
    </template>
  </BaseModal>
</template>

<style scoped>
.cluster-state { color: var(--muted); font-size: 13px; }
.cluster-desc { margin: 0; line-height: 1.7; }
.cluster-message { min-width: 0; overflow-wrap: anywhere; }

.cluster-facts,
.node-facts {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px 12px;
  margin: 0;
  min-width: 0;
}

.cluster-facts > div,
.node-facts > div {
  display: grid;
  gap: 2px;
  min-width: 0;
}

.cluster-facts dt,
.node-facts dt { color: var(--muted); font-size: 12px; }
.cluster-facts dd,
.node-facts dd {
  margin: 0;
  min-width: 0;
  font-size: 13px;
  font-weight: 550;
  overflow-wrap: anywhere;
}
.node-facts dd.ok { color: var(--ok); }
.node-facts dd.warn { color: var(--warn); }

.cluster-grid { align-items: start; }
.cluster-grid .field { grid-template-columns: minmax(0, 1fr); }
.cluster-grid .input { min-width: 0; }
.cluster-wide { grid-column: 1 / -1; }

.cluster-actions,
.cluster-toolbar-actions,
.node-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  min-width: 0;
}

.cluster-secret { min-width: 0; overflow-wrap: anywhere; }
.cluster-secret code { display: block; margin: 2px 0; font-size: 13px; overflow-wrap: anywhere; }
.cluster-secret .hint { display: block; }

.cluster-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
}
.cluster-toolbar .section-title {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  color: var(--text-2);
  font-size: 13px;
  font-weight: 650;
}

.node-list {
  display: grid;
  gap: 10px;
  margin: 0;
  padding: 0;
  list-style: none;
  min-width: 0;
}

.node-card {
  display: grid;
  gap: 8px;
  min-width: 0;
  padding: 12px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--panel);
}

.node-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.node-name { min-width: 0; font-size: 14px; overflow-wrap: anywhere; }

.node-dot {
  flex: none;
  width: 10px;
  height: 10px;
  border-radius: 50%;
  background: var(--muted);
}
.node-dot.ok { background: var(--ok); }
.node-dot.warn { background: var(--warn); }
.node-dot.danger { background: var(--danger); }

.node-url { margin: 0; color: var(--muted); font-size: 12px; overflow-wrap: anywhere; }
.node-error { min-width: 0; overflow-wrap: anywhere; }
.node-actions { justify-content: flex-start; }

@media (max-width: 520px) {
  .cluster-facts,
  .node-facts { grid-template-columns: minmax(0, 1fr); }
  .grid-2.cluster-grid { grid-template-columns: minmax(0, 1fr); }
  .cluster-wide { grid-column: 1 / -1; }
}
</style>
