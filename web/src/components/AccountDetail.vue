<script setup>
import { computed, ref, watch } from "vue";
import BaseModal from "./BaseModal.vue";
import Icon from "./Icon.vue";
import { post } from "../api.js";
import { state, siteOf, replaceAccount, toast, freshStatus } from "../state.js";
import {
  GATEWAY_LABEL, dayKey, daysInMonth, firstWeekday, fromNow, stamp,
} from "../format.js";

const props = defineProps({ account: { type: Object, required: true } });
const emit = defineEmits(["close", "edit", "checkin", "status", "login", "renew", "code", "verification"]);

const tz = computed(() => state.settings.timezone);
const site = computed(() => siteOf(props.account));
const busy = computed(() => state.busy[props.account.id] || (props.account.busy ? "busy" : ""));
const turnstile = ref("");
const sendingTurnstile = ref(false);

const title = computed(() => props.account.label
  || props.account.identity?.email || props.account.identity?.username || props.account.username || "账号");

// Shared freshness controls action availability; historical cycle/calendar facts
// remain visible independently of the current eligibility cache.
const status = computed(() => freshStatus(props.account));
const monthKey = computed(() => dayKey(Date.now(), tz.value).slice(0, 7));

const RENEW_TEXT = {
  refresh: "Refresh Token 自动续期",
  password: "密码自动登录",
  "refresh+password": "自动续期，密码兜底",
};
const renewal = computed(() => RENEW_TEXT[props.account.session?.autoRenew] || "无法自动续期");

const credential = computed(() => {
  const session = props.account.session || {};
  return [
    { label: "到期时间", value: session.expiresAt ? stamp(session.expiresAt, tz.value) : "长期有效" },
    { label: "上次续期", value: session.lastRefreshAt ? stamp(session.lastRefreshAt, tz.value) : "—" },
    { label: "上次登录", value: session.lastLoginAt ? stamp(session.lastLoginAt, tz.value) : "—" },
    { label: "续期方式", value: renewal.value },
  ];
});

const checkedDays = computed(() => new Set((props.account.checkins || []).map((item) => item.day)));
const monthRecords = computed(() => new Map((props.account.status?.monthRecords || []).map((item) => [item.date, item])));
const today = computed(() => dayKey(Date.now(), tz.value));

/**
 * The calendar merges both sources: our own confirmed timeline and the month the
 * site publishes. A day counts as signed when either one says so, so a site that
 * only reports `monthRecords` still renders its history.
 */
const calendar = computed(() => {
  const records = props.account.status?.monthRecords || [];
  // Prefer the month the site actually reported, then the current cycle.
  const latestRecord = records.reduce((best, item) => (item?.date > (best || "") ? item.date : best), "");
  const key = /^\d{4}-\d{2}-\d{2}$/.test(latestRecord)
    ? latestRecord.slice(0, 7)
    : props.account.status?.periodKey && /^\d{4}-\d{2}/.test(props.account.status.periodKey)
      ? props.account.status.periodKey.slice(0, 7) : monthKey.value;
  const total = daysInMonth(key);
  const lead = firstWeekday(key);
  const cells = Array.from({ length: lead }, () => null);
  for (let day = 1; day <= total; day += 1) {
    const date = `${key}-${String(day).padStart(2, "0")}`;
    const record = monthRecords.value.get(date) || null;
    const local = checkedDays.value.has(date);
    cells.push({
      date,
      day,
      checked: local || Boolean(record),
      rewardText: record?.rewardText || null,
      isToday: date === today.value,
    });
  }
  return { key, cells };
});

const recentCount = computed(() => {
  const days = new Set(checkedDays.value);
  const since = dayKey(Date.now() - 29 * 86400000, tz.value);
  for (const date of monthRecords.value.keys()) if (date >= since && date <= today.value) days.add(date);
  return days.size;
});

// Re-query stale facts when this detail opens, rather than presenting a cached
// checkedIn flag as a reason to disable the action indefinitely.
watch(() => props.account.id, () => { if (!freshStatus(props.account)) emit("status"); }, { immediate: true });

const KIND_TEXT = { checkin: "签到", login: "登录", refresh: "续期", status: "查询" };
const timeline = computed(() => (props.account.history || []).slice(0, 20).map((item) => ({
  ...item,
  kindText: KIND_TEXT[item.kind] || item.kind,
  when: stamp(item.at, tz.value),
})));

const period = computed(() => props.account.status?.periodKey || "—");
const checkedInAt = computed(() => (props.account.status?.checkedInAt ? stamp(props.account.status.checkedInAt, tz.value) : "—"));
const nextResetAt = computed(() => (props.account.status?.nextResetAt ? stamp(props.account.status.nextResetAt, tz.value) : "—"));
const balance = computed(() => props.account.status?.balanceText || "—");
const reward = computed(() => status.value?.todayRewardText || status.value?.rewardRangeText || "—");
const needsTurnstile = computed(() => Boolean(props.account.needTurnstile));

const canCheckin = computed(() => props.account.enabled && !busy.value && !status.value?.checkedIn);
async function submitTurnstile() {
  if (!turnstile.value.trim() || sendingTurnstile.value) return;
  sendingTurnstile.value = true;
  const value = turnstile.value.trim();
  try {
    const result = props.account.turnstileKind === "checkin"
      ? await post(`/api/accounts/${props.account.id}/checkin`, { turnstile: value })
      : await post(`/api/accounts/${props.account.id}/login`, { turnstile: value });
    replaceAccount(result.account);
    turnstile.value = "";
    const ok = result.ok ?? result.account?.lastRun?.result === "success";
    toast(ok ? "人机验证已通过" : (result.message || result.account?.lastRun?.message || "人机验证未通过"),
      ok ? "success" : "warning");
  } catch (error) {
    toast(error.message, "error");
  } finally {
    turnstile.value = "";
    sendingTurnstile.value = false;
  }
}
</script>

