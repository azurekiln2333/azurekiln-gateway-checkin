<script setup>
import { computed, ref } from "vue";
import BaseModal from "./BaseModal.vue";
import Icon from "./Icon.vue";
import { post } from "../api.js";
import { state, refresh, toast } from "../state.js";

const emit = defineEmits(["close"]);

const file = ref(null);
const policy = ref("skip");
const busy = ref("");
const message = ref("");
const messageKind = ref("");

const canExport = computed(() => state.accounts.length > 0);

// The previous page kept accounts in this browser only. Those keys are read
// once, offered for import, and left untouched until the import succeeds.
const LEGACY_KEYS = ["gateway-checkin.accounts.v2", "chatflows-checkin.accounts.v1"];

function readLegacy() {
  for (const key of LEGACY_KEYS) {
    let text = "";
    try {
      text = window.localStorage.getItem(key) || "";
    } catch {
      return null;
    }
    if (!text) continue;
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      return { key, error: "旧版账号数据不是有效的 JSON，已跳过。" };
    }
    if (!Array.isArray(parsed) && parsed?.version !== (key === LEGACY_KEYS[1] ? 1 : 2)) {
      return { key, error: "旧版账号数据版本不受支持，数据未改动。" };
    }
    const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.accounts) ? parsed.accounts : null;
    if (!list || !list.length) continue;
    if (key === LEGACY_KEYS[1]) {
      const fixedSite = "https://ai.chatflowsai.com";
      const invalid = list.some((item) => {
        if (!item || typeof item !== "object" || Array.isArray(item)
          || (Object.hasOwn(item, "provider") && item.provider !== "chatflows")) return true;
        if (!Object.hasOwn(item, "site")) return false;
        try {
          const url = new URL(item.site);
          const pathname = url.pathname.replace(/\/+$/, "").replace(/\/api$/i, "").replace(/\/+$/, "");
          return url.origin !== fixedSite || Boolean(pathname || url.username || url.password || url.search || url.hash);
        } catch { return true; }
      });
      if (invalid) return { key, error: "旧版 v1 账号包含无效的提供方或站点，数据未改动。" };
      return { key, accounts: list.map((item) => ({ ...item, provider: "chatflows", site: fixedSite })) };
    }
    return { key, accounts: list };
  }
  return null;
}

const legacy = ref(null);
legacy.value = readLegacy();
const legacyDocument = computed(() => (legacy.value?.accounts
  ? JSON.stringify({ format: "gateway-checkin-accounts", version: 2, accounts: legacy.value.accounts })
  : ""));

function notify(text, kind = "") {
  message.value = text;
  messageKind.value = kind;
}

async function download() {
  if (busy.value) return;
  busy.value = "export";
  notify("正在导出…");
  try {
    const response = await fetch("/api/export", { credentials: "same-origin", cache: "no-store" });
    if (!response.ok) {
      const data = await response.json().catch(() => null);
      throw new Error(data?.error?.message || `导出失败（HTTP ${response.status}）`);
    }
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "gateway-checkin-accounts.json";
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    notify("已导出账号文件；该文件包含账号密码和令牌，请妥善保管。", "success");
  } catch (error) {
    notify(error.message, "error");
  } finally {
    busy.value = "";
  }
}

function choose(event) {
  file.value = event.target.files?.[0] || null;
  if (file.value) notify("已选择账号文件，点击「导入账号」后先完整校验再写入。");
}

async function migrateLegacy() {
  if (busy.value || !legacyDocument.value) return;
  busy.value = "legacy";
  notify("正在导入旧浏览器里的账号…");
  try {
    const result = await post("/api/import", { file: legacyDocument.value, policy: policy.value });
    await refresh();
    // v1 is the original rollback backup and must never be altered, even after
    // migration. Keep the existing successful-v2 cleanup behavior unchanged.
    const keepBackup = legacy.value.key === LEGACY_KEYS[1];
    if (!keepBackup) {
      try {
        window.localStorage.removeItem(legacy.value.key);
      } catch {
        // A blocked storage write is harmless: the accounts already exist server-side.
      }
    }
    legacy.value = keepBackup ? null : readLegacy();
    notify(`旧账号已导入：新增 ${result.added}，替换 ${result.updated}，跳过重复 ${result.skipped}。`
      + (keepBackup ? "旧版 v1 原值保留为备份。" : "该浏览器里的旧副本已清除，之后以服务端保存的账号为准。"), "success");
    toast(`已导入浏览器中的旧账号：新增 ${result.added}`, "success");
  } catch (error) {
    notify(`导入失败，旧浏览器数据未改动：${error.message}`, "error");
  } finally {
    busy.value = "";
  }
}

