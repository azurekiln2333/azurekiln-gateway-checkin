<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import BaseModal from "./BaseModal.vue";
import Icon from "./Icon.vue";
import { cancelVerification, subscribeVerification } from "../verification.js";

const pending = ref(null);
const now = ref(Date.now());
let unsubscribe;
let timer;
const remaining = computed(() => Math.max(0, Math.ceil(((pending.value?.expiresAt || 0) - now.value) / 1000)));
const ACTION = { login: "登录", refresh: "续期", status: "查询状态", checkin: "签到", save: "保存后验证", preview: "临时查询", "checkin-once": "临时签到" };
function onEscape(event) {
  if (pending.value && event.key === "Escape") {
    event.stopImmediatePropagation();
    event.preventDefault();
    cancelVerification();
  }
}
onMounted(() => {
  document.addEventListener("keydown", onEscape, true);
  unsubscribe = subscribeVerification((value) => { pending.value = value; now.value = Date.now(); });
  timer = setInterval(() => { now.value = Date.now(); }, 1000);
});
onBeforeUnmount(() => { unsubscribe?.(); clearInterval(timer); document.removeEventListener("keydown", onEscape, true); cancelVerification(); });
</script>

<template>
  <BaseModal v-if="pending" title="人机验证" subtitle="使用已安装浏览器中的验证扩展，在原站完成真实验证" narrow @close="cancelVerification">
    <div class="alert info"><Icon name="shield" /><span class="grow">验证通过后继续{{ ACTION[pending.request.action] || '刚才的操作' }}。本次验证剩余 {{ remaining }} 秒。</span></div>
    <ol>
      <li>在当前面板点击浏览器工具栏中的「网关签到验证」扩展，核对站点和操作后批准。</li>
      <li>扩展打开原站窗口后，在该窗口再次点击扩展并启动独占验证组件。</li>
      <li>亲自完成原站的人机验证；结果仅用于本次操作，不会保存。</li>
    </ol>
    <p class="small muted">原站：{{ pending.request.siteOrigin }}。请勿在原站表单提交登录或签到；扩展只使用独立验证组件。</p>
    <p class="small muted">未安装扩展时，请先按项目说明加载轻量验证扩展，再重试。取消会保留当前表单和已保存账号。</p>
    <template #footer><button class="btn" type="button" @click="cancelVerification">取消验证</button></template>
  </BaseModal>
</template>
