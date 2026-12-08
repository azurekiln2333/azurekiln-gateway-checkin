<script setup>
import { computed, onBeforeUnmount, ref, watch } from "vue";
import BaseModal from "./BaseModal.vue";
import Icon from "./Icon.vue";
import { post } from "../api.js";
import { replaceAccount, siteOf, state, toast } from "../state.js";
import { requestVerification } from "../verification.js";

const props = defineProps({ account: { type: Object, required: true }, action: { type: String, default: "login" } });
const emit = defineEmits(["close", "edit", "verified"]);

const code = ref("");
const busy = ref(false);
const error = ref("");
// 6–8 digits, or an alphanumeric recovery code such as `ABCD-EF12`.
const valid = computed(() => /^(?:\d{6,8}|[A-Za-z0-9][A-Za-z0-9-]{3,62})$/.test(code.value.trim()));

let operation;
const invalidated = ref(false);
const liveAccount = computed(() => state.accounts.find((account) => account.id === props.account.id));
const accountBinding = (account) => {
  const site = account && siteOf(account);
  if (!account || !site) return null;
  return JSON.stringify([account.id, account.siteId, account.username || "", account.userId || "", account.authMode,
    account.identity?.userId || "", account.identity?.username || "", account.identity?.email || "",
    new URL(site.baseUrl).origin, site.info?.turnstileSiteKey || ""]);
};
let expectedBinding = accountBinding(props.account);
function invalidate() {
  invalidated.value = true;
  operation?.abort();
  code.value = "";
  error.value = "账号信息或站点已改变，请关闭此窗口后重新发起操作";
}
function stillCurrent() {
  if (invalidated.value) return false;
  if (!expectedBinding || accountBinding(liveAccount.value) !== expectedBinding) { invalidate(); return false; }
  return true;
}
watch(() => accountBinding(liveAccount.value), (binding) => {
  if (!expectedBinding || binding !== expectedBinding) invalidate();
}, { flush: "sync", immediate: true });
onBeforeUnmount(() => operation?.abort());

async function login(body) {
  const controller = new AbortController();
  operation = controller;
  let input = { ...body };
  try {
    while (!controller.signal.aborted && stillCurrent()) {
      const target = liveAccount.value;
      const result = await post(`/api/accounts/${target.id}/login`, input);
      input = {};
      if (controller.signal.aborted || !stillCurrent()) return null;
      // An accepted response may legitimately establish the public identity.
      // Advance the expected binding before the synchronous live-state watcher.
      expectedBinding = accountBinding(result.account);
      replaceAccount(result.account);
      if (controller.signal.aborted || !stillCurrent()) return null;
      if (result.account.needTurnstile) {
        const answer = await requestVerification({ site: siteOf(result.account), accountId: result.account.id,
          action: props.action, kind: result.account.turnstileKind || "login", signal: controller.signal });
        if (controller.signal.aborted || !stillCurrent()) return null;
        input = { ...body, turnstile: answer };
        continue;
      }
      return result;
    }
    return null;
  } finally {
    delete input.turnstile;
    delete input.code;
    delete body.code;
    if (operation === controller) operation = null;
  }
}

async function submit() {
  if (!valid.value || busy.value || !stillCurrent()) return;
  busy.value = true;
  error.value = "";
  try {
    const result = await login({ code: code.value.trim() });
    if (!result) return;
    if (result.ok) {
      code.value = "";
      toast("两步验证通过，已登录", "success");
      emit("verified", result.account);
      emit("close");
    } else {
      error.value = result.message;
      code.value = "";
    }
  } catch (failure) {
    if (!invalidated.value) error.value = failure.message;
    code.value = "";
  } finally {
    busy.value = false;
  }
}

async function restart() {
  if (busy.value || !stillCurrent()) return;
  busy.value = true;
  error.value = "";
  code.value = "";
  try {
    const result = await login({});
    if (!result) return;
    error.value = result.ok ? "" : result.message;
    if (result.ok) { emit("verified", result.account); emit("close"); }
  } catch (failure) {
    if (!invalidated.value) error.value = failure.message;
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <BaseModal title="两步验证" subtitle="输入验证器 App 里的 6 位验证码，或账户里的一次性恢复码，完成这一次登录" narrow @close="emit('close')">
    <input
      v-model="code"
      class="code-input"
      inputmode="text"
      autocomplete="one-time-code"
      autocapitalize="characters"
      spellcheck="false"
      maxlength="64"
      placeholder="······"
      autofocus
      @keydown.enter.prevent="submit"
    />
    <div class="alert info">
      <Icon name="info" />
      <span class="grow">想以后全自动？<a href="#" @click.prevent="emit('edit')">编辑账号</a>填入 2FA 密钥，到期后会自动生成验证码重新登录。</span>
    </div>
    <p v-if="error" class="alert danger"><Icon name="alert" /><span class="grow">{{ error }}</span></p>
    <template #footer>
      <button class="btn left" type="button" :disabled="busy || invalidated" @click="restart">重新发起登录</button>
      <button class="btn" type="button" @click="emit('close')">取消</button>
      <button class="btn primary" type="button" :disabled="!valid || busy || invalidated" @click="submit">
        <Icon :name="busy ? 'loader' : 'check'" />验证
      </button>
    </template>
  </BaseModal>
</template>