<template>
  <BaseModal :title="title" :subtitle="`${GATEWAY_LABEL[site?.gateway] || ''} · ${site?.name || ''} · 账号详情`" @close="emit('close')">
    <section class="detail-actions">
      <button class="btn primary sm" type="button" :disabled="!canCheckin" @click="emit('checkin')">
        <Icon name="check" />{{ status?.checkedIn ? "今日已签" : "立即签到" }}
      </button>
      <button class="btn sm" type="button" :disabled="!!busy || !props.account.enabled" @click="emit('status')">
        <Icon name="refresh" />刷新状态
      </button>
      <button class="btn sm" type="button" :disabled="!!busy" @click="emit('login')"><Icon name="login" />重新登录</button>
      <button class="btn sm" type="button" :disabled="!!busy" @click="emit('renew')"><Icon name="shieldCheck" />立即续期</button>
      <span class="spacer"></span>
      <button class="btn sm" type="button" @click="emit('edit')"><Icon name="edit" />编辑凭据</button>
    </section>

    <p v-if="props.account.attention" class="alert">
      <Icon name="alert" />
      <span class="grow">{{ props.account.attention }}</span>
      <button v-if="props.account.needCode" class="btn sm" type="button" @click="emit('code')">输入验证码</button>
    </p>

    <section v-if="needsTurnstile" class="form-section">
      <div class="section-title"><Icon name="shield" />人机验证（Turnstile）</div>
      <button class="btn primary" type="button" :disabled="!!busy" @click="emit('verification')"><Icon name="shield" />打开验证窗口并继续</button>
      <p class="small muted">
        使用浏览器验证扩展在原站完成验证并继续刚才的操作；下方保留手动提交方式，每个结果只使用一次。
      </p>
      <div class="input-row">
        <input
          v-model="turnstile"
          class="input mono"
          type="password"
          autocomplete="off"
          spellcheck="false"
          aria-label="Turnstile 验证结果"
          placeholder="粘贴站点返回的验证结果"
        />
        <button class="btn primary" type="button" :disabled="!turnstile.trim() || sendingTurnstile" @click="submitTurnstile">
          <Icon :name="sendingTurnstile ? 'loader' : 'check'" />提交
        </button>
      </div>
    </section>

    <dl class="facts detail-facts">
      <div><dt>本轮周期</dt><dd>{{ period }}</dd></div>
      <div><dt>签到时间</dt><dd>{{ checkedInAt }}</dd></div>
      <div><dt>下次重置</dt><dd>{{ nextResetAt }}</dd></div>
      <div><dt>当前余额</dt><dd>{{ balance }}</dd></div>
      <div><dt>今日奖励</dt><dd :class="{ ok: status?.todayRewardText }">{{ reward }}</dd></div>
      <div><dt>凭证状态</dt><dd>{{ props.account.session?.state === "valid" ? "有效" : props.account.session?.state === "expiring" ? "即将到期" : props.account.session?.state === "expired" ? "已过期" : "尚未登录" }}</dd></div>
    </dl>
    <p class="small muted">时间按 {{ tz }} 显示；没有的时间显示 “—”。</p>

    <section class="form-section">
      <div class="section-title"><Icon name="calendar" />{{ calendar.key }} 签到日历</div>
      <div class="calendar" role="grid" aria-label="签到日历">
        <span v-for="weekday in ['一', '二', '三', '四', '五', '六', '日']" :key="weekday" class="calendar-head">{{ weekday }}</span>
        <span v-for="(cell, index) in calendar.cells" :key="cell?.date || `blank-${index}`" class="calendar-cell"
          :class="{ blank: !cell, checked: cell?.checked, today: cell?.isToday }"
          :title="cell ? `${cell.date}${cell.checked ? ' 已签到' : ''}${cell.rewardText ? ` ${cell.rewardText}` : ''}` : ''">
          {{ cell?.day || "" }}
        </span>
      </div>
      <p class="small muted">
        最近 30 天已签到 {{ recentCount }} 次<span v-if="props.account.lastCheckedInAt"> · 上次 {{ fromNow(props.account.lastCheckedInAt) }}</span>。
      </p>
    </section>

    <section class="form-section">
      <div class="section-title"><Icon name="shieldCheck" />凭证详情</div>
      <dl class="detail-list">
        <div v-for="row in credential" :key="row.label"><dt>{{ row.label }}</dt><dd>{{ row.value }}</dd></div>
      </dl>
    </section>

    <section class="form-section">
      <div class="section-title"><Icon name="history" />history 时间线</div>
      <ul v-if="timeline.length" class="timeline">
        <li v-for="(item, index) in timeline" :key="`${item.at}-${index}`" :class="item.ok ? 'ok' : 'fail'">
          <span class="activity-icon" :class="item.ok ? 'ok' : 'fail'"><Icon :name="item.kind === 'checkin' ? 'checkCircle' : item.kind === 'login' ? 'login' : item.kind === 'refresh' ? 'refresh' : 'search'" /></span>
          <div class="activity-body">
            <div class="line">{{ item.kindText }} · {{ item.message }}</div>
            <div class="who">{{ item.when }}</div>
          </div>
        </li>
      </ul>
      <p v-else class="small muted">还没有记录。</p>
    </section>

    <template #footer>
      <button class="btn" type="button" @click="emit('close')">关闭</button>
    </template>
  </BaseModal>
</template>
