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
      <div class="login-brand"><img src="/favicon.svg" alt="" /><span>网关签到</span><small>CONSOLE</small></div>
      <div class="story-content">
        <span class="eyebrow">YOUR SITES. YOUR WORKSPACE.</span>
        <h1>把分散的站点，<br />交给每天的自动签到。</h1>
        <div class="network-art" aria-hidden="true">
          <svg viewBox="0 0 440 220"><path d="M110 110H210Q240 110 240 55T290 35H350M210 110H350M210 110Q240 110 240 165T290 185H350" /></svg>
          <div class="network-center"><Icon name="calendar" /><span>网关签到</span></div>
          <div class="network-node node-1"><Icon name="globe" />Sub2API<i /></div>
          <div class="network-node node-2"><Icon name="globe" />New API<i /></div>
          <div class="network-node node-3"><Icon name="shieldCheck" />独立工作区<i /></div>
        </div>
      </div>
      <p class="story-footer">多站点管理 · 自动续期 · 定时签到</p>
    </section>
    <main class="login-main">
      <form class="login-form" @submit.prevent="submit">
        <span class="login-lock"><Icon name="shieldCheck" /></span>
        <span class="eyebrow">WORKSPACE CONSOLE</span>
        <h2>登录网关签到</h2>
        <p class="login-hint">{{ oidcEnabled ? '登录后进入你的签到工作区。' : '请输入管理密码（环境变量 ADMIN_PASSWORD）。' }}</p>
        <p v-if="error" class="alert danger" role="alert">{{ error }}</p>
        <template v-if="passwordEnabled">
          <div class="field">
            <label for="gate-password">管理密码</label>
            <div class="login-password">
              <input id="gate-password" v-model="password" class="input" :type="showPassword ? 'text' : 'password'" autocomplete="current-password" autofocus />
              <button type="button" class="btn ghost" :aria-label="showPassword ? '隐藏管理密码' : '显示管理密码'" @click="showPassword = !showPassword"><Icon :name="showPassword ? 'eyeOff' : 'eye'" /></button>
            </div>
          </div>
          <button class="btn primary lg block" :disabled="!password || busy"><Icon :name="busy ? 'loader' : 'login'" />{{ busy ? "验证中…" : "进入" }}</button>
        </template>
        <template v-if="oidcEnabled">
          <div v-if="passwordEnabled" class="login-divider"><span>或</span></div>
          <button class="btn lg block login-sso" type="button" :disabled="busy" @click="signInSso"><Icon name="shieldCheck" />使用 {{ providerName }} 登录<Icon name="external" /></button>
        </template>
        <p v-if="!passwordEnabled && !oidcEnabled" class="alert danger" role="alert">登录方式未配置，请联系管理员。</p>
      </form>
    </main>
  </div>
</template>

<style scoped>
.login-shell { min-height: 100vh; min-height: 100dvh; display: grid; grid-template-columns: 1.08fr 1fr; background: var(--panel); }
.login-story { padding: 42px 50px 28px; display: flex; flex-direction: column; background: var(--panel-2); border-right: 1px solid var(--border); overflow: hidden; position: relative; }
.login-story::before { content: ''; position: absolute; inset: 0; background-image: radial-gradient(var(--border-strong) .65px, transparent .65px); background-size: 21px 21px; opacity: .45; pointer-events: none; }
.login-story > * { position: relative; }
.login-brand { display: flex; align-items: center; gap: 12px; font-size: 18px; font-weight: 650; }
.login-brand img { width: 34px; height: 34px; }
.login-brand small { font-size: 10px; color: var(--muted); letter-spacing: 1.4px; border-left: 1px solid var(--border-strong); padding-left: 12px; }
.story-content { width: 100%; max-width: 450px; margin: auto; padding: 70px 0 35px; }
.eyebrow { display: block; color: var(--accent-text); font-size: 10px; letter-spacing: 1.7px; margin-bottom: 18px; }
.story-content h1 { font-size: clamp(26px, 3vw, 38px); font-weight: 600; line-height: 1.65; letter-spacing: -1px; }
.network-art { position: relative; width: 100%; height: 240px; margin-top: 35px; }
.network-art > svg { position: absolute; width: 100%; height: 220px; }
.network-art path { fill: none; stroke: var(--border-strong); stroke-width: 1.5; stroke-dasharray: 4 4; }
.network-center { position: absolute; left: 10px; top: 70px; display: grid; justify-items: center; gap: 10px; width: 104px; padding: 23px 12px; border: 1px solid var(--border-strong); background: var(--panel); border-radius: var(--radius-sm); color: var(--accent); }
.network-center span { font-size: 12px; color: var(--text); }
.network-node { position: absolute; right: 10px; display: flex; align-items: center; gap: 10px; padding: 14px; width: 146px; border: 1px solid var(--border); border-radius: var(--radius-sm); background: var(--panel); color: var(--text-2); font-size: 12px; }
.network-node .icon { color: var(--accent); }
.network-node i { width: 5px; height: 5px; border-radius: 50%; background: var(--ok); margin-left: auto; }
.node-1 { top: 12px; transform: rotate(-3deg); }.node-2 { top: 92px; right: 0; }.node-3 { top: 172px; transform: rotate(3deg); }
.story-footer { font-size: 11px; color: var(--muted); letter-spacing: 1px; }
.login-main { display: flex; justify-content: center; align-items: center; padding: 65px 30px; }
.login-form { width: 100%; max-width: 340px; }
.login-lock { display: grid; place-items: center; width: 48px; height: 48px; margin-bottom: 28px; border: 1px solid var(--border); border-radius: var(--radius); background: var(--accent-weak); color: var(--accent); }
.login-form h2 { font-size: 25px; font-weight: 600; letter-spacing: -.5px; }
.login-hint { font-size: 14px; color: var(--muted); margin: 10px 0 28px; }
.login-form .field { margin: 22px 0 18px; }.login-form .alert { margin: 16px 0; }
.login-password { display: flex; position: relative; }.login-password .input { padding-right: 46px; }.login-password .btn { position: absolute; right: 3px; top: 3px; bottom: 3px; padding: 7px; }
.login-divider { display: flex; align-items: center; gap: 14px; color: var(--muted); font-size: 12px; margin: 22px 0; }
.login-divider::before,.login-divider::after { content: ''; height: 1px; background: var(--border); flex: 1; }
.login-sso { justify-content: center; }.login-sso .icon:last-child { margin-left: auto; }
@media (max-width: 800px) { .login-shell { grid-template-columns: 1fr; }.login-story { display: none; }.login-main { padding: 50px 24px; } }
</style>
