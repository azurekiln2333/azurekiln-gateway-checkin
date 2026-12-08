<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import Icon from "./components/Icon.vue";
import SiteNav from "./components/SiteNav.vue";
import SummaryBar from "./components/SummaryBar.vue";
import AccountCard from "./components/AccountCard.vue";
import ActivityFeed from "./components/ActivityFeed.vue";
import AccountDialog from "./components/AccountDialog.vue";
import AccountDetail from "./components/AccountDetail.vue";
import BatchResults from "./components/BatchResults.vue";
import TransferDialog from "./components/TransferDialog.vue";
import SiteDialog from "./components/SiteDialog.vue";
import CodeDialog from "./components/CodeDialog.vue";
import SettingsDialog from "./components/SettingsDialog.vue";
import LoginGate from "./components/LoginGate.vue";
import PanelIdentity from "./components/PanelIdentity.vue";
import ToastStack from "./components/ToastStack.vue";
import { del, post, put } from "./api.js";
import {
  state, refresh, startPolling, pollSoon, replaceAccount, act, toast, onBatchFinished, freshStatus,
} from "./state.js";
import HumanVerificationDialog from "./components/HumanVerificationDialog.vue";
import { cancelVerification, requestVerification } from "./verification.js";
import { GATEWAY_LABEL, hostOf } from "./format.js";

const selected = ref("all");
const query = ref("");
const filter = ref("all");
const accountDialog = ref(null);
const detailAccountId = ref("");
const transferOpen = ref(false);
const siteDialog = ref(null);
const codeAccount = ref(null);
const settingsOpen = ref(false);

const needsLogin = computed(() => state.meta?.authRequired && !state.meta?.authed);
const currentSite = computed(() => state.sites.find((site) => site.id === selected.value) || null);
const detailAccount = computed(() => state.accounts.find((account) => account.id === detailAccountId.value) || null);

const heading = computed(() => {
  if (selected.value === "attention") return { title: "需要处理", sub: "两步验证、人机验证或凭证失效的账号" };
  if (currentSite.value) {
    return { title: currentSite.value.name, sub: `${GATEWAY_LABEL[currentSite.value.gateway]} · ${hostOf(currentSite.value.baseUrl)}` };
  }
  return { title: "全部账号", sub: `${state.sites.length} 个站点 · ${state.accounts.length} 个账号` };
});

const visible = computed(() => {
  const text = query.value.trim().toLowerCase();
  return state.accounts.filter((account) => {
    if (selected.value === "attention" && !account.attention) return false;
    if (currentSite.value && account.siteId !== currentSite.value.id) return false;
    if (filter.value === "pending" && (!account.enabled || freshStatus(account)?.checkedIn)) return false;
    if (filter.value === "scheduled" && !account.schedule?.enabled) return false;
    if (!text) return true;
    const haystack = [account.label, account.username, account.identity?.email, account.identity?.username, account.userId]
      .filter(Boolean).join(" ").toLowerCase();
    return haystack.includes(text);
  });
});

function label(account) {
  return account.label || account.identity?.email || account.identity?.username || account.username || "账号";
}

const RESULT_KIND = { success: "success", already: "success", unavailable: "info", failed: "error", attention: "warning" };
const pausedActions = new Map();
const operations = new Map();
const operationBinding = (account) => JSON.stringify([account.siteId, account.username, account.userId, account.authMode,
  state.sites.find((site) => site.id === account.siteId)?.baseUrl,
  state.sites.find((site) => site.id === account.siteId)?.info?.turnstileSiteKey]);

function openCode(account, action = pausedActions.get(account.id) || "login") {
  pausedActions.set(account.id, action);
  codeAccount.value = account;
}

async function runSaved(account, action) {
  return act(account.id, action === "refresh" ? "renew" : action, async () => {
    const controller = new AbortController();
    controller.binding = operationBinding(account);
    operations.set(account.id, controller);
    pausedActions.set(account.id, action);
    let target = account;
    let endpoint = action;
    let body = {};
    try {
      while (!controller.signal.aborted) {
        const result = await post(`/api/accounts/${target.id}/${endpoint}`, body);
        body = {}; // A returned answer is never retained for another POST.
        controller.binding = operationBinding(result.account);
        replaceAccount(result.account);
        target = result.account;
        if (controller.signal.aborted) return;
        if (target.needTurnstile) {
          const token = await requestVerification({
            site: state.sites.find((site) => site.id === target.siteId), accountId: target.id,
            action, kind: target.turnstileKind || "login", signal: controller.signal,
          });
          if (controller.signal.aborted) return;
          // /status has no verification input. Authenticate once, then return to
          // the original read instead of inventing a second route input shape.
          endpoint = action === "status" ? "login" : action;
          body = { turnstile: token };
          continue;
        }
        if (target.needCode) { openCode(target, action); return; }
        if (action === "status" && endpoint === "login" && result.ok) {
          endpoint = "status";
          continue;
        }
        const run = target.lastRun;
        if (action === "checkin") toast(`${label(target)}：${run?.message || "完成"}`, RESULT_KIND[run?.result] || "info");
        else if (action !== "status" || !result.ok) toast(`${label(target)}：${result.message}`, result.ok ? "success" : "warning");
        if (result.ok !== false && !target.attention) pausedActions.delete(target.id);
        return;
      }
    } catch (error) {
      toast(error.message, error.code === "CANCELLED" ? "info" : "warning");
    } finally {
      body = {};
      if (operations.get(account.id) === controller) operations.delete(account.id);
    }
  });
}

