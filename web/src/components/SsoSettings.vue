<script setup>
import { computed, onBeforeUnmount, onMounted, reactive, ref } from "vue";
import BaseModal from "./BaseModal.vue";
import Icon from "./Icon.vue";
import { api, put } from "../api.js";
import { refresh } from "../state.js";

const emit = defineEmits(["close"]);

const settingsPath = "/api/auth/sso-settings";

const loading = ref(true);
const saving = ref(false);
const loadError = ref("");
const error = ref("");
const saved = ref("");
const hasClientSecret = ref(false);
const canDisablePassword = ref(false);
const passwordConfigured = ref(false);
const baseline = reactive({});

const form = reactive({
  enabled: false,
  passwordEnabled: true,
  publicUrl: "",
  issuer: "",
  clientId: "",
  scope: "openid profile email",
  providerName: "",
  mode: "admin-only",
  adminSubjects: "",
  adminRoleClaim: "",
  adminRoleValues: "",
  clientSecret: "",
});

// A stored secret is never prefilled; the raw subject/role lists are edited as
// comma-separated text and converted back to arrays on save.
const splitList = (value) => String(value ?? "").split(/[\n,]+/).map((item) => item.trim()).filter(Boolean);

// Explicit allowlist for the saved snapshot and PUT diff. Never include a secret or capability flag.
function publicValues() {
  return {
    enabled: form.enabled,
    passwordEnabled: form.passwordEnabled,
    publicUrl: form.publicUrl.trim(),
    issuer: form.issuer.trim(),
    clientId: form.clientId.trim(),
    scope: form.scope.trim(),
    providerName: form.providerName.trim(),
    mode: form.mode,
    adminSubjects: splitList(form.adminSubjects),
    adminRoleClaim: form.adminRoleClaim.trim(),
    adminRoleValues: splitList(form.adminRoleValues),
  };
}

function apply(data) {
  form.enabled = data.enabled === true;
  form.passwordEnabled = data.passwordEnabled === true;
  form.publicUrl = data.publicUrl ?? "";
  form.issuer = data.issuer ?? "";
  form.clientId = data.clientId ?? "";
  form.scope = data.scope || "openid profile email";
  form.providerName = data.providerName ?? "";
  form.mode = data.mode === "multiuser" ? "multiuser" : "admin-only";
  form.adminSubjects = Array.isArray(data.adminSubjects) ? data.adminSubjects.join(", ") : "";
  form.adminRoleClaim = data.adminRoleClaim ?? "";
  form.adminRoleValues = Array.isArray(data.adminRoleValues) ? data.adminRoleValues.join(", ") : "";
  form.clientSecret = "";
  hasClientSecret.value = data.hasClientSecret === true;
  canDisablePassword.value = data.canDisablePassword === true;
  passwordConfigured.value = data.passwordConfigured === true;
  Object.assign(baseline, publicValues());
  clearMessages();
}

async function load() {
  loading.value = true;
  loadError.value = "";
  clearMessages();
  try {
    apply(await api(settingsPath));
  } catch (e) {
    loadError.value = e.message || "SSO 配置读取失败";
    if (e.status === 403) await refresh();
  } finally {
    loading.value = false;
  }
}
onMounted(load);
onBeforeUnmount(() => { form.clientSecret = ""; });

const callbackUrl = computed(() => {
  const base = form.publicUrl.trim().replace(/\/+$/, "");
  return base ? `${base}/api/auth/oidc/callback` : "";
});

// Use the saved switch, not a pending edit: restoring password login must be reversible before save.
const passwordToggleDisabled = computed(() => !passwordConfigured.value
  || (baseline.passwordEnabled && !canDisablePassword.value));

function clearMessages() {
  saved.value = "";
  error.value = "";
}

