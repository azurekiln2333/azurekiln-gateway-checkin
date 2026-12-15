<script setup>
import { computed, onBeforeUnmount, reactive, ref, watch } from "vue";
import BaseModal from "./BaseModal.vue";
import Icon from "./Icon.vue";
import { post, put } from "../api.js";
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
  scheduleEnabled: props.account ? Boolean(props.account.schedule?.enabled) : true,
  time: props.account?.schedule?.time || "08:05",
  jitter: props.account?.schedule?.jitter ?? 10,
});
const showPassword = ref(false);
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
const verification = reactive({ code: "" });
const pendingAction = ref("");
const codeValid = computed(() => /^[A-Za-z0-9][A-Za-z0-9-]{3,62}$/.test(verification.code.trim()));

const site = computed(() => state.sites.find((item) => item.id === form.siteId) || null);
const gateway = computed(() => site.value?.gateway || "sub2api");
const has = computed(() => current.value?.has || {});
const groups = computed(() => ["sub2api", "newapi"].map((id) => ({
  id, label: GATEWAY_LABEL[id], sites: state.sites.filter((item) => item.gateway === id),
})).filter((group) => group.sites.length));

let operation;
let ephemeralId = `temporary_${crypto.randomUUID()}`;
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
  invalidated.value = true;
  operation?.abort();
  verification.code = "";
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
onBeforeUnmount(() => { operation?.abort(); clearTokenDisplays(); });
watch(() => [form.siteId, form.authMode, form.username, form.userId], clearTokenDisplays, { flush: "sync" });
watch(() => state.meta?.authed, (authed) => { if (authed === false) clearTokenDisplays(); }, { flush: "sync" });
watch(() => [form.siteId, form.authMode, form.username, form.password, form.totp, form.userId, form.accessToken, form.refreshToken], () => {
  operation?.abort();
  ephemeralId = `temporary_${crypto.randomUUID()}`;
  if (!invalidated.value) result.value = null;
  pendingAction.value = "";
  verification.code = "";
}, { flush: "sync" });

const keep = (field) => (editing.value && has.value[field] ? "已保存，留空则保持不变" : "");

const turnstileWarning = computed(() => form.authMode === "password" && site.value?.info?.turnstile);
watch(() => JSON.stringify([site.value?.baseUrl, site.value?.info?.turnstileSiteKey]), () => operation?.abort(), { flush: "sync" });

function payload() {
  const body = {
    label: form.label,
    authMode: form.authMode,
    schedule: { enabled: form.scheduleEnabled, time: form.time, jitter: Number(form.jitter) },
  };
  if (!editing.value) body.siteId = form.siteId;
  if (form.authMode === "password") {
    body.username = gateway.value === "newapi" ? form.username : form.username.trim();
    if (form.password) body.password = form.password;
    if (form.totp.trim()) body.totp = form.totp.trim();
  } else if (gateway.value === "newapi") {
    body.userId = String(form.userId).trim();
    if (form.accessToken.trim()) body.accessToken = form.accessToken.trim();
  } else {
    if (form.accessToken.trim()) body.accessToken = form.accessToken.trim();
    if (form.refreshToken.trim()) body.refreshToken = form.refreshToken.trim();
  }
  if (verification.code.trim()) body.code = verification.code.trim();
  return body;
}

