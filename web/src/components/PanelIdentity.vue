<script setup>
import { computed, ref, watch } from "vue";
import { api } from "../api.js";
import { state, selectWorkspace, toast } from "../state.js";

const workspaces = ref([]);
const error = ref("");
const userName = computed(() => state.meta?.currentUser?.name || state.meta?.currentUser?.email
  || (state.meta?.currentUser?.provider === "password" ? "本地管理员" : "SSO 用户"));
watch(() => state.meta?.canSelectWorkspace, async (allowed) => {
  workspaces.value = [];
  error.value = "";
  if (!allowed) return;
  try {
    const result = await api("/api/auth/workspaces");
    if (state.meta?.canSelectWorkspace) workspaces.value = result.workspaces;
  } catch (failure) {
    if (failure.code !== "CANCELLED") error.value = failure.message;
  }
}, { immediate: true });

async function change(event) {
  const workspaceId = event.target.value;
  if (workspaceId === state.meta?.workspace?.id) return;
  try { await selectWorkspace(workspaceId); }
  catch (failure) { if (failure.code !== "CANCELLED") toast(failure.message, "error"); }
}
</script>

<template>
  <div class="panel-identity">
    <span class="identity-name" :title="userName">{{ userName }}</span>
    <span v-if="state.meta?.isAdmin" class="pill">SSO 管理员</span>
    <select v-if="state.meta?.canSelectWorkspace" class="input select" aria-label="管理工作区"
      :value="state.meta?.workspace?.id" :disabled="state.workspaceChanging || !workspaces.length" @change="change">
      <option v-for="workspace in workspaces" :key="workspace.id" :value="workspace.id">
        {{ workspace.displayName || (workspace.kind === 'legacy' ? '原有工作区' : '用户工作区') }}
      </option>
    </select>
    <span v-if="error" class="small danger" role="alert">{{ error }}</span>
  </div>
</template>

<style scoped>
.panel-identity {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 8px;
  min-width: 0;
  max-width: 100%;
  color: var(--text-2);
}

.identity-name {
  min-width: 0;
  max-width: 140px;
  overflow: hidden;
  color: var(--text);
  font-size: 12px;
  font-weight: 550;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.panel-identity > .pill {
  border: 1px solid var(--border);
  border-radius: var(--radius-xs);
  background: var(--accent-weak);
  color: var(--accent-text);
  font-size: 11px;
}

.select {
  flex: 0 1 176px;
  width: auto;
  min-width: 0;
  max-width: 176px;
  height: 34px;
  border-radius: var(--radius-sm);
  background-color: var(--panel);
  font-size: 12px;
  text-overflow: ellipsis;
}

.select:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.panel-identity > [role="alert"] {
  flex-basis: 100%;
  min-width: 0;
  color: var(--danger);
  overflow-wrap: anywhere;
}

@media (max-width: 800px) {
  .identity-name { display: none; }
  .select { flex-basis: 124px; max-width: 124px; }
}

@media (max-width: 520px) {
  .panel-identity { gap: 4px; }
  .select { flex-basis: 116px; max-width: 116px; height: 32px; }
}
</style>
