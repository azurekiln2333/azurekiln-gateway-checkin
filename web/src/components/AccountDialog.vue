<script setup>
import { computed, nextTick, onBeforeUnmount, reactive, ref, watch } from "vue";
import BaseModal from "./BaseModal.vue";
import Icon from "./Icon.vue";
import { post, put, telegramStart } from "../api.js";
import { state, replaceAccount, toast } from "../state.js";
import { requestVerification } from "../verification.js";
import { GATEWAY_LABEL, hostOf } from "../format.js";

const props = defineProps({
  account: { type: Object, default: null },
  presetSiteId: { type: String, default: "" },
});
const emit = defineEmits(["close", "add-site", "need-code"]);

// After a first save the dialog keeps editing that account, so a retry never creates a duplicate.
const current = ref(props.account);
const editing = computed(() => Boolean(current.value));
const form = reactive({
  siteId: props.account?.siteId || props.presetSiteId || state.sites[0]?.id || "",
  authMode: props.account?.authMode || "password",
  label: props.account?.label || "",
  username: props.account?.username || "",
  password: "",
  totp: "",
  userId: props.account?.userId || "",
  accessToken: "",
  refreshToken: "",
  telegramAuth: "",
  scheduleEnabled: props.account ? Boolean(props.account.schedule?.enabled) : true,
  time: props.account?.schedule?.time || "08:05",
  jitter: props.account?.schedule?.jitter ?? 10,
});
const showPassword = ref(false);
const showTelegramAuth = ref(false);
const startingTelegram = ref(false);
const submittingTelegram = ref(false);
const telegramHint = ref(null);
const tokens = reactive({
  accessToken: { visible: false, saved: "", loading: false, request: 0 },
  refreshToken: { visible: false, saved: "", loading: false, request: 0 },
});
function clearTokenDisplays() {
  for (const token of Object.values(tokens)) {
    token.request += 1;
    token.visible = false;
    token.saved = "";
    token.loading = false;
  }
}
function tokenInput(field, event) {
  const token = tokens[field];
  token.request += 1;
  token.saved = "";
  token.loading = false;
  form[field] = event.target.value;
}
async function toggleToken(field) {
  const token = tokens[field];
  if (token.visible) {
    token.request += 1;
    token.visible = false;
    token.saved = "";
    token.loading = false;
    return;
  }
  if (!stillCurrent()) return;
  token.visible = true;
  if (form[field] || !current.value || !has.value[field]) return;
  const request = ++token.request;
  const accountId = current.value.id;
  const binding = expectedBinding;
  token.loading = true;
  try {
    const response = await post(`/api/accounts/${accountId}/reveal-token`, { field });
    if (request !== token.request || !token.visible || !stillCurrent()
      || current.value?.id !== accountId || expectedBinding !== binding) return;
    // Revealing a saved credential is display-only: payload() reads form, never this value.
    token.saved = response.value;
  } catch (error) {
    if (request === token.request) { token.visible = false; toast(error.message, "danger"); }
  } finally {
    if (request === token.request) token.loading = false;
  }
}
const saving = ref(false);
const result = ref(null);
const resultEl = ref(null);
// The failure surface lives above the credential fields, so keep it in view.
watch(result, async (value) => {
  if (!value) return;
  await nextTick();
  resultEl.value?.scrollIntoView({ block: "nearest", behavior: "smooth" });
});

const site = computed(() => state.sites.find((item) => item.id === form.siteId) || null);
const gateway = computed(() => site.value?.gateway || "sub2api");
const has = computed(() => current.value?.has || {});
const showTelegramSection = computed(() => gateway.value === "sub2api" && site.value?.info?.telegram?.enabled !== false);
const usingTelegramAuth = computed(() => showTelegramSection.value && form.authMode === "token" && Boolean(form.telegramAuth.trim()));
const groups = computed(() => ["sub2api", "newapi"].map((id) => ({
  id, label: GATEWAY_LABEL[id], sites: state.sites.filter((item) => item.gateway === id),
})).filter((group) => group.sites.length));

