<script setup>
import { computed, ref } from "vue";
import Icon from "./Icon.vue";
import { state } from "../state.js";
import { dayTime } from "../format.js";

const open = ref(true);
const batch = computed(() => state.batch);
const results = computed(() => (batch.value?.results || []).filter(Boolean));

const RESULT = {
  success: { cls: "ok", label: "成功" },
  already: { cls: "ok", label: "已签到" },
  unavailable: { cls: "", label: "不可签到" },
  failed: { cls: "danger", label: "失败" },
  attention: { cls: "warn", label: "需人工验证" },
};

const counts = computed(() => {
  const out = { success: 0, already: 0, unavailable: 0, failed: 0, attention: 0 };
  for (const item of results.value) out[item.result] = (out[item.result] || 0) + 1;
  return out;
});

const summary = computed(() => {
  const c = counts.value;
  return `共 ${results.value.length} 个账号：成功 ${c.success}，已签到 ${c.already}，不可签到 ${c.unavailable}，失败 ${c.failed}，需人工验证 ${c.attention}`;
});

/** A result keeps its own label so a later rename never hides a past run. */
function labelOf(item) {
  return item.label || item.currentLabel || "账号";
}
</script>

<template>
  <section v-if="results.length" class="panel batch-panel" aria-label="批量签到结果">
    <div class="batch-head">
      <Icon name="checkCircle" />
      <h3>批量签到结果</h3>
      <span v-if="batch?.finishedAt" class="muted small">{{ dayTime(batch.finishedAt, state.settings.timezone) }}</span>
      <button class="btn sm" type="button" :aria-expanded="open" @click="open = !open">
        <Icon :name="open ? 'x' : 'more'" />{{ open ? "收起" : "展开" }}
      </button>
    </div>
    <p class="small muted">{{ summary }}</p>
    <ul v-if="open" class="batch-list">
      <li v-for="item in results" :key="item.accountId">
        <span class="pill" :class="RESULT[item.result]?.cls || ''">{{ RESULT[item.result]?.label || item.result }}</span>
        <div class="grow">
          <div>{{ labelOf(item) }}<span v-if="item.siteName" class="who"> · {{ item.siteName }}</span></div>
          <div class="who">{{ item.message }}</div>
        </div>
      </li>
    </ul>
  </section>
</template>
