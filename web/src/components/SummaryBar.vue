<script setup>
import { computed } from "vue";
import Icon from "./Icon.vue";
import { state, checkedToday } from "../state.js";
import { dayTime } from "../format.js";

const emit = defineEmits(["checkin-all"]);

const enabled = computed(() => state.accounts.filter((account) => account.enabled));
const done = computed(() => enabled.value.filter((account) => checkedToday(account)).length);
const attention = computed(() => state.accounts.filter((account) => account.attention).length);
const next = computed(() => enabled.value
  .filter((account) => account.schedule?.enabled && account.nextRunAt)
  .sort((a, b) => Date.parse(a.nextRunAt) - Date.parse(b.nextRunAt))[0] || null);
const renewing = computed(() => enabled.value.filter((account) => account.session?.autoRenew).length);
const batch = computed(() => state.batch);
const percent = computed(() => (enabled.value.length ? Math.round((done.value / enabled.value.length) * 100) : 0));
const batchPercent = computed(() => (batch.value?.total ? Math.round((batch.value.done / batch.value.total) * 100) : 0));

function nameOf(account) {
  return account.label || account.identity?.email || account.identity?.username || account.username || "账号";
}
</script>

<template>
  <section class="summary">
    <div class="panel stat">
      <span class="k"><Icon name="checkCircle" /> 今日签到</span>
      <span class="v">{{ done }}<small> / {{ enabled.length }}</small></span>
      <div class="progress" aria-hidden="true"><i :style="{ width: `${percent}%` }"></i></div>
    </div>
    <div class="panel stat" :class="{ warn: attention }">
      <span class="k"><Icon name="alert" /> 需要处理</span>
      <span class="v">{{ attention }}</span>
      <span class="sub">{{ attention ? "两步验证、人机验证或凭证失效" : "所有账号运行正常" }}</span>
    </div>
    <div class="panel stat">
      <span class="k"><Icon name="clock" /> 下次自动签到</span>
      <span class="v">{{ next ? dayTime(next.nextRunAt, state.settings.timezone).split(" ")[1] : "—" }}</span>
      <span class="sub">{{ next ? `${dayTime(next.nextRunAt, state.settings.timezone).split(" ")[0]} · ${nameOf(next)}` : "还没有开启定时签到的账号" }}</span>
    </div>
    <div class="panel stat action">
      <span class="k"><Icon name="zap" /> {{ renewing }} 个账号自动续期中</span>
      <template v-if="batch?.running">
        <span class="sub">正在签到 {{ batch.done }} / {{ batch.total }}</span>
        <div class="progress" aria-hidden="true"><i :style="{ width: `${batchPercent}%` }"></i></div>
      </template>
      <button class="btn block" type="button" :disabled="batch?.running || !enabled.length" @click="emit('checkin-all')">
        <Icon :name="batch?.running ? 'loader' : 'play'" />
        {{ batch?.running ? "签到中…" : "全部签到" }}
      </button>
    </div>
  </section>
</template>