function clearTelegramInput() {
  form.telegramAuth = "";
  showTelegramAuth.value = false;
  telegramHint.value = null;
}

async function startTelegramAuth() {
  if (startingTelegram.value || saving.value || !stillCurrent()) return;
  if (!form.siteId) { toast("请先选择站点", "warning"); return; }
  startingTelegram.value = true;
  try {
    const data = await telegramStart(form.siteId);
    if (!stillCurrent()) return;
    telegramHint.value = { returnTo: data.returnTo || "", botUsername: data.botUsername || "" };
    if (data.authUrl) window.open(data.authUrl, "_blank", "noopener,noreferrer");
  } catch (error) {
    toast(error.message || "无法获取 Telegram 授权链接", "danger");
  } finally {
    startingTelegram.value = false;
  }
}

let operation;
const invalidated = ref(false);
const accountBinding = (account) => {
  const savedSite = account && state.sites.find((item) => item.id === account.siteId);
  if (!account || !savedSite) return null;
  return JSON.stringify([account.id, account.siteId, account.username || "", account.userId || "", account.authMode,
    account.identity?.userId || "", account.identity?.username || "", account.identity?.email || "",
    new URL(savedSite.baseUrl).origin, savedSite.info?.turnstileSiteKey || ""]);
};
const liveAccount = computed(() => current.value && state.accounts.find((account) => account.id === current.value.id));
let expectedBinding = current.value ? accountBinding(current.value) : null;
function invalidate() {
  clearTokenDisplays();
  clearTelegramInput();
  invalidated.value = true;
  operation?.abort();
  result.value = { ok: false, message: "账号信息或站点已改变，请关闭此窗口后重新打开账号", account: current.value };
}
function stillCurrent() {
  if (invalidated.value) return false;
  if (current.value && (!expectedBinding || accountBinding(liveAccount.value) !== expectedBinding)) { invalidate(); return false; }
  return true;
}
watch(() => current.value ? accountBinding(liveAccount.value) : null, (binding) => {
  if (current.value && (!binding || binding !== expectedBinding)) invalidate();
}, { flush: "sync", immediate: true });
onBeforeUnmount(() => { operation?.abort(); clearTokenDisplays(); clearTelegramInput(); });
watch(() => [form.siteId, form.authMode, form.username, form.userId], clearTokenDisplays, { flush: "sync" });
watch(() => form.authMode, () => { clearTelegramInput(); }, { flush: "sync" });
// Credentials belong to the selected site; switching sites must not carry them over.
watch(() => form.siteId, () => {
  if (editing.value) return;
  form.username = "";
  form.password = "";
  form.totp = "";
  form.userId = "";
  form.accessToken = "";
  form.refreshToken = "";
  clearTelegramInput();
}, { flush: "sync" });
watch(() => state.meta?.authed, (authed) => { if (authed === false) { clearTokenDisplays(); clearTelegramInput(); } }, { flush: "sync" });
watch(() => [form.siteId, form.authMode, form.username, form.password, form.totp, form.userId, form.accessToken, form.refreshToken, form.telegramAuth], () => {
  operation?.abort();
  if (!invalidated.value) result.value = null;
}, { flush: "sync" });

const keep = (field) => (editing.value && has.value[field] ? "已保存，留空则保持不变" : "");

const turnstileWarning = computed(() => form.authMode === "password" && site.value?.info?.turnstile);
watch(() => JSON.stringify([site.value?.baseUrl, site.value?.info?.turnstileSiteKey]), () => operation?.abort(), { flush: "sync" });

const savedPassword = computed(() => editing.value && Boolean(has.value.password));
const savedToken = computed(() => editing.value && Boolean(has.value.accessToken || has.value.refreshToken));
// Both credential sets are submitted together; a token-only account must never be
// stored as a password account just because the password tab stayed selected.
function resolvedAuthMode() {
  if (usingTelegramAuth.value) return "token";
  const typedPassword = Boolean(form.password);
  const typedToken = Boolean(form.accessToken.trim() || form.refreshToken.trim());
  const password = typedPassword || savedPassword.value;
  const token = typedToken || savedToken.value;
  if (editing.value && !typedPassword && !typedToken) return current.value.authMode;
  if (password && token) return form.authMode;
  if (password) return "password";
  // Token-only input on the password tab is still a token account.
  return token ? "token" : form.authMode;
}