const doCheckin = (account) => runSaved(account, "checkin");
const doStatus = (account) => runSaved(account, "status");
const doLogin = (account) => runSaved(account, "login");
const doRenew = (account) => runSaved(account, "refresh");
const doVerification = (account) => runSaved(account, pausedActions.get(account.id)
  || (account.turnstileKind === "checkin" ? "checkin" : "login"));

async function onCodeVerified(account) {
  const action = pausedActions.get(account.id) || "login";
  codeAccount.value = null;
  if (["login", "refresh", "save"].includes(action)) { pausedActions.delete(account.id); return; }
  await runSaved(account, action);
}

watch(() => JSON.stringify([state.accounts.map((account) => [account.id, operationBinding(account)]),
  state.sites.map((site) => [site.id, site.baseUrl, site.info?.turnstileSiteKey])]), () => {
  for (const [id, controller] of operations) {
    const target = state.accounts.find((account) => account.id === id);
    if (!target || operationBinding(target) !== controller.binding) controller.abort();
  }
}, { flush: "sync" });
watch(selected, () => { for (const controller of operations.values()) controller.abort(); });
watch(needsLogin, (value) => { if (value) { for (const controller of operations.values()) controller.abort(); cancelVerification(); } });
watch(() => state.contextVersion, () => {
  for (const controller of operations.values()) controller.abort();
  operations.clear();
  pausedActions.clear();
  cancelVerification();
  accountDialog.value = null;
  detailAccountId.value = "";
  transferOpen.value = false;
  siteDialog.value = null;
  codeAccount.value = null;
  settingsOpen.value = false;
  selected.value = "all";
  query.value = "";
  filter.value = "all";
}, { flush: "sync" });
onBeforeUnmount(() => { for (const controller of operations.values()) controller.abort(); cancelVerification(); });

async function doToggle(account) {
  try {
    const { account: updated } = await put(`/api/accounts/${account.id}`, { enabled: !account.enabled, verify: false });
    replaceAccount(updated);
    toast(updated.enabled ? "账号已启用" : "账号已停用，不再自动签到和续期", "success");
  } catch (error) {
    toast(error.message, "error");
  }
}

async function doRemove(account) {
  if (!window.confirm(`确定删除账号「${label(account)}」？保存的密码和令牌会一并删除。`)) return;
  try {
    await del(`/api/accounts/${account.id}`);
    await refresh();
    toast("账号已删除", "success");
  } catch (error) {
    toast(error.message, "error");
  }
}

async function checkinAll() {
  try {
    const { batch } = await post("/api/checkin-all");
    state.batch = batch;
    toast(`开始为 ${batch.total} 个账号依次签到…`, "info");
    pollSoon();
  } catch (error) {
    toast(error.message, "error");
  }
}

onBatchFinished((batch) => {
  const count = (result) => batch.results.filter((item) => item.result === result).length;
  const failed = count("failed") + count("attention");
  toast(`全部签到完成：成功 ${count("success")}，已签 ${count("already")}，不可签 ${count("unavailable")}，失败 ${failed}`,
    failed ? "warning" : "success", 8000);
});

function openAccount(account = null) {
  if (account) operations.get(account.id)?.abort();
  accountDialog.value = { account, presetSiteId: currentSite.value?.id || "" };
}

function openSite(gateway = "", site = null) {
  siteDialog.value = { site, gateway };
}

function onSiteCreated(site) {
  siteDialog.value = null;
  selected.value = site.id;
  if (accountDialog.value) accountDialog.value = { account: null, presetSiteId: site.id };
  else openAccount();
}

function closeDetail() {
  operations.get(detailAccountId.value)?.abort();
  detailAccountId.value = "";
}

function editFromCode() {
  const account = codeAccount.value;
  codeAccount.value = null;
  openAccount(account);
}

onMounted(async () => {
  await refresh();
  startPolling();
});
</script>

