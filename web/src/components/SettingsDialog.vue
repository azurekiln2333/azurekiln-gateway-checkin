<script setup>
import { computed, ref, watch } from "vue";
import BaseModal from "./BaseModal.vue";
import Icon from "./Icon.vue";
import NotificationsSettings from "./NotificationsSettings.vue";
import SsoSettings from "./SsoSettings.vue";
import ClusterDialog from "./ClusterDialog.vue";
import { put } from "../api.js";
import { state, refresh, toast, logout as logoutSession } from "../state.js";

const emit = defineEmits(["close"]);

const COMMON = ["Asia/Shanghai", "Asia/Hong_Kong", "Asia/Taipei", "Asia/Singapore", "Asia/Tokyo", "Asia/Seoul",
  "Europe/London", "Europe/Berlin", "America/New_York", "America/Los_Angeles", "UTC"];
const all = typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [];
const zones = computed(() => [...new Set([state.settings.timezone, ...COMMON, ...all])]);

const timezone = ref(state.settings.timezone);
const timezoneBaseline = state.settings.timezone;
const saving = ref(false);
const notifications = ref(null);

// The server grants this capability only to administrators in the legacy workspace.
const canManageSso = computed(() => state.meta?.authed === true && state.meta.canManageSso === true && !state.workspaceChanging);
const ssoOpen = ref(false);
watch(canManageSso, (allowed) => { if (!allowed) ssoOpen.value = false; });

// Cluster administration: prefer the server-declared capability when present;
// otherwise fall back to legacy admin detection or the single-instance mode.
const canManageCluster = computed(() => {
  if (state.workspaceChanging || state.meta?.authed === false) return false;
  const cluster = state.meta?.cluster;
  if (cluster) return cluster.canManageCluster === true;
  if (!state.meta) return false;
  return !state.meta.authRequired || state.meta.canManageSso === true;
});
const clusterOpen = ref(false);
watch(canManageCluster, (allowed) => { if (!allowed) clusterOpen.value = false; });
const clusterSummary = computed(() => {
  const cluster = state.meta?.cluster;
  if (!cluster) return "单机模式 · 管理多节点同步、心跳与签到核心机";
  const role = cluster.role === "core" ? "签到核心机" : cluster.role === "standby" ? "灾备同步节点" : "单机模式";
  const name = cluster.nodeName || cluster.nodeId || "本机节点";
  const peers = Number(cluster.peerCount) || 0;
  if (!peers) return `${role} · ${name} · 尚无对端节点`;
  const online = Number(cluster.onlinePeerCount) || 0;
  return `${role} · ${name} · ${online} / ${peers} 个对端在线`;
});

async function save() {
  saving.value = true;
  try {
    await notifications.value?.save();
    const timezoneChanged = timezone.value !== timezoneBaseline && timezone.value !== state.settings.timezone;
    if (timezoneChanged) await put("/api/settings", { timezone: timezone.value });
    await refresh();
    toast(timezoneChanged ? "设置已保存，定时任务已按新时区重新计算" : "设置已保存", "success");
    emit("close");
  } catch (error) {
    toast(error.message, "error");
  } finally {
    saving.value = false;
  }
}

async function logout() {
  emit("close");
  try { await logoutSession(); }
  catch (error) { toast(error.message, "error"); }
}
</script>

<template>
  <BaseModal title="设置" narrow @close="emit('close')">
    <div class="field">
      <label for="set-tz">定时签到时区</label>
      <select id="set-tz" v-model="timezone" class="select input">
        <option v-for="zone in zones" :key="zone" :value="zone">{{ zone }}</option>
      </select>
      <span class="hint">所有账号的「每天几点签到」都按这个时区计算。</span>
    </div>
    <div class="form-section">
      <div class="section-title"><Icon name="shieldCheck" />凭证与续期</div>
      <p class="small muted">
        密码、2FA 密钥、令牌和 Cookie 用 AES-256-GCM 加密后保存在服务端 <code>data/</code> 目录。
        令牌到期前 {{ state.meta?.renewAheadMinutes ?? 30 }} 分钟会在后台自动续期，失败时用密码重新登录。
      </p>
    </div>
    <div v-if="canManageSso" class="form-section sso-entry">
      <div class="section-title"><Icon name="shieldCheck" />单点登录</div>
      <button class="btn" type="button" aria-haspopup="dialog" :disabled="saving" @click="ssoOpen = true">SSO 设置</button>
    </div>
    <div v-if="canManageCluster" class="form-section cluster-entry">
      <div class="section-title"><Icon name="server" />多机同步与集群</div>
      <p class="small muted">{{ clusterSummary }}</p>
      <button class="btn" type="button" aria-haspopup="dialog" :disabled="saving" @click="clusterOpen = true">多机同步</button>
    </div>
    <NotificationsSettings ref="notifications" :saving="saving" />
    <p class="small muted">版本 {{ state.meta?.version }}</p>
    <template #footer>
      <button v-if="state.meta?.authRequired" class="btn left" type="button" @click="logout"><Icon name="logout" />退出登录</button>
      <button class="btn" type="button" @click="emit('close')">取消</button>
      <button class="btn primary" type="button" :disabled="saving" @click="save">保存</button>
    </template>
  </BaseModal>
  <SsoSettings v-if="ssoOpen && canManageSso" @close="ssoOpen = false" />
  <ClusterDialog v-if="clusterOpen && canManageCluster" @close="clusterOpen = false" />
</template>

<style scoped>
.sso-entry {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
}

.cluster-entry {
  min-width: 0;
}
.cluster-entry .btn { justify-self: start; }
</style>