function payload() {
  const body = {
    label: form.label,
    authMode: resolvedAuthMode(),
    schedule: { enabled: form.scheduleEnabled, time: form.time, jitter: Number(form.jitter) },
  };
  if (!editing.value) body.siteId = form.siteId;
  // Send whatever both tabs hold: switching tabs must not drop typed credentials,
  // and each dialog is bound to one site so credentials cannot cross sites.
  const username = gateway.value === "newapi" ? form.username : form.username.trim();
  if (username) body.username = username;
  if (form.password) body.password = form.password;
  if (form.totp.trim()) body.totp = form.totp.trim();
  if (gateway.value === "newapi") {
    const userId = String(form.userId).trim();
    if (userId) body.userId = userId;
  }
  if (usingTelegramAuth.value) {
    body.telegramAuth = form.telegramAuth.trim();
  } else {
    if (form.accessToken.trim()) body.accessToken = form.accessToken.trim();
    if (form.refreshToken.trim()) body.refreshToken = form.refreshToken.trim();
  }
  return body;
}

async function save() {
  if (saving.value || !stillCurrent()) return;
  if (!form.siteId) { toast("请先选择站点", "warning"); return; }
  const retryVerification = editing.value && result.value?.ok === false;
  let input = payload();
  if (retryVerification) input.verify = true;
  // Clear the pasted one-shot Telegram callback BEFORE arming `operation` so
  // the sync input watcher neither aborts this save nor clears a later error banner.
  submittingTelegram.value = Boolean(input.telegramAuth);
  if (form.telegramAuth) form.telegramAuth = "";
  result.value = null;
  saving.value = true;
  const controller = new AbortController();
  operation = controller;
  const operationSite = structuredClone({ baseUrl: site.value?.baseUrl, info: { turnstileSiteKey: site.value?.info?.turnstileSiteKey } });
  try {
    while (!controller.signal.aborted && stillCurrent()) {
      const response = current.value
        ? await put(`/api/accounts/${current.value.id}`, input)
        : await post("/api/accounts", input);
      delete input.turnstile;
      // Retain the first successful POST's ID even if verification pauses or
      // the user cancels. Every continuation is PUT, never another creation.
      // Advance expected before publishing to the synchronous live watcher;
      // publish a first creation before switching this dialog to its saved ID.
      if (!stillCurrent()) return;
      expectedBinding = accountBinding(response.account);
      replaceAccount(response.account);
      current.value = response.account;
      if (controller.signal.aborted) return;
      if (site.value?.baseUrl !== operationSite.baseUrl || site.value?.info?.turnstileSiteKey !== operationSite.info?.turnstileSiteKey) {
        controller.abort();
        return;
      }
      const attention = { ...response.account, ...response.verify };
      if (attention.needTurnstile) {
        result.value = { ok: false, message: response.verify?.message || "需要人机验证", account: response.account };
        const token = await requestVerification({ site: site.value, accountId: response.account.id,
          action: "save", kind: attention.turnstileKind || "login", signal: controller.signal });
        if (controller.signal.aborted || !stillCurrent()) return;
        input = { ...input, turnstile: token, verify: true };
        delete input.siteId;
        continue;
      }
      const verify = response.verify;
      if (!verify || verify.ok) {
        toast(verify ? `已保存 · ${verify.message}` : "已保存", "success");
        emit("close");
      } else {
        result.value = { ok: false, message: verify.message, account: response.account };
        if (verify.needCode) { emit("need-code", response.account); emit("close"); }
      }
      return;
    }
  } catch (error) {
    if (!controller.signal.aborted) {
      result.value = { ok: false, message: error.message, unsaved: !current.value, account: current.value };
    }
  } finally {
    delete input.turnstile;
    delete input.telegramAuth;
    submittingTelegram.value = false;
    if (operation === controller) operation = null;
    saving.value = false;
  }
}

