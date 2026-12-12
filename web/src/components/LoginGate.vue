<script setup>
import { computed, onMounted, ref } from "vue";
import Icon from "./Icon.vue";
import { api, post } from "../api.js";
import { state, refresh } from "../state.js";

const password = ref("");
const error = ref("");
const busy = ref(false);
const config = ref(null);
const passwordEnabled = computed(() => config.value?.passwordEnabled ?? state.meta?.loginMethods?.password ?? true);
const oidcEnabled = computed(() => config.value?.sso?.enabled ?? state.meta?.loginMethods?.oidc ?? false);
const providerName = computed(() => config.value?.sso?.providerName || "SSO");
const showPassword = ref(false);
const AUTH_ERRORS = {
  sso_disabled: "单点登录未启用", transaction_expired: "登录已过期，请重新登录",
  state_mismatch: "登录验证失败，请重新登录", provider_error: "身份服务未完成登录，请重试",
  discovery_failed: "身份服务连接失败，请稍后重试", token_exchange_failed: "身份服务登录失败，请重试",
  signature_invalid: "身份验证失败，请重新登录", userinfo_mismatch: "身份信息不一致，请重新登录",
  not_allowed: "此账号没有面板访问权限",
};

onMounted(async () => {
  const url = new URL(window.location.href);
  if (url.searchParams.has("auth_error")) {
    error.value = AUTH_ERRORS[url.searchParams.get("auth_error")] || "单点登录失败，请重新登录";
    url.searchParams.delete("auth_error");
    window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
  }
  try { config.value = await api("/api/auth/config"); }
  catch (failure) {
    // The legacy password-only createApp has no public auth-config endpoint.
    if (failure.status !== 404 && failure.code !== "CANCELLED") error.value = failure.message;
  }
});

function signInSso() {
  if (busy.value) return;
  busy.value = true;
  password.value = "";
  window.location.assign("/api/auth/oidc/login");
}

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
  <div class="login-shell">
    <section class="login-story" aria-label="网关签到">
      <div class="login-brand">
        <img class="login-brand-mark" src="/favicon.svg" alt="" />
        <span>网关签到</span><small>CONSOLE</small>
      </div>
      <div class="story-content">
        <span class="eyebrow">YOUR SITES. YOUR WORKSPACE.</span>
        <h1>把分散的站点，<br />交给每天的自动签到。</h1>
        <div class="network-art" aria-hidden="true">
          <svg viewBox="0 0 440 220"><path d="M110 110H210Q240 110 240 55T290 35H350M210 110H350M210 110Q240 110 240 165T290 185H350" /></svg>
          <div class="network-center"><svg class="login-glyph" viewBox="0 0 24 24" fill="currentColor" focusable="false"><path d="M7 2h2v2h6V2h2v2h3a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h3V2ZM4 10v10h16V10H4Zm5.2 3.2 2.1 2.1 4.5-4.5 1.4 1.4-5.9 5.9-3.5-3.5 1.4-1.4Z" /></svg><span>网关签到</span></div>
          <div class="network-node node-1"><svg class="login-glyph" viewBox="0 0 24 24" fill="currentColor" focusable="false"><path d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm-1 2.1V8H7.8A8 8 0 0 1 11 4.1ZM5.5 8a8 8 0 0 1 2.1-2.7A14 14 0 0 0 5.7 8h-.2Zm-.4 2H11v4H5.1a11 11 0 0 1 0-4Zm.6 6a14 14 0 0 0 1.9 2.7A8 8 0 0 1 5.5 16h.2Zm2.1 0H11v3.9A8 8 0 0 1 7.8 16ZM13 19.9V16h3.2a8 8 0 0 1-3.2 3.9Zm5.5-3.9a8 8 0 0 1-2.1 2.7 14 14 0 0 0 1.9-2.7h.2Zm.4-2H13v-4h5.9a11 11 0 0 1 0 4ZM16.2 8H13V4.1A8 8 0 0 1 16.2 8Zm2.1 0a14 14 0 0 0-1.9-2.7A8 8 0 0 1 18.5 8h-.2Z" /></svg>Sub2API<i /></div>
          <div class="network-node node-2"><svg class="login-glyph" viewBox="0 0 24 24" fill="currentColor" focusable="false"><path d="M3 3h18v7H3V3Zm3 2v3h3V5H6Zm-3 9h18v7H3v-7Zm3 2v3h3v-3H6Z" /></svg>New API<i /></div>
          <div class="network-node node-3"><svg class="login-glyph" viewBox="0 0 24 24" fill="currentColor" focusable="false"><path d="m12 2 9 4v6c0 5-6 9-9 10-3-1-9-5-9-10V6l9-4Zm-1.3 13.7 6.6-6.6-1.4-1.4-5.2 5.2-2.6-2.6-1.4 1.4 4 4Z" /></svg>独立工作区<i /></div>
        </div>
      </div>
      <p class="story-footer">多站点管理 · 自动续期 · 定时签到</p>
    </section>
    <main class="login-main">
      <form class="login-form" :aria-busy="busy" @submit.prevent="submit">
        <span class="login-lock" aria-hidden="true"><svg class="login-glyph" viewBox="0 0 24 24" fill="currentColor" focusable="false"><path d="m12 2 9 4v6c0 5-6 9-9 10-3-1-9-5-9-10V6l9-4Zm-1.3 13.7 6.6-6.6-1.4-1.4-5.2 5.2-2.6-2.6-1.4 1.4 4 4Z" /></svg></span>
        <span class="eyebrow">WORKSPACE CONSOLE</span>
        <h2>登录网关签到</h2>
        <p v-if="oidcEnabled || passwordEnabled" class="login-hint">{{ oidcEnabled ? '登录后进入你的签到工作区。' : '请输入管理密码（环境变量 ADMIN_PASSWORD）。' }}</p>
        <p v-if="error" class="alert danger" role="alert">{{ error }}</p>
        <template v-if="passwordEnabled">
          <div class="field">
            <label for="gate-password">管理密码</label>
            <div class="login-password">
              <input id="gate-password" v-model="password" class="input" :type="showPassword ? 'text' : 'password'" autocomplete="current-password" autofocus />
              <button type="button" class="btn ghost" :aria-label="showPassword ? '隐藏管理密码' : '显示管理密码'" @click="showPassword = !showPassword"><Icon :name="showPassword ? 'eyeOff' : 'eye'" /></button>
            </div>
          </div>
          <button class="btn primary lg block login-submit" type="submit" :disabled="!password || busy"><Icon :name="busy ? 'loader' : 'login'" />{{ busy ? "验证中…" : "进入" }}</button>
        </template>
        <template v-if="oidcEnabled">
          <div v-if="passwordEnabled" class="login-divider"><span>或</span></div>
          <button class="btn lg block login-sso" type="button" :disabled="busy" @click="signInSso"><Icon name="shieldCheck" /><span>使用 {{ providerName }} 登录</span><Icon name="external" /></button>
        </template>
        <p v-if="!passwordEnabled && !oidcEnabled" class="alert danger" role="alert">登录方式未配置，请联系管理员。</p>
      </form>
    </main>
  </div>
</template>