async function runForm(action) {
  if (saving.value || (action !== "save" && editing.value) || !stillCurrent()) return;
  if (!form.siteId) { toast("请先选择站点", "warning"); return; }
  const continuing = pendingAction.value === action;
  pendingAction.value = action;
  result.value = null;
  saving.value = true;
  const controller = new AbortController();
  operation = controller;
  let input = payload();
  const operationSite = structuredClone({ baseUrl: site.value?.baseUrl, info: { turnstileSiteKey: site.value?.info?.turnstileSiteKey } });
  if (action === "save" && continuing) input.verify = true;
  try {
    while (!controller.signal.aborted && stillCurrent()) {
      const response = action === "save"
        ? current.value ? await put(`/api/accounts/${current.value.id}`, input) : await post("/api/accounts", input)
        : await post(`/api/accounts/${action === "preview" ? "preview" : "checkin-once"}`, input);
      delete input.turnstile;
      if (action === "save") {
        // Retain the first successful POST's ID even if verification pauses or
        // the user cancels. Every continuation is PUT, never another creation.
        // Advance expected before publishing to the synchronous live watcher;
        // publish a first creation before switching this dialog to its saved ID.
        if (!stillCurrent()) return;
        expectedBinding = accountBinding(response.account);
        replaceAccount(response.account);
        current.value = response.account;
      }
      if (controller.signal.aborted) return;
      if (site.value?.baseUrl !== operationSite.baseUrl || site.value?.info?.turnstileSiteKey !== operationSite.info?.turnstileSiteKey) {
        controller.abort();
        return;
      }
      const attention = action === "save" ? { ...response.account, ...response.verify } : response;
      if (attention.needTurnstile) {
        result.value = action === "save"
          ? { ok: false, message: response.verify?.message || "需要人机验证", account: response.account }
          : previewResult(response, action === "preview" ? "临时查询" : "临时签到");
        const token = await requestVerification({ site: site.value, accountId: current.value?.id || ephemeralId,
          action, kind: attention.turnstileKind || "login", signal: controller.signal });
        if (controller.signal.aborted || !stillCurrent()) return;
        input = { ...input, turnstile: token };
        if (action === "save") { delete input.siteId; input.verify = true; }
        continue;
      }
      if (action === "save") {
        const verify = response.verify;
        if (!verify || verify.ok) {
          toast(verify ? `已保存 · ${verify.message}` : "已保存", "success");
          emit("close");
        } else {
          result.value = { ok: false, message: verify.message, account: response.account };
          if (verify.needCode) { emit("need-code", response.account); emit("close"); }
        }
      } else {
        result.value = { ...previewResult(response, action === "preview" ? "临时查询" : "临时签到"),
          ...(action === "checkin-once" ? { checkedInAt: response.checkedInAt } : {}) };
      }
      return;
    }
  } catch (error) {
    if (!controller.signal.aborted) {
      result.value = action === "save"
        ? { ok: false, message: error.message, unsaved: !current.value, account: current.value }
        : { ok: false, ephemeral: true, message: `${action === "preview" ? "临时查询" : "临时签到"}未完成（未保存任何内容）：${error.message}` };
    }
  } finally {
    delete input.turnstile;
    delete input.code;
    verification.code = "";
    if (operation === controller) operation = null;
    saving.value = false;
  }
}

const save = () => runForm("save");
const queryOnce = () => runForm("preview");
const checkinOnce = () => runForm("checkin-once");
function closeDialog() { operation?.abort(); clearTokenDisplays(); emit("close"); }

function previewResult(preview, label) {
  if (!preview.ok) {
    return {
      ok: false,
      ephemeral: true,
      message: `${label}未完成（未保存任何内容）：${preview.message}`,
      account: { needTurnstile: preview.needTurnstile, turnstileKind: preview.turnstileKind, needCode: preview.needCode },
    };
  }
  const status = preview.status || {};
  const lines = [
    status.checkedIn ? "今日已签到" : status.canCheckin ? "可以签到" : "暂不可签到",
    status.balanceText ? `余额 ${status.balanceText}` : "",
    status.todayRewardText || status.rewardRangeText || "",
  ].filter(Boolean).join(" · ");
  return { ok: true, ephemeral: true, message: `${label}成功（未保存任何内容）：${lines || "无更多信息"}` };
}

