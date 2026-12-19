<script setup>
import { computed, onBeforeUnmount, ref } from "vue";
import Icon from "./Icon.vue";
import { state, siteOf, displayStatus } from "../state.js";
import { dayTime, fromNow, hueOf, hostOf } from "../format.js";

const props = defineProps({
  account: { type: Object, required: true },
  // "list" renders the same card content in a compact horizontal row.
  view: { type: String, default: "card", validator: (value) => ["card", "list"].includes(value) },
});
const emit = defineEmits(["checkin", "status", "edit", "login", "renew", "toggle", "remove", "code", "detail"]);

const menuOpen = ref(false);
const site = computed(() => siteOf(props.account));
const tz = computed(() => state.settings.timezone);
const busy = computed(() => state.busy[props.account.id] || (props.account.busy ? "busy" : ""));
const status = computed(() => displayStatus(props.account));

const title = computed(() => props.account.label
  || props.account.identity?.email || props.account.identity?.username || props.account.username || "未命名账号");
const subtitle = computed(() => {
  const who = props.account.label ? (props.account.identity?.email || props.account.identity?.username || props.account.username) : "";
  return [who, site.value?.name || hostOf(site.value?.baseUrl)].filter(Boolean).join(" · ");
});
const initial = computed(() => (title.value.trim()[0] || "?").toUpperCase());
const hue = computed(() => hueOf(props.account.id));

const pill = computed(() => {
  if (busy.value) return { kind: "accent", icon: "loader", text: { checkin: "签到中", status: "查询中", login: "登录中", renew: "续期中" }[busy.value] || "处理中" };
  if (!props.account.enabled) return { kind: "", icon: "pause", text: "已停用" };
  if (props.account.attention) return { kind: "warn", icon: "alert", text: "需处理" };
  if (status.value?.checkedIn) return { kind: "ok", icon: "check", text: "今日已签" };
  if (status.value?.canCheckin) return { kind: "accent", icon: "gift", text: "可签到" };
  if (status.value && !status.value.enabled) return { kind: "", icon: "info", text: "未开放签到" };
  if (status.value) return { kind: "", icon: "clock", text: "暂不可签" };
  return { kind: "", icon: "refresh", text: "待刷新" };
});

const balance = computed(() => props.account.status?.balanceText || "—");
const reward = computed(() => {
  if (status.value?.todayRewardText) return status.value.todayRewardText;
  if (status.value?.rewardRangeText) return status.value.rewardRangeText;
  return "—";
});
const rewardLabel = computed(() => (status.value?.todayRewardText ? "今日奖励" : "签到奖励"));

const RENEW_TEXT = {
  refresh: "Refresh Token 自动续期",
  password: "密码自动登录",
  "refresh+password": "自动续期，密码兜底",
};

const credential = computed(() => {
  const s = props.account.session || {};
  const auto = RENEW_TEXT[s.autoRenew] || "";
  const source = s.source === "telegram" ? "Telegram 授权 · " : "";
  if (s.state === "none") {
    return s.autoRenew ? { cls: "", text: `${source}尚未登录 · 将${auto}` } : { cls: "danger", text: `${source}没有可用凭证` };
  }
  if (s.state === "expired") {
    return s.autoRenew ? { cls: "warn", text: `${source}已过期 · 下次使用时${auto}` } : { cls: "danger", text: `${source}已过期且无法自动续期，请更新凭证` };
  }
  const expiry = s.expiresAt ? `${fromNow(s.expiresAt)}到期` : "长期有效";
  if (s.state === "expiring") {
    return s.autoRenew ? { cls: "warn", text: `${source}${expiry} · 即将${auto}` } : { cls: "warn", text: `${source}${expiry} · 无法自动续期` };
  }
  return { cls: "ok", text: `${source}凭证有效 · ${expiry}${auto ? ` · ${auto}` : ""}` };
});

const schedule = computed(() => {
  const sc = props.account.schedule || {};
  if (!sc.enabled) return null;
  const jitter = sc.jitter ? `（随机延后 ≤${sc.jitter} 分）` : "";
  const next = props.account.nextRunAt ? ` · 下次 ${dayTime(props.account.nextRunAt, tz.value)}` : "";
  return `每天 ${sc.time}${jitter}${next}`;
});

const RESULT = {
  success: { cls: "ok", label: "成功" },
  already: { cls: "ok", label: "已签" },
  unavailable: { cls: "", label: "不可签" },
  failed: { cls: "danger", label: "失败" },
  attention: { cls: "warn", label: "需处理" },
};
const SOURCE = { schedule: "定时", batch: "批量", manual: "手动" };
const lastRun = computed(() => {
  const run = props.account.lastRun;
  if (!run) return null;
  return {
    cls: RESULT[run.result]?.cls || "",
    text: `${dayTime(run.at, tz.value)} ${SOURCE[run.source] || ""}签到 · ${run.message}`,
  };
});

