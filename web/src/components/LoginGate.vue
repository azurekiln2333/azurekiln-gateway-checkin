<script setup>
import { ref } from "vue";
import { post } from "../api.js";
import { refresh } from "../state.js";

const password = ref("");
const error = ref("");
const busy = ref(false);

async function submit() {
  if (!password.value || busy.value) return;
  busy.value = true;
  error.value = "";
  try {
    await post("/api/auth/login", { password: password.value });
    password.value = "";
    await refresh();
  } catch (failure) {
    error.value = failure.message;
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <div class="gate">
    <form class="panel" @submit.prevent="submit">
      <img src="/favicon.svg" alt="" />
      <div>
        <h2>网关签到</h2>
        <p class="muted small">请输入管理密码（环境变量 ADMIN_PASSWORD）。</p>
      </div>
      <div class="field">
        <label for="gate-password">管理密码</label>
        <input id="gate-password" v-model="password" class="input" type="password" autocomplete="current-password" autofocus />
      </div>
      <p v-if="error" class="alert danger">{{ error }}</p>
      <button class="btn primary lg block" :disabled="!password || busy">{{ busy ? "验证中…" : "进入" }}</button>
    </form>
  </div>
</template>