async function continueVerification() {
  if (result.value?.account?.needCode && !codeValid.value) return;
  if (pendingAction.value === "preview") await queryOnce();
  else if (pendingAction.value === "checkin-once") await checkinOnce();
  else if (pendingAction.value === "save") await save();
}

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
            <Icon name="key" />账号密码 <span class="muted small">推荐</span>
          </button>
          <button type="button" role="tab" :class="{ active: form.authMode === 'token' }" @click="form.authMode = 'token'">
            <Icon name="shield" />令牌
          </button>
        </div>
      </div>

      <template v-if="form.authMode === 'password'">
        <div class="alert info">
          <Icon name="info" />
          <span class="grow">
            保存{{ gateway === "sub2api" ? "邮箱" : "用户名" }}和密码后全自动：令牌快到期时自动续期，续期失败自动重新登录，不需要再手动复制 Token。
          </span>
        </div>
        <div v-if="turnstileWarning" class="alert">
          <Icon name="alert" />
          <span class="grow">这个站点开启了人机验证（Turnstile），密码登录可能会被拦截，建议改用「令牌」方式。</span>
        </div>
        <div class="grid-2">
          <div class="field">
            <label for="acc-user">{{ gateway === "sub2api" ? "邮箱" : "用户名" }}</label>
            <input id="acc-user" v-model="form.username" class="input" :type="gateway === 'sub2api' ? 'email' : 'text'" autocomplete="username" :placeholder="gateway === 'sub2api' ? 'name@example.com' : '用户名或邮箱'" />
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
        <div class="alert info">
          <Icon name="info" />
          <span class="grow">在站点「个人设置 → 安全设置」生成<b>系统访问令牌</b>，用户 ID 显示在个人设置页。系统访问令牌长期有效，但不能自动续期。</span>
        </div>
        <div class="grid-2">
          <div class="field">
            <label for="acc-uid">用户 ID</label>
            <input id="acc-uid" v-model="form.userId" class="input" inputmode="numeric" placeholder="例如 1024" />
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
        <div class="alert info">
          <Icon name="info" />
          <span class="grow">在站点登录后，从浏览器开发者工具 → Application → Local Storage 复制 <code>auth_token</code> 与 <code>refresh_token</code>。有 Refresh Token 才能自动续期。</span>
        </div>
        <div class="field">
          <label for="acc-at2">Access Token</label>
          <div class="input-wrap">
            <input id="acc-at2" :value="tokens.accessToken.saved || form.accessToken" class="input mono" :type="tokens.accessToken.visible ? 'text' : 'password'" autocomplete="off" spellcheck="false" :placeholder="keep('accessToken') || 'auth_token，可带 Bearer 前缀'" @input="tokenInput('accessToken', $event)" />
            <button class="icon-btn" type="button" :aria-label="tokens.accessToken.visible ? '隐藏 Access Token' : '显示 Access Token'" @click="toggleToken('accessToken')"><Icon :name="tokens.accessToken.loading ? 'loader' : tokens.accessToken.visible ? 'eyeOff' : 'eye'" /></button>
          </div>
        </div>
        <div class="field">
          <label for="acc-rt">Refresh Token</label>
          <div class="input-wrap">
            <input id="acc-rt" :value="tokens.refreshToken.saved || form.refreshToken" class="input mono" :type="tokens.refreshToken.visible ? 'text' : 'password'" autocomplete="off" spellcheck="false" :placeholder="keep('refreshToken') || 'refresh_token（推荐填写）'" @input="tokenInput('refreshToken', $event)" />
            <button class="icon-btn" type="button" :aria-label="tokens.refreshToken.visible ? '隐藏 Refresh Token' : '显示 Refresh Token'" @click="toggleToken('refreshToken')"><Icon :name="tokens.refreshToken.loading ? 'loader' : tokens.refreshToken.visible ? 'eyeOff' : 'eye'" /></button>
          </div>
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

      <div v-if="result" class="alert" :class="result.unsaved ? 'danger' : result.ok ? 'success' : ''">
        <Icon :name="result.ok ? 'checkCircle' : 'alert'" />
        <span class="grow">
          <template v-if="result.unsaved">未保存：{{ result.message }}</template>
          <template v-else-if="result.ok">{{ result.message }}</template>
          <template v-else-if="result.ephemeral">{{ result.message }}</template>
          <template v-else>账号已保存，但验证没有通过：{{ result.message }}</template>
          <template v-if="result.account?.needTurnstile">可重试刚才的操作并批准浏览器验证扩展；每次验证结果仅使用一次。</template>
        </span>
      </div>
      <section v-if="result?.ephemeral && result.account?.needCode" class="form-section">
        <div class="section-title"><Icon name="shield" />两步验证</div>
        <div class="field">
          <label for="acc-code">验证码或恢复码</label>
          <input id="acc-code" v-model="verification.code" class="input mono" autocomplete="one-time-code" spellcheck="false" maxlength="63" @keydown.enter.prevent="continueVerification" />
          <span class="hint">临时登录最多保留 5 分钟；验证后继续刚才的操作，不保存账号。</span>
        </div>
        <button class="btn primary" type="button" :disabled="saving || !codeValid" @click="continueVerification">
          <Icon :name="saving ? 'loader' : 'check'" />验证并继续
        </button>
      </section>
    </template>

    <template v-if="state.sites.length" #footer>
      <button v-if="result && !result.unsaved && !result.ok" class="btn left" type="button" @click="closeDialog">稍后处理</button>
      <!-- The legacy page could check and check in before storing credentials. -->
      <button v-if="!editing" class="btn left" type="button" :disabled="saving" @click="queryOnce">
        <Icon :name="saving ? 'loader' : 'search'" />仅查询，不保存
      </button>
      <button v-if="!editing" class="btn left" type="button" :disabled="saving" @click="checkinOnce">
        <Icon :name="saving ? 'loader' : 'gift'" />签到一次，不保存
      </button>
      <button class="btn" type="button" @click="closeDialog">取消</button>
      <button class="btn primary" type="button" :disabled="saving || invalidated" @click="save">
        <Icon :name="saving ? 'loader' : 'check'" />{{ saving ? "登录验证中…" : editing ? "保存" : "保存并验证" }}
      </button>
    </template>
  </BaseModal>
</template>
