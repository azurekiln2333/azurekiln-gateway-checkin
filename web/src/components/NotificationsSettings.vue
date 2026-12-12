<script setup>
import { reactive, ref } from "vue";
import { api, post, put } from "../api.js";

const props = defineProps({ saving: { type: Boolean, default: false } });
const channels = [
  { id: "webhook", title: "通用 Webhook", toggle: "启用 Webhook", fields: [
    { key: "url", label: "Webhook 地址", has: "hasUrl" },
    { key: "headers", label: "自定义 Header（JSON）", has: "hasHeaders", json: true },
  ] },
  { id: "telegram", title: "Telegram Bot", toggle: "启用 Telegram", fields: [
    { key: "botToken", label: "Bot Token", has: "hasBotToken" },
    { key: "chatId", label: "Chat ID", has: "hasChatId" },
  ] },
  { id: "bark", title: "Bark", toggle: "启用 Bark", fields: [
    { key: "serverUrl", label: "Bark 服务器地址" },
    { key: "deviceKey", label: "Device Key", has: "hasDeviceKey" },
  ] },
];
const settings = ref(null);
const drafts = reactive({ webhook: { url: "", headers: "" }, telegram: { botToken: "", chatId: "" }, bark: { deviceKey: "" } });
const cleared = reactive({ webhook: {}, telegram: {}, bark: {} });
const results = reactive({});
const sending = reactive({});
const loadError = ref("");
let baseline = "";
let loading;

function configPayload() {
  return {
    channels: Object.fromEntries(channels.map(({ id }) => [id, {
      enabled: settings.value.channels[id].enabled,
      ...(id === "bark" ? { serverUrl: settings.value.channels.bark.serverUrl } : {}),
    }])),
    events: { ...settings.value.events },
  };
}

async function load() {
  loadError.value = "";
  try {
    settings.value = await api("/api/notifications");
    baseline = JSON.stringify(configPayload());
  } catch (error) { loadError.value = error.message; }
}
loading = load();

function retryLoad() { loading = load(); }

async function save() {
  await loading;
  // A failed notification read must not overwrite saved channels with defaults
  // or prevent an otherwise unchanged timezone-only save.
  if (!settings.value) return;
  const body = configPayload();
  let changed = JSON.stringify(body) !== baseline;
  for (const { id, fields } of channels) {
    for (const field of fields.filter((item) => item.has)) {
      const value = drafts[id][field.key].trim();
      if (!value && !cleared[id][field.key]) continue;
      changed = true;
      if (cleared[id][field.key]) body.channels[id][field.key] = null;
      else if (field.json) {
        let headers;
        try { headers = JSON.parse(value); } catch { throw new Error("自定义 Header 必须为 JSON 对象"); }
        if (!headers || typeof headers !== "object" || Array.isArray(headers)) throw new Error("自定义 Header 必须为 JSON 对象");
        body.channels[id][field.key] = headers;
      } else body.channels[id][field.key] = value;
    }
  }
  if (!changed) return;
  settings.value = await put("/api/notifications", body);
  for (const { id } of channels) {
    for (const key of Object.keys(drafts[id])) drafts[id][key] = "";
    cleared[id] = {};
    delete results[id];
  }
  baseline = JSON.stringify(configPayload());
}

async function sendTest(channel) {
  sending[channel] = true;
  delete results[channel];
  try {
    const result = await post("/api/notifications/test", { channel });
    results[channel] = { ok: result.ok, message: result.ok ? result.message : `通知发送失败：${result.message}` };
  } catch (error) { results[channel] = { ok: false, message: `通知发送失败：${error.message}` }; }
  finally { sending[channel] = false; }
}

const placeholder = (channel, field) => cleared[channel][field.key] ? "保存后移除" : field.has && settings.value.channels[channel][field.has] ? "已保存，留空则保持不变" : "";
defineExpose({ save });
</script>