const canCheckin = computed(() => props.account.enabled && !busy.value && !status.value?.checkedIn);
const checkinLabel = computed(() => (busy.value === "checkin" ? "签到中…" : status.value?.checkedIn ? "已签到" : "立即签到"));

function pick(action) {
  menuOpen.value = false;
  emit(action);
}

/** Card body opens the detail drawer; interactive controls keep their own action. */
function openDetail(event) {
  if (event.target.closest?.("button, a, input, select, .menu")) return;
  emit("detail");
}

function onDocClick(event) {
  if (!event.target.closest?.(".menu-wrap")) menuOpen.value = false;
}
document.addEventListener("click", onDocClick);
onBeforeUnmount(() => document.removeEventListener("click", onDocClick));
</script>

<template>
  <article
    class="panel account"
    :class="{ disabled: !account.enabled, attention: account.attention, 'is-list': view === 'list' }"
    tabindex="0"
    @click="openDetail"
    @keydown.enter.self="emit('detail')"
  >
    <header class="account-head">
      <div class="avatar" :style="{ '--h': hue }">{{ initial }}</div>
      <div class="ident">
        <h3 :title="title">{{ title }}</h3>
        <p :title="site?.baseUrl">
          <span class="gw-badge xs" :class="site?.gateway">{{ site?.gateway === "sub2api" ? "S" : "N" }}</span>
          <span class="account-subtitle" :title="subtitle">{{ subtitle }}</span>
        </p>
      </div>
      <span class="pill" :class="pill.kind"><Icon :name="pill.icon" />{{ pill.text }}</span>
      <div class="menu-wrap">
        <button class="icon-btn" type="button" aria-label="更多操作" aria-haspopup="menu" :aria-expanded="menuOpen" @click="menuOpen = !menuOpen">
          <Icon name="more" />
        </button>
        <div v-if="menuOpen" class="menu" role="menu">
          <button type="button" role="menuitem" @click="pick('edit')"><Icon name="edit" />编辑账号</button>
          <button type="button" role="menuitem" :disabled="!!busy" @click="pick('login')"><Icon name="login" />重新登录</button>
          <button type="button" role="menuitem" :disabled="!!busy" @click="pick('renew')"><Icon name="refresh" />立即续期</button>
          <button type="button" role="menuitem" @click="pick('toggle')">
            <Icon :name="account.enabled ? 'pause' : 'play'" />{{ account.enabled ? "停用账号" : "启用账号" }}
          </button>
          <hr />
          <button type="button" role="menuitem" class="danger" @click="pick('remove')"><Icon name="trash" />删除账号</button>
        </div>
      </div>
    </header>

    <div v-if="account.attention" class="alert">
      <Icon name="alert" />
      <span class="grow account-attention-text" :title="account.attention">{{ account.attention }}</span>
      <button v-if="account.needCode" class="btn sm" type="button" @click="emit('code')">输入验证码</button>
      <button v-else class="btn sm" type="button" @click="emit('edit')">去处理</button>
    </div>

    <dl class="facts">
      <div>
        <dt>余额</dt>
        <dd :title="balance">{{ balance }}</dd>
      </div>
      <div>
        <dt>{{ rewardLabel }}</dt>
        <dd :class="{ ok: status?.todayRewardText }" :title="reward">{{ reward }}</dd>
      </div>
    </dl>

    <ul class="meta">
      <li>
        <Icon name="shieldCheck" />
        <span :class="credential.cls" :title="credential.text">{{ credential.text }}</span>
      </li>
      <li>
        <Icon name="clock" />
        <span v-if="schedule" :title="schedule">{{ schedule }}</span>
        <span v-else class="muted account-schedule-empty"><span>未开启定时签到 ·</span> <button class="link" type="button" @click="emit('edit')">设置</button></span>
      </li>
      <li v-if="lastRun" class="last-run">
        <Icon name="history" />
        <span :class="lastRun.cls" :title="lastRun.text">{{ lastRun.text }}</span>
      </li>
    </ul>

    <footer class="account-foot">
      <button class="btn primary sm" type="button" :disabled="!canCheckin" @click="emit('checkin')">
        <Icon :name="busy === 'checkin' ? 'loader' : 'check'" />{{ checkinLabel }}
      </button>
      <button class="btn sm" type="button" :disabled="!!busy || !account.enabled" @click="emit('status')">
        <Icon :name="busy === 'status' ? 'loader' : 'refresh'" />刷新状态
      </button>
      <span class="spacer"></span>
      <span v-if="account.statusAt" class="account-updated muted small" :title="dayTime(account.statusAt, tz)">{{ fromNow(account.statusAt) }}更新</span>
    </footer>
  </article>
</template>
