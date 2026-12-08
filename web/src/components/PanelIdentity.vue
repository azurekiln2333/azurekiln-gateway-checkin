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
.panel-identity { display: flex; align-items: center; gap: 8px; min-width: 0; }
.identity-name { max-width: 130px; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; font-size: 12px; }
.select { width: auto; max-width: 180px; }
@media (max-width: 800px) { .identity-name { display: none; } .select { max-width: 120px; } }
</style>