<template>
  <section class="form-section notification-settings" aria-label="签到通知">
    <div class="section-title">签到通知</div>
    <p class="hint">密钥只写不读；测试使用已保存的渠道配置。相同账号和原因的通知六小时内只发送一次。</p>
    <div v-if="loadError" class="alert danger" role="status">
      <span class="grow">{{ loadError }}</span>
      <button class="btn sm" type="button" @click="retryLoad">重试</button>
    </div>
    <p v-else-if="!settings" class="hint" role="status">正在读取通知设置…</p>
    <template v-if="settings">
      <details v-for="channel in channels" :key="channel.id" class="notification-channel">
        <summary>{{ channel.title }}</summary>
        <div class="notification-fields">
          <label class="switch">
            <input v-model="settings.channels[channel.id].enabled" type="checkbox" :disabled="props.saving" />
            <span class="track"></span>{{ channel.toggle }}
          </label>
          <div v-for="field in channel.fields" :key="field.key" class="field">
            <label :for="`notify-${channel.id}-${field.key}`">{{ field.label }}</label>
            <textarea
              v-if="field.json" :id="`notify-${channel.id}-${field.key}`" v-model="drafts[channel.id][field.key]"
              class="input mono" rows="3" autocomplete="off" spellcheck="false" :placeholder="placeholder(channel.id, field)"
              :disabled="props.saving || cleared[channel.id][field.key]"
            ></textarea>
            <input
              v-else-if="field.has" :id="`notify-${channel.id}-${field.key}`" v-model="drafts[channel.id][field.key]"
              class="input mono" type="password" autocomplete="new-password" spellcheck="false"
              :placeholder="placeholder(channel.id, field)" :disabled="props.saving || cleared[channel.id][field.key]"
            />
            <input
              v-else :id="`notify-${channel.id}-${field.key}`" v-model="settings.channels[channel.id][field.key]"
              class="input" type="url" autocomplete="off" :disabled="props.saving"
            />
            <button
              v-if="field.has && settings.channels[channel.id][field.has]" class="btn sm" type="button"
              :aria-label="`${cleared[channel.id][field.key] ? '保留' : '移除'}${field.label}`" :disabled="props.saving"
              @click="cleared[channel.id][field.key] = !cleared[channel.id][field.key]"
            >{{ cleared[channel.id][field.key] ? "保留" : "移除" }}</button>
          </div>
          <button class="btn sm" type="button" :disabled="props.saving || sending[channel.id]" @click="sendTest(channel.id)">
            {{ sending[channel.id] ? "正在发送…" : "发送测试" }}
          </button>
          <p v-if="results[channel.id]" class="alert small" :class="results[channel.id].ok ? 'ok' : 'danger'" role="status">
            {{ results[channel.id].message }}
          </p>
        </div>
      </details>
      <label class="notification-event"><input v-model="settings.events.failure" type="checkbox" :disabled="props.saving" />签到失败通知</label>
      <label class="notification-event"><input v-model="settings.events.attention" type="checkbox" :disabled="props.saving" />需要处理通知</label>
      <label class="notification-event"><input v-model="settings.events.dailySummary" type="checkbox" :disabled="props.saving" />每日汇总</label>
      <div v-if="settings.events.dailySummary" class="field">
        <label for="notify-summary-time">汇总时间</label>
        <input id="notify-summary-time" v-model="settings.events.summaryTime" class="input" type="time" step="60" :disabled="props.saving" />
        <span class="hint">按定时签到时区，在当天定时任务及重试结束后发送。</span>
      </div>
    </template>
  </section>
</template>

<style scoped>
.notification-settings { min-width: 0; }

.notification-channel {
  min-width: 0;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--panel);
}

.notification-channel summary {
  padding: 10px 12px;
  border-radius: var(--radius-sm);
  color: var(--text-2);
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  overflow-wrap: anywhere;
}

.notification-channel summary:hover { background: var(--hover); }
.notification-channel summary::marker { color: var(--muted); }
.notification-channel[open] summary { border-bottom: 1px solid var(--border); border-radius: var(--radius-sm) var(--radius-sm) 0 0; }

.notification-fields {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 12px;
  min-width: 0;
  padding: 12px;
}

.notification-fields textarea.input { height: auto; min-height: 80px; padding: 8px 12px; resize: vertical; }
.notification-fields .field > .btn, .notification-fields > .btn { justify-self: start; }
.notification-fields .alert { min-width: 0; overflow-wrap: anywhere; }

.notification-event {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  color: var(--text-2);
  font-size: 13px;
  overflow-wrap: anywhere;
}

.notification-event input { flex: none; width: 16px; height: 16px; margin: 0; accent-color: var(--accent); }
.notification-channel summary:focus-visible, .notification-event input:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
</style>