async function save() {
  if (loading.value || loadError.value || saving.value) return;
  clearMessages();
  const current = publicValues();
  const body = {};
  for (const [key, value] of Object.entries(current)) {
    if (JSON.stringify(value) !== JSON.stringify(baseline[key])) body[key] = value;
  }
  if (form.clientSecret.trim()) body.clientSecret = form.clientSecret.trim();

  // Only the display name can change while SSO is the sole saved login method.
  const trustChanged = Object.keys(body).some((key) => key !== "providerName" && key !== "passwordEnabled");
  if (!current.enabled && !current.passwordEnabled) {
    error.value = "必须至少保留一种登录方式。";
    return;
  }
  if (!baseline.passwordEnabled && trustChanged) {
    error.value = "请先恢复密码登录并保存，再修改 SSO 信任配置。";
    return;
  }
  if (body.passwordEnabled === false && trustChanged) {
    error.value = "请先保存 SSO 配置，用新配置以管理员身份登录后再关闭密码登录。";
    return;
  }
  if (body.passwordEnabled === false && !canDisablePassword.value) {
    error.value = "请先用当前 SSO 配置以管理员身份登录。";
    return;
  }
  if (body.passwordEnabled === true && !passwordConfigured.value) {
    error.value = "未配置管理员密码，无法启用密码登录。";
    return;
  }
  if (hasClientSecret.value && !body.clientSecret && ("issuer" in body || "clientId" in body)) {
    error.value = "修改 Issuer 或 Client ID 后，必须重新填写 Client Secret。";
    return;
  }
  if (current.enabled) {
    if (!current.publicUrl || !current.issuer || !current.clientId) {
      error.value = "启用 SSO 需要填写 Public URL、Issuer 与 Client ID。";
      return;
    }
    if (!hasClientSecret.value && !body.clientSecret) {
      error.value = "启用 SSO 需要填写 Client Secret。";
      return;
    }
  }
  if (!Object.keys(body).length) {
    saved.value = "没有需要保存的修改";
    return;
  }

  saving.value = true;
  try {
    apply(await put(settingsPath, body));
    await refresh();
    saved.value = "SSO 配置已保存";
  } catch (e) {
    error.value = e.message || "SSO 配置保存失败";
    if (e.status === 403) {
      form.clientSecret = "";
      await refresh();
    }
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <BaseModal title="SSO 设置" :close-on-backdrop="false" @close="emit('close')">
    <div v-if="loadError" class="alert danger" role="alert">
      <Icon name="alert" />
      <span class="grow">{{ loadError }}</span>
      <button class="btn sm" type="button" @click="load">重试读取</button>
    </div>
    <p v-else-if="loading" class="sso-state">正在读取 SSO 配置…</p>

    <fieldset v-else class="sso-form grid-2" :disabled="saving" @input="clearMessages" @change="clearMessages">
      <section class="field sso-group">
        <label class="switch-row">
          <input v-model="form.enabled" type="checkbox" />
          <span>启用 SSO</span>
        </label>
        <span class="hint">使用 OIDC 账号登录控制台。</span>
      </section>

      <section class="field sso-group">
        <label class="switch-row">
          <input v-model="form.passwordEnabled" type="checkbox" :disabled="passwordToggleDisabled" aria-describedby="sso-password-hint" />
          <span>启用密码登录</span>
        </label>
        <span id="sso-password-hint" class="hint">
          <template v-if="!passwordConfigured">请先在服务器配置管理员密码。</template>
          <template v-else-if="!baseline.passwordEnabled">修改 SSO 信任配置前，请先恢复密码登录并保存。</template>
          <template v-else-if="!canDisablePassword">先保留密码登录。用当前 SSO 配置以管理员身份登录后才能关闭。</template>
          <template v-else>已验证 SSO 管理员身份，可单独关闭密码登录。</template>
        </span>
      </section>

      <div class="field">
        <label for="sso-public-url">Public URL</label>
        <input
          id="sso-public-url"
          v-model="form.publicUrl"
          class="input mono"
          type="url"
          autocomplete="off"
          spellcheck="false"
          placeholder="https://gateway.example.com"
        />
        <span class="hint">面板的 HTTPS 访问地址。</span>
      </div>

      <div class="field">
        <label for="sso-issuer">Issuer</label>
        <input
          id="sso-issuer"
          v-model="form.issuer"
          class="input mono"
          type="url"
          autocomplete="off"
          spellcheck="false"
          placeholder="https://identity.example.com"
        />
        <span class="hint">OIDC 提供方的 HTTPS 签发地址。</span>
      </div>

      <div class="field">
        <label for="sso-client-id">Client ID</label>
        <input
          id="sso-client-id"
          v-model="form.clientId"
          class="input mono"
          type="text"
          autocomplete="off"
          spellcheck="false"
        />
      </div>

      <div class="field">
        <label for="sso-client-secret">Client Secret</label>
        <input
          id="sso-client-secret"
          v-model="form.clientSecret"
          class="input mono"
          type="password"
          autocomplete="new-password"
          spellcheck="false"
          :placeholder="hasClientSecret ? '已保存，留空保留' : '客户端密钥'"
        />
        <span class="hint">{{ hasClientSecret ? "修改 Issuer 或 Client ID 时需重填。" : "首次启用 SSO 时必填。" }}</span>
      </div>

      <div class="field">
        <label for="sso-provider-name">提供方名称</label>
        <input
          id="sso-provider-name"
          v-model="form.providerName"
          class="input"
          type="text"
          autocomplete="off"
          placeholder="登录按钮显示的名称"
        />
      </div>

      <div class="field">
        <label for="sso-mode">访问模式</label>
        <select id="sso-mode" v-model="form.mode" class="select input">
          <option value="admin-only">仅管理员</option>
          <option value="multiuser">多用户</option>
        </select>
        <span class="hint">多用户模式为普通账号分配独立工作区。</span>
      </div>

      <div class="field">
        <label for="sso-scope">Scope</label>
        <input
          id="sso-scope"
          v-model="form.scope"
          class="input mono"
          type="text"
          autocomplete="off"
          spellcheck="false"
          placeholder="openid profile email"
        />
      </div>

      <div class="field">
        <label for="sso-admin-subjects">管理员 Subjects</label>
        <input
          id="sso-admin-subjects"
          v-model="form.adminSubjects"
          class="input mono"
          type="text"
          autocomplete="off"
          spellcheck="false"
          placeholder="admin-one, admin-two"
        />
        <span class="hint">填写用户的 sub，多个值用逗号分隔。</span>
      </div>

      <div class="field">
        <label for="sso-role-claim">管理员角色声明</label>
        <input
          id="sso-role-claim"
          v-model="form.adminRoleClaim"
          class="input mono"
          type="text"
          autocomplete="off"
          spellcheck="false"
          placeholder="roles"
        />
      </div>

      <div class="field">
        <label for="sso-role-values">管理员角色值</label>
        <input
          id="sso-role-values"
          v-model="form.adminRoleValues"
          class="input mono"
          type="text"
          autocomplete="off"
          spellcheck="false"
          placeholder="panel-admin, owner"
        />
        <span class="hint">与角色声明一起填写，多个值用逗号分隔。</span>
      </div>

      <div class="field sso-wide">
        <label for="sso-callback">回调地址</label>
        <input id="sso-callback" class="input mono" type="text" readonly :value="callbackUrl" />
        <span class="hint">在提供方登记为 Redirect URI。</span>
      </div>
    </fieldset>

    <template #footer>
      <p v-if="error || saved" class="alert sso-feedback" :class="error ? 'danger' : 'ok'" :role="error ? 'alert' : 'status'">
        <Icon :name="error ? 'alert' : 'checkCircle'" />
        <span class="grow">{{ error || saved }}</span>
      </p>
      <button class="btn" type="button" @click="emit('close')">取消</button>
      <button
        class="btn primary"
        type="button"
        :disabled="loading || !!loadError || saving"
        @click="save"
      >{{ saving ? "正在保存…" : "保存 SSO" }}</button>
    </template>
  </BaseModal>
</template>

<style scoped>
.sso-state { color: var(--muted); font-size: 13px; }

.sso-form {
  align-items: start;
  margin: 0;
  padding: 0;
  border: 0;
}

.sso-form .field { grid-template-columns: minmax(0, 1fr); }
.sso-form .input { min-width: 0; }
.sso-wide { grid-column: 1 / -1; }

.sso-group {
  align-self: stretch;
  align-content: start;
  gap: 4px;
  padding: 12px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--panel-2);
}

.sso-group input { flex: none; margin: 0; }
.sso-group input:disabled { cursor: not-allowed; }
.sso-group .hint { padding-left: 24px; }
.alert { min-width: 0; overflow-wrap: anywhere; }
.sso-feedback { flex-basis: 100%; max-height: 22vh; overflow-y: auto; }
</style>
