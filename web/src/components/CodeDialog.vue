<script setup>
import { computed, ref } from "vue";
import BaseModal from "./BaseModal.vue";
import Icon from "./Icon.vue";
import { post } from "../api.js";
import { replaceAccount, toast } from "../state.js";

const props = defineProps({ account: { type: Object, required: true } });
const emit = defineEmits(["close", "edit"]);

const code = ref("");
const busy = ref(false);
const error = ref("");
// 6–8 digits, or an alphanumeric recovery code such as `ABCD-EF12`.
const valid = computed(() => /^(?:\d{6,8}|[A-Za-z0-9][A-Za-z0-9-]{3,62})$/.test(code.value.trim()));

async function submit() {
  if (!valid.value || busy.value) return;
  busy.value = true;
  error.value = "";
  try {
    const result = await post(`/api/accounts/${props.account.id}/login`, { code: code.value.trim() });
    replaceAccount(result.account);
    if (result.ok) {
      toast("两步验证通过，已登录", "success");
      emit("close");
    } else {
      error.value = result.message;
      code.value = "";
    }
  } catch (failure) {
    error.value = failure.message;
  } finally {
    busy.value = false;
  }
}

async function restart() {
  busy.value = true;
  error.value = "";
  try {
    const result = await post(`/api/accounts/${props.account.id}/login`, {});
    replaceAccount(result.account);
    error.value = result.ok ? "" : result.message;
    if (result.ok) emit("close");
  } catch (failure) {
    error.value = failure.message;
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
      <button class="btn left" type="button" :disabled="busy" @click="restart">重新发起登录</button>
      <button class="btn" type="button" @click="emit('close')">取消</button>
      <button class="btn primary" type="button" :disabled="!valid || busy" @click="submit">
        <Icon :name="busy ? 'loader' : 'check'" />验证
      </button>
    </template>
  </BaseModal>
</template>