function closeDialog() { operation?.abort(); clearTokenDisplays(); clearTelegramInput(); emit("close"); }

async function removeTotp() {
  if (!editing.value || !stillCurrent()) return;
  const response = await put(`/api/accounts/${current.value.id}`, { totp: null, verify: false });
  if (!stillCurrent()) return;
  expectedBinding = accountBinding(response.account);
  replaceAccount(response.account);
  current.value = response.account;
  toast("已移除 2FA 密钥", "success");
}
</script>

<template>
  <BaseModal
    :title="editing ? '编辑账号' : '添加账号'"
    :subtitle="editing ? '修改凭证后会重新登录验证' : '保存后立即登录验证；凭证加密保存在本机服务端'"
    :close-on-backdrop="false"
    @close="closeDialog"
  >
    <div v-if="!state.sites.length" class="empty">
      <div class="empty-illustration"><Icon name="server" /></div>
      <h3>先添加一个站点</h3>
      <p>账号挂在站点下面。先告诉我站点地址，我会自动识别是 Sub2API 还是 New API。</p>
      <div class="row"><button class="btn primary" type="button" @click="emit('add-site', '')">添加站点</button></div>
    </div>

    <template v-else>
      <div class="field">
        <label for="acc-site">站点</label>
        <select id="acc-site" v-model="form.siteId" class="select input" :disabled="editing">
          <optgroup v-for="group in groups" :key="group.id" :label="group.label">
            <option v-for="item in group.sites" :key="item.id" :value="item.id">{{ item.name }} — {{ hostOf(item.baseUrl) }}</option>
          </optgroup>
        </select>
        <span v-if="!editing" class="hint">没有想要的站点？<a href="#" @click.prevent="emit('add-site', '')">添加站点</a></span>
      </div>

      <div v-if="gateway === 'sub2api' && (site?.info?.telegram?.enabled === true || site?.info?.linuxdo?.enabled === true)" class="field">
        <span class="label">站点登录</span>
        <div class="input-row">
          <a v-if="site.info.telegram?.enabled === true" class="btn" :href="`${site.baseUrl}/login`"
            target="_blank" rel="noopener noreferrer">Telegram 登录</a>
          <a v-if="site.info.linuxdo?.enabled === true" class="btn" :href="`${site.baseUrl}/api/v1/auth/oauth/linuxdo/start`"
            target="_blank" rel="noopener noreferrer">LinuxDO 登录</a>
        </div>
        <span class="hint">在新标签页完成站点登录。登录后仍需在这里单独保存账号凭证。</span>
      </div>

      <div class="field">
        <span class="label">凭证方式</span>
        <div class="segmented full" role="tablist">
          <button type="button" role="tab" :class="{ active: form.authMode === 'password' }" @click="form.authMode = 'password'">
            <Icon name="key" />用户名/邮箱、密码
          </button>
          <button type="button" role="tab" :class="{ active: form.authMode === 'token' }" @click="form.authMode = 'token'">
            <Icon name="shield" />令牌
          </button>
        </div>
      </div>

      <div v-if="result" ref="resultEl" class="alert" :class="result.unsaved ? 'danger' : result.ok ? 'success' : ''">
        <Icon :name="result.ok ? 'checkCircle' : 'alert'" />
        <span class="grow">
          <template v-if="result.unsaved">未保存：{{ result.message }}</template>
          <template v-else-if="result.ok">{{ result.message }}</template>
          <template v-else>账号已保存，但验证没有通过：{{ result.message }}</template>
          <template v-if="result.account?.needTurnstile">可重试保存并批准浏览器验证扩展；每次验证结果仅使用一次。</template>
        </span>
      </div>

      <div v-if="turnstileWarning" class="alert">
        <Icon name="alert" />
        <span class="grow">这个站点开启了人机验证（Turnstile），密码登录可能会被拦截，建议改用「令牌」方式。</span>
      </div>

      <template v-if="form.authMode === 'password'">
        <div class="grid-2">
          <div class="field">
            <label for="acc-user">用户名/邮箱</label>
            <input id="acc-user" v-model="form.username" class="input" autocomplete="username" :placeholder="gateway === 'sub2api' ? 'name@example.com' : '用户名或邮箱'" />
          </div>
          <div class="field">
            <label for="acc-pass">密码</label>
            <div class="input-wrap">
              <input id="acc-pass" v-model="form.password" class="input" :type="showPassword ? 'text' : 'password'" autocomplete="current-password" :placeholder="keep('password') || '登录密码'" />
              <button class="icon-btn" type="button" :aria-label="showPassword ? '隐藏密码' : '显示密码'" @click="showPassword = !showPassword">
                <Icon :name="showPassword ? 'eyeOff' : 'eye'" />
              </button>
            </div>
          </div>
        </div>
        <div class="field">
          <label for="acc-totp">2FA 密钥 <span class="muted small">（可选，开启了两步验证才需要）</span></label>
          <div class="input-row">
            <input id="acc-totp" v-model="form.totp" class="input mono" autocomplete="off" spellcheck="false" :placeholder="keep('totp') || 'Base32 密钥或 otpauth:// 链接'" />
            <button v-if="editing && has.totp" class="btn danger" type="button" @click="removeTotp">移除</button>
          </div>
          <span class="hint">绑定验证器时显示的密钥。保存后可以自动生成验证码；不填的话，遇到两步验证时会提示你输入一次。</span>
        </div>
      </template>

      <template v-else-if="gateway === 'newapi'">
        <div class="grid-2">
          <div class="field">
            <label for="acc-uid">用户 ID</label>
            <input id="acc-uid" v-model="form.userId" class="input" inputmode="numeric" placeholder="例如 1024" />
            <span class="hint">个人设置页可以看到用户 ID。</span>
          </div>
          <div class="field">
            <label for="acc-at">系统访问令牌</label>
            <div class="input-wrap">
              <input id="acc-at" :value="tokens.accessToken.saved || form.accessToken" class="input mono" :type="tokens.accessToken.visible ? 'text' : 'password'" autocomplete="off" spellcheck="false" :placeholder="keep('accessToken') || '粘贴令牌'" @input="tokenInput('accessToken', $event)" />
              <button class="icon-btn" type="button" :aria-label="tokens.accessToken.visible ? '隐藏 Access Token' : '显示 Access Token'" @click="toggleToken('accessToken')"><Icon :name="tokens.accessToken.loading ? 'loader' : tokens.accessToken.visible ? 'eyeOff' : 'eye'" /></button>
            </div>
          </div>
        </div>
      </template>

      <template v-else>
        <section v-if="showTelegramSection" class="form-section">
          <div class="section-title"><Icon name="login" />Telegram 授权</div>
          <div class="input-row">
            <button class="btn" type="button" :disabled="startingTelegram || saving || invalidated" @click="startTelegramAuth">
              <Icon :name="startingTelegram ? 'loader' : 'login'" />{{ startingTelegram ? "正在获取授权链接…" : "打开 Telegram 授权" }}
            </button>
          </div>
          <span class="hint">
            1. 点击按钮在新标签页完成 Telegram 授权；2. 授权后页面会停留在站点地址且地址栏包含 <code>tgAuthResult=...</code>；3. 复制整条地址栏粘贴到下方并保存，面板会直接换取专属令牌并自动续期。
          </span>
          <span v-if="telegramHint?.returnTo" class="hint mono">授权返回页：{{ telegramHint.returnTo }}</span>
          <div class="field">
            <label for="acc-tg-auth">粘贴授权后的完整地址</label>
            <div class="input-wrap">
              <input
                id="acc-tg-auth"
                v-model="form.telegramAuth"
                class="input mono"
                :type="showTelegramAuth ? 'text' : 'password'"
                autocomplete="off"
                spellcheck="false"
                placeholder="粘贴授权后包含 tgAuthResult=... 的完整网址"
              />
              <button class="icon-btn" type="button" :aria-label="showTelegramAuth ? '隐藏 Telegram 授权结果' : '显示 Telegram 授权结果'" @click="showTelegramAuth = !showTelegramAuth">
                <Icon :name="showTelegramAuth ? 'eyeOff' : 'eye'" />
              </button>
            </div>
            <span class="hint">授权结果仅用于本次换取令牌，不会保存到磁盘或日志中。</span>
          </div>
        </section>

        <div class="field">
          <label for="acc-at2">Access Token</label>
          <div class="input-wrap">
            <input id="acc-at2" :value="tokens.accessToken.saved || form.accessToken" class="input mono" :type="tokens.accessToken.visible ? 'text' : 'password'" autocomplete="off" spellcheck="false" :disabled="usingTelegramAuth || submittingTelegram" :placeholder="(usingTelegramAuth || submittingTelegram) ? '将由 Telegram 授权自动换取' : (keep('accessToken') || 'auth_token，可带 Bearer 前缀')" @input="tokenInput('accessToken', $event)" />
            <button class="icon-btn" type="button" :disabled="usingTelegramAuth || submittingTelegram" :aria-label="tokens.accessToken.visible ? '隐藏 Access Token' : '显示 Access Token'" @click="toggleToken('accessToken')"><Icon :name="tokens.accessToken.loading ? 'loader' : tokens.accessToken.visible ? 'eyeOff' : 'eye'" /></button>
          </div>
        </div>
        <div class="field">
          <label for="acc-rt">Refresh Token</label>
          <div class="input-wrap">
            <input id="acc-rt" :value="tokens.refreshToken.saved || form.refreshToken" class="input mono" :type="tokens.refreshToken.visible ? 'text' : 'password'" autocomplete="off" spellcheck="false" :disabled="usingTelegramAuth || submittingTelegram" :placeholder="(usingTelegramAuth || submittingTelegram) ? '将由 Telegram 授权自动换取' : (keep('refreshToken') || 'refresh_token（推荐填写）')" @input="tokenInput('refreshToken', $event)" />
            <button class="icon-btn" type="button" :disabled="usingTelegramAuth || submittingTelegram" :aria-label="tokens.refreshToken.visible ? '隐藏 Refresh Token' : '显示 Refresh Token'" @click="toggleToken('refreshToken')"><Icon :name="tokens.refreshToken.loading ? 'loader' : tokens.refreshToken.visible ? 'eyeOff' : 'eye'" /></button>
          </div>
          <span v-if="usingTelegramAuth || submittingTelegram" class="hint">已填写 Telegram 授权结果，保存时会忽略手动令牌并由服务端换取全新令牌对。</span>
        </div>
      </template>

      <section class="form-section">
        <div class="section-title">
          <label class="switch">
            <input v-model="form.scheduleEnabled" type="checkbox" />
            <span class="track"></span>
            每天自动签到
          </label>
        </div>
        <div v-if="form.scheduleEnabled" class="grid-2">
          <div class="field">
            <label for="acc-time">签到时间</label>
            <input id="acc-time" v-model="form.time" class="input" type="time" step="60" />
          </div>
          <div class="field">
            <label for="acc-jitter">随机延后</label>
            <select id="acc-jitter" v-model.number="form.jitter" class="select input">
              <option :value="0">准点执行</option>
              <option :value="5">0–5 分钟</option>
              <option :value="10">0–10 分钟</option>
              <option :value="30">0–30 分钟</option>
              <option :value="60">0–60 分钟</option>
            </select>
          </div>
        </div>
        <span class="hint">按「设置」里的时区（当前 {{ state.settings.timezone }}）执行。服务停机错过的签到会在启动后补签，失败会在 5 / 15 / 45 分钟后重试。</span>
      </section>

      <div class="field">
        <label for="acc-label">备注 <span class="muted small">（可选）</span></label>
        <input id="acc-label" v-model="form.label" class="input" maxlength="60" placeholder="例如：主号、小号" />
      </div>
    </template>

    <template v-if="state.sites.length" #footer>
      <button class="btn" type="button" @click="closeDialog">取消</button>
      <button class="btn primary" type="button" :disabled="saving || invalidated" @click="save">
        <Icon :name="saving ? 'loader' : 'check'" />{{ saving ? "登录验证中…" : "保存" }}
      </button>
    </template>
  </BaseModal>
</template>
