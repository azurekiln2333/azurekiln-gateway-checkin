<script setup>
import { computed, ref, watch } from "vue";
import BaseModal from "./BaseModal.vue";
import { state } from "../state.js";
import { dayTime, stamp } from "../format.js";

const props = defineProps({ item: { type: Object, required: true } });
const detail = ref(null);
const timezone = computed(() => state.settings.timezone);

const KIND = {
  checkin: {
    label: "签到",
    path: "M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm-1.4 14.2-4.2-4.2 1.4-1.4 2.8 2.8 5.6-5.6 1.4 1.4-7 7Z",
  },
  login: {
    label: "登录",
    path: "M11 7 9.6 8.4l2.6 2.6H2v2h10.2l-2.6 2.6L11 17l5-5-5-5ZM20 3h-8v2h8v14h-8v2h8a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2Z",
  },
  refresh: {
    label: "续期",
    path: "M17.7 6.3A8 8 0 0 0 4 12h2a6 6 0 0 1 10.2-4.2L13 11h8V3l-3.3 3.3ZM18 12a6 6 0 0 1-10.2 4.2L11 13H3v8l3.3-3.3A8 8 0 0 0 20 12h-2Z",
  },
  status: {
    label: "查询",
    path: "M10 2a8 8 0 1 0 4.9 14.3l5.4 5.4 1.4-1.4-5.4-5.4A8 8 0 0 0 10 2Zm0 2a6 6 0 1 1 0 12 6 6 0 0 1 0-12Z",
  },
};
const RESULT = {
  success: { tone: "ok", label: "成功" },
  already: { tone: "ok", label: "已签到" },
  unavailable: { tone: "neutral", label: "不可签到" },
  failed: { tone: "fail", label: "失败" },
  attention: { tone: "warn", label: "需人工验证" },
};

function kindOf(item) {
  return KIND[item.kind] || { ...KIND.status, label: item.kind || KIND.status.label };
}

function resultOf(item) {
  return RESULT[item.result] || {
    tone: item.ok === true ? "ok" : item.ok === false ? "fail" : "neutral",
    label: item.result || (item.ok === true ? "成功" : item.ok === false ? "失败" : "—"),
  };
}

const kind = computed(() => kindOf(props.item));
const outcome = computed(() => resultOf(props.item));

function openDetail() {
  detail.value = { ...props.item };
}

watch(() => state.contextVersion, () => { detail.value = null; }, { flush: "sync" });
</script>

<template>
  <button class="activity-entry" type="button" aria-haspopup="dialog" @click="openDetail">
    <span class="activity-icon" :class="outcome.tone" aria-hidden="true">
      <svg class="entry-glyph" viewBox="0 0 24 24" fill="currentColor" focusable="false">
        <path :d="kind.path" fill-rule="evenodd" clip-rule="evenodd" />
      </svg>
    </span>
    <span class="activity-body">
      <span class="line">{{ kind.label }} · {{ props.item.message }}</span>
      <span class="who">
        <span class="entry-owner">{{ props.item.name || "—" }}<span v-if="props.item.siteName"> · {{ props.item.siteName }}</span></span>
        <time class="entry-time" :datetime="props.item.at" :title="stamp(props.item.at, timezone)">{{ dayTime(props.item.at, timezone) }}</time>
      </span>
    </span>
  </button>

  <BaseModal v-if="detail" title="动态详情" narrow :close-on-backdrop="false" @close="detail = null">
    <p class="entry-message">{{ detail.message || "—" }}</p>
    <dl class="entry-facts">
      <div><dt>类型</dt><dd>{{ kindOf(detail).label }}</dd></div>
      <div><dt>状态</dt><dd class="entry-status" :class="resultOf(detail).tone">{{ resultOf(detail).label }}</dd></div>
      <div><dt>账号</dt><dd>{{ detail.name || "—" }}</dd></div>
      <div><dt>站点</dt><dd>{{ detail.siteName || "—" }}</dd></div>
      <div class="entry-wide">
        <dt>时间</dt>
        <dd><time :datetime="detail.at">{{ stamp(detail.at, timezone) }}</time><span class="entry-zone">{{ timezone }}</span></dd>
      </div>
      <div v-if="detail.rewardText" class="entry-wide"><dt>奖励</dt><dd>{{ detail.rewardText }}</dd></div>
      <div v-if="detail.batchSummary" class="entry-wide">
        <dt>本批统计</dt>
        <dd>{{ detail.batchSummary }}<span v-if="detail.batchFinishedAt" class="entry-finished">完成时间 <time :datetime="detail.batchFinishedAt">{{ stamp(detail.batchFinishedAt, timezone) }}</time></span></dd>
      </div>
    </dl>
    <template #footer>
      <button class="btn" type="button" @click="detail = null">知道了</button>
    </template>
  </BaseModal>
</template>

<style scoped>
.activity-entry {
  box-sizing: border-box;
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  min-width: 0;
  height: 72px;
  min-height: 72px;
  max-height: 72px;
  padding: 12px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--panel);
  color: var(--text);
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.activity-entry:hover {
  border-color: var(--border-strong);
  background: var(--hover);
}

.activity-entry:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.activity-icon {
  display: grid;
  place-items: center;
  flex: 0 0 32px;
  width: 32px;
  height: 32px;
  border-radius: var(--radius-sm);
  background: var(--panel-3);
  color: var(--muted);
}

.activity-icon.ok {
  background: var(--ok-weak);
  color: var(--ok);
}

.activity-icon.fail {
  background: var(--danger-weak);
  color: var(--danger);
}

.activity-icon.warn {
  background: var(--warn-weak);
  color: var(--warn);
}

.entry-glyph {
  display: block;
  width: 18px;
  height: 18px;
}

.activity-body {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  grid-template-rows: 20px 18px;
  gap: 4px;
  flex: 1;
  min-width: 0;
}

.line {
  display: block;
  min-width: 0;
  overflow: hidden;
  color: var(--text);
  font-size: 13px;
  font-weight: 550;
  line-height: 20px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.who {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
  height: 18px;
  color: var(--muted);
  font-size: 12px;
  line-height: 18px;
  white-space: nowrap;
}

.entry-owner {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.entry-time {
  flex: none;
  color: var(--muted);
  font-variant-numeric: tabular-nums;
}

.entry-message {
  min-width: 0;
  max-width: 100%;
  margin: 0;
  padding: 12px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--panel-2);
  color: var(--text);
  font-size: 13px;
  line-height: 1.65;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}

.entry-facts {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0 16px;
  min-width: 0;
  margin: 0;
}

.entry-facts > div {
  min-width: 0;
  padding: 10px 0;
  border-bottom: 1px solid var(--border);
}

.entry-facts > div:last-child {
  border-bottom: 0;
}

.entry-facts dt {
  margin: 0 0 4px;
  color: var(--muted);
  font-size: 12px;
}

.entry-facts dd {
  margin: 0;
  color: var(--text-2);
  font-size: 13px;
  line-height: 1.6;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}

.entry-facts .entry-wide {
  grid-column: 1 / -1;
}

.entry-status.ok { color: var(--ok); }
.entry-status.fail { color: var(--danger); }
.entry-status.warn { color: var(--warn); }

.entry-zone {
  display: inline-block;
  margin-left: 8px;
  color: var(--muted);
  font-size: 12px;
}

.entry-finished {
  display: block;
  margin-top: 6px;
  color: var(--muted);
  font-size: 12px;
}
</style>