<template>
  <LoginGate v-if="needsLogin" />
  <div v-else class="app">
    <header class="topbar">
      <div class="brand">
        <img src="/favicon.svg" alt="" />
        <div>
          <h1>网关签到</h1>
          <p>Sub2API · New API 多站点自动签到</p>
        </div>
      </div>
      <div class="top-actions">
        <PanelIdentity v-if="state.meta?.currentUser" />
        <button class="btn ghost" type="button" title="导入与导出" :disabled="state.workspaceChanging" @click="transferOpen = true"><Icon name="server" /><span class="hide-sm">导入 / 导出</span></button>
        <button class="btn ghost" type="button" title="设置" :disabled="state.workspaceChanging" @click="settingsOpen = true"><Icon name="settings" /><span class="hide-sm">设置</span></button>
        <button class="btn" type="button" :disabled="state.workspaceChanging" @click="openSite()"><Icon name="globe" /><span class="hide-sm">添加站点</span></button>
        <button class="btn primary" type="button" :disabled="state.workspaceChanging" @click="openAccount()"><Icon name="plus" />添加账号</button>
      </div>
    </header>

    <p v-if="state.loadError" class="alert danger banner"><Icon name="alert" /><span class="grow">{{ state.loadError }}</span></p>

    <div v-if="state.workspaceChanging" class="empty" role="status">
      <Icon name="loader" /><p>正在切换工作区…</p>
    </div>
    <div v-else class="layout">
      <aside class="sidebar">
        <SiteNav :selected="selected" @select="selected = $event" @add-site="openSite($event)" @edit-site="openSite('', $event)" />
      </aside>

      <main class="main">
        <SummaryBar @checkin-all="checkinAll" />

        <BatchResults />

        <div class="toolbar">
          <h2>{{ heading.title }} <span class="sub">{{ heading.sub }}</span></h2>
          <span class="spacer"></span>
          <div class="segmented">
            <button type="button" :class="{ active: filter === 'all' }" @click="filter = 'all'">全部</button>
            <button type="button" :class="{ active: filter === 'pending' }" @click="filter = 'pending'">未签到</button>
            <button type="button" :class="{ active: filter === 'scheduled' }" @click="filter = 'scheduled'">定时</button>
          </div>
          <label class="search">
            <Icon name="search" />
            <input v-model="query" class="input" type="search" placeholder="搜索账号" aria-label="搜索账号" />
          </label>
        </div>

        <div v-if="!state.ready" class="empty"><Icon name="loader" /><p>加载中…</p></div>

        <div v-else-if="!state.sites.length" class="empty">
          <div class="empty-illustration"><Icon name="sparkles" /></div>
          <h3>欢迎使用网关签到</h3>
          <p>先添加一个站点：Sub2API（例如 ChatflowsAI）或 New API。之后在站点下添加账号，保存账号密码就能全自动续期和每天定时签到。</p>
          <div class="row">
            <button class="btn primary lg" type="button" @click="openSite('sub2api')"><span class="gw-badge sub2api">S</span>添加 Sub2API 站点</button>
            <button class="btn lg" type="button" @click="openSite('newapi')"><span class="gw-badge newapi">N</span>添加 New API 站点</button>
          </div>
        </div>

        <div v-else-if="!visible.length" class="empty">
          <div class="empty-illustration"><Icon name="users" /></div>
          <h3>{{ state.accounts.length ? "没有符合条件的账号" : "还没有账号" }}</h3>
          <p v-if="!state.accounts.length">添加账号后会立即登录验证，并按你设置的时间每天自动签到。</p>
          <div class="row">
            <button class="btn primary" type="button" @click="openAccount()"><Icon name="plus" />添加账号</button>
            <button v-if="query || filter !== 'all'" class="btn" type="button" @click="query = ''; filter = 'all'">清除筛选</button>
          </div>
        </div>

        <div v-else class="grid">
          <AccountCard
            v-for="account in visible"
            :key="account.id"
            :account="account"
            @checkin="doCheckin(account)"
            @status="doStatus(account)"
            @edit="openAccount(account)"
            @login="doLogin(account)"
            @renew="doRenew(account)"
            @toggle="doToggle(account)"
            @remove="doRemove(account)"
            @code="openCode(account)"
            @detail="detailAccountId = account.id"
          />
        </div>
      </main>

      <ActivityFeed />
    </div>

    <AccountDetail
      v-if="detailAccount"
      :account="detailAccount"
      @close="closeDetail"
      @edit="openAccount(detailAccount); detailAccountId = ''"
      @checkin="doCheckin(detailAccount)"
      @status="doStatus(detailAccount)"
      @login="doLogin(detailAccount)"
      @renew="doRenew(detailAccount)"
      @code="openCode(detailAccount)"
      @verification="doVerification(detailAccount)"
    />
    <TransferDialog v-if="transferOpen" @close="transferOpen = false" />
    <AccountDialog
      v-if="accountDialog"
      :key="accountDialog.account?.id || accountDialog.presetSiteId || 'new'"
      :account="accountDialog.account"
      :preset-site-id="accountDialog.presetSiteId"
      @close="accountDialog = null"
      @add-site="openSite($event)"
      @need-code="openCode($event, 'save')"
    />
    <SiteDialog
      v-if="siteDialog"
      :site="siteDialog.site"
      :preset-gateway="siteDialog.gateway"
      @close="siteDialog = null"
      @created="onSiteCreated"
    />
    <CodeDialog v-if="codeAccount" :account="codeAccount" :action="pausedActions.get(codeAccount.id) || 'login'" @close="codeAccount = null" @edit="editFromCode" @verified="onCodeVerified" />
    <HumanVerificationDialog />
    <SettingsDialog v-if="settingsOpen" @close="settingsOpen = false" />
    <ToastStack />
  </div>
</template>