async function upload() {
  if (busy.value || !file.value) return;
  busy.value = "import";
  notify("正在导入…");
  try {
    const text = await file.value.text();
    const result = await post("/api/import", { file: text, policy: policy.value });
    await refresh();
    notify(`导入完成：新增 ${result.added}，替换 ${result.updated}，跳过重复 ${result.skipped}。`
      + "导入文件包含账号凭据，请确认来源可信。", "success");
    toast(`导入完成：新增 ${result.added}，替换 ${result.updated}，跳过 ${result.skipped}`, "success");
  } catch (error) {
    notify(`导入失败，未更改任何数据：${error.message}`, "error");
  } finally {
    busy.value = "";
  }
}
</script>

<template>
  <BaseModal
    title="导入与导出"
    subtitle="导出的 JSON 保留供应商、站点、账号 ID、备注和凭据；文件包含账号密码和令牌，请只保存在自己控制的位置。"
    @close="emit('close')"
  >
    <section v-if="legacy" class="form-section">
      <div class="section-title"><Icon name="history" />这个浏览器里的旧账号</div>
      <p v-if="legacy.error" class="small muted">{{ legacy.error }}</p>
      <template v-else>
        <p class="small muted">
          旧版页面在此浏览器保存了 {{ legacy.accounts.length }} 个账号（<code>{{ legacy.key }}</code>）。
          导入后统一由服务端加密保存；{{ legacy.key === LEGACY_KEYS[1] ? 'v1 原值保留为备份。' : '导入成功才会清除浏览器副本。' }}
        </p>
        <button class="btn primary" type="button" :disabled="!!busy" @click="migrateLegacy">
          <Icon :name="busy === 'legacy' ? 'loader' : 'check'" />导入这 {{ legacy.accounts.length }} 个旧账号
        </button>
      </template>
    </section>

    <section class="form-section">
      <div class="section-title"><Icon name="shieldCheck" />导出</div>
      <p class="small muted">导出文件含账号密码、令牌和 2FA 密钥（如有）。拿到文件的人可以直接登录这些账号。</p>
      <button class="btn" type="button" :disabled="!canExport || !!busy" @click="download">
        <Icon :name="busy === 'export' ? 'loader' : 'external'" />导出账号
      </button>
    </section>

    <section class="form-section">
      <div class="section-title"><Icon name="history" />导入</div>
      <div class="field">
        <label for="import-file">导入账号文件（JSON）</label>
        <input id="import-file" class="input" type="file" accept="application/json,.json" :disabled="!!busy" @change="choose" />
      </div>
      <div class="field">
        <label for="import-policy">重复账号处理</label>
        <select id="import-policy" v-model="policy" class="select input" :disabled="!!busy">
          <option value="skip">保留现有账号</option>
          <option value="replace">用导入账号替换</option>
        </select>
      </div>
      <p class="small muted">先完整校验文件再一次性写入；任何一个账号无效都不会改动现有数据。重复按站点 + 用户名 / 用户 ID 判断。</p>
      <button class="btn primary" type="button" :disabled="!file || !!busy" @click="upload">
        <Icon :name="busy === 'import' ? 'loader' : 'check'" />导入账号
      </button>
    </section>

    <p v-if="message" class="alert" :class="messageKind"><Icon name="info" /><span class="grow">{{ message }}</span></p>

    <template #footer>
      <button class="btn" type="button" @click="emit('close')">关闭</button>
    </template>
  </BaseModal>
</template>
