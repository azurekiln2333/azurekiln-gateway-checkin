<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import Icon from "./components/Icon.vue";
import SiteNav from "./components/SiteNav.vue";
import SummaryBar from "./components/SummaryBar.vue";
import AccountCard from "./components/AccountCard.vue";
import ActivityFeed from "./components/ActivityFeed.vue";
import AccountDialog from "./components/AccountDialog.vue";
import AccountDetail from "./components/AccountDetail.vue";
import TransferDialog from "./components/TransferDialog.vue";
import SiteDialog from "./components/SiteDialog.vue";
import CodeDialog from "./components/CodeDialog.vue";
import SettingsDialog from "./components/SettingsDialog.vue";
import LoginGate from "./components/LoginGate.vue";
import PanelIdentity from "./components/PanelIdentity.vue";
import ToastStack from "./components/ToastStack.vue";
import { del, post, put } from "./api.js";
import {
  state, refresh, startPolling, pollSoon, replaceAccount, act, toast, onBatchFinished, checkedToday,
} from "./state.js";
import HumanVerificationDialog from "./components/HumanVerificationDialog.vue";
import { cancelVerification, requestVerification } from "./verification.js";
import { GATEWAY_LABEL, hostOf } from "./format.js";

const selected = ref("all");
const query = ref("");
const filter = ref("all");

// The account view is a per-browser preference; unsupported storage keeps the card default.
const VIEW_STORAGE_KEY = "gc_account_view";
const VIEW_MODES = ["card", "list"];
function readViewMode() {
  try {
    const stored = window.localStorage.getItem(VIEW_STORAGE_KEY);
    return VIEW_MODES.includes(stored) ? stored : "card";
  } catch {
    return "card";
  }
}
function storeViewMode(mode) {
  try {
    window.localStorage.setItem(VIEW_STORAGE_KEY, mode);
  } catch {
    // Private browsing or disabled storage keeps the view for this session only.
  }
}
const viewMode = ref(readViewMode());
function setViewMode(mode) {
  if (!VIEW_MODES.includes(mode)) return;
  viewMode.value = mode;
  storeViewMode(mode);
}
const accountDialog = ref(null);
const detailAccountId = ref("");
const transferOpen = ref(false);
const siteDialog = ref(null);
const codeAccount = ref(null);
const settingsOpen = ref(false);
const sidebarCollapsed = ref(false);
const navOpen = ref(false);
const sidebar = ref(null);
const navigationToggle = ref(null);
const navigationMedia = window.matchMedia("(max-width: 1023px)");
const isMobile = ref(navigationMedia.matches);

function closeNavigation(restoreFocus = true) {
  const wasOpen = navOpen.value;
  navOpen.value = false;
  if (wasOpen && restoreFocus) nextTick(() => navigationToggle.value?.focus({ preventScroll: true }));
}

async function toggleNavigation() {
  if (navOpen.value) { closeNavigation(); return; }
  navOpen.value = true;
  await nextTick();
  if (navOpen.value) (sidebar.value?.querySelector(".nav-item.active") || sidebar.value)?.focus({ preventScroll: true });
}

function selectSite(value) {
  selected.value = value;
  closeNavigation();
}

function onNavigationMediaChange(event) {
  const focusWasInSidebar = sidebar.value?.contains(document.activeElement);
  isMobile.value = event.matches;
  closeNavigation(false);
  if (focusWasInSidebar) nextTick(() => navigationToggle.value?.focus({ preventScroll: true }));
}

function onNavigationKey(event) {
  if (event.defaultPrevented || !isMobile.value || !navOpen.value || !sidebar.value
    || document.querySelector(".modal-backdrop")) return;
  if (event.key === "Escape") {
    event.preventDefault();
    event.stopImmediatePropagation();
    closeNavigation();
    return;
  }
  if (event.key !== "Tab") return;
  const controls = [...sidebar.value.querySelectorAll("button, a[href], input, select, textarea, [tabindex]")]
    .filter((element) => element instanceof HTMLElement && element.tabIndex >= 0
      && !element.matches(":disabled") && !element.closest("[inert]") && element.getClientRects().length > 0);
  const first = controls[0];
  const last = controls[controls.length - 1];
  const active = document.activeElement;
  if (!first) {
    event.preventDefault();
    sidebar.value.focus({ preventScroll: true });
  } else if (!controls.includes(active) || (event.shiftKey ? active === first : active === last)) {
    event.preventDefault();
    (event.shiftKey ? last : first).focus({ preventScroll: true });
  }
}

const needsLogin = computed(() => state.meta?.authRequired && !state.meta?.authed);
// Until the first /api/state resolves the console shell must not mount; mounting
// it would flash an empty topbar/sidebar before the login gate takes over.
const booting = computed(() => !state.meta && !state.ready);
const bootFailed = computed(() => !state.meta && state.ready);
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
    if (filter.value === "pending" && (!account.enabled || checkedToday(account))) return false;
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

async function runSaved(account, action, { automatic = false } = {}) {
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
        replaceAccount(result.account, result.serverNow);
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
        else if (!automatic || !result.ok) toast(`${label(target)}：${result.message}`, result.ok ? "success" : "warning");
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
const doStatus = (account, options) => runSaved(account, "status", options);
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
watch(needsLogin, (value) => {
  if (value) {
    for (const controller of operations.values()) controller.abort();
    cancelVerification();
    closeNavigation(false);
  }
});
watch(() => state.contextVersion, () => {
  closeNavigation(false);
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
onBeforeUnmount(() => {
  for (const controller of operations.values()) controller.abort();
  cancelVerification();
  navigationMedia.removeEventListener("change", onNavigationMediaChange);
  document.removeEventListener("keydown", onNavigationKey);
});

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

async function openSite(gateway = "", site = null) {
  const fromDrawer = isMobile.value && navOpen.value;
  const contextVersion = state.contextVersion;
  closeNavigation(false);
  if (fromDrawer) {
    await nextTick();
    if (contextVersion !== state.contextVersion || state.workspaceChanging || needsLogin.value) return;
    navigationToggle.value?.focus({ preventScroll: true });
  }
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

// Reset the neutral boot screen before retrying so the placeholder is shown
// again instead of leaving the previous failure text on screen.
async function retryBoot() {
  state.ready = false;
  state.loadError = "";
  await refresh();
}

function editFromCode() {
  const account = codeAccount.value;
  codeAccount.value = null;
  openAccount(account);
}

onMounted(async () => {
  navigationMedia.addEventListener("change", onNavigationMediaChange);
  document.addEventListener("keydown", onNavigationKey);
  await refresh();
  startPolling();
});
</script>

<template>
  <div v-if="booting" class="boot-screen ak-boot-screen" role="status" aria-live="polite">
    <img class="boot-mark" src="/favicon.svg" alt="" />
    <span class="boot-status"><Icon name="loader" /><span>正在加载…</span></span>
  </div>
  <div v-else-if="bootFailed" class="boot-screen ak-boot-screen" role="alert">
    <img class="boot-mark" src="/favicon.svg" alt="" />
    <p class="boot-error">{{ state.loadError || "无法连接到服务，请稍后重试。" }}</p>
    <button class="btn primary" type="button" @click="retryBoot"><Icon name="refresh" />重试</button>
  </div>
  <LoginGate v-else-if="needsLogin" />
  <div v-else class="app ak-app" :class="{ 'sidebar-collapsed': sidebarCollapsed, 'is-collapsed': sidebarCollapsed }">
    <header class="topbar ak-topbar" :inert="isMobile && navOpen">
      <div class="topbar-start">
        <button
          v-if="isMobile"
          ref="navigationToggle"
          class="icon-btn nav-toggle"
          type="button"
          :aria-label="navOpen ? '关闭导航菜单' : '打开导航菜单'"
          :title="navOpen ? '关闭导航菜单' : '打开导航菜单'"
          aria-controls="site-navigation"
          :aria-expanded="navOpen"
          :disabled="state.workspaceChanging"
          @click="toggleNavigation"
        ><Icon name="menu" /></button>
        <button
          v-else
          ref="navigationToggle"
          class="icon-btn nav-toggle"
          type="button"
          :aria-label="sidebarCollapsed ? '展开侧栏' : '收起侧栏'"
          :title="sidebarCollapsed ? '展开侧栏' : '收起侧栏'"
          aria-controls="site-navigation"
          :aria-expanded="!sidebarCollapsed"
          :disabled="state.workspaceChanging"
          @click="sidebarCollapsed = !sidebarCollapsed"
        ><Icon :name="sidebarCollapsed ? 'sidebarExpand' : 'sidebarCollapse'" /></button>
        <div class="brand">
          <img src="/favicon.svg" alt="" />
          <div>
            <h1>网关签到</h1>
            <p>Sub2API · New API 多站点自动签到</p>
          </div>
        </div>
      </div>
      <div class="top-actions">
        <PanelIdentity v-if="state.meta?.currentUser" />
        <button class="btn ghost" type="button" aria-label="导入 / 导出" title="导入与导出" :disabled="state.workspaceChanging" @click="transferOpen = true"><Icon name="server" /><span class="hide-sm">导入 / 导出</span></button>
        <button class="btn ghost" type="button" aria-label="设置" title="设置" :disabled="state.workspaceChanging" @click="settingsOpen = true"><Icon name="settings" /><span class="hide-sm">设置</span></button>
      </div>
    </header>

    <p v-if="state.loadError" class="alert danger banner"><Icon name="alert" /><span class="grow">{{ state.loadError }}</span></p>

    <div v-if="state.workspaceChanging" class="empty ak-empty" role="status">
      <Icon name="loader" /><p>正在切换工作区…</p>
    </div>
    <div v-else class="layout ak-layout">
      <div v-if="isMobile" class="nav-overlay ak-nav-overlay" :class="{ 'is-visible': navOpen }" aria-hidden="true" @click="closeNavigation()"></div>
      <aside
        id="site-navigation"
        ref="sidebar"
        class="sidebar ak-sidebar"
        :class="{ 'is-open': navOpen }"
        :role="isMobile ? 'dialog' : undefined"
        :aria-label="isMobile ? '导航菜单' : undefined"
        :aria-modal="isMobile && navOpen ? true : undefined"
        :aria-hidden="isMobile && !navOpen ? true : undefined"
        :inert="isMobile && !navOpen"
        tabindex="-1"
      >
        <div v-if="isMobile" class="sidebar-head ak-sidebar-head">
          <span>站点</span>
          <button class="icon-btn" type="button" aria-label="关闭导航菜单" title="关闭导航菜单" @click="closeNavigation()"><Icon name="x" /></button>
        </div>
        <SiteNav
          :selected="selected"
          :collapsed="!isMobile && sidebarCollapsed"
          @select="selectSite"
          @add-site="openSite($event)"
          @edit-site="openSite('', $event)"
        />
      </aside>

      <main class="main ak-inset" :inert="isMobile && navOpen">
        <div class="toolbar">
          <h2>{{ heading.title }}</h2>
          <span class="sub">{{ heading.sub }}</span>
        </div>

        <SummaryBar @checkin-all="checkinAll" />

        <div class="toolbar-controls">
          <div class="segmented" role="group" aria-label="账号筛选">
            <button type="button" :class="{ active: filter === 'all' }" :aria-pressed="filter === 'all'" @click="filter = 'all'">全部</button>
            <button type="button" :class="{ active: filter === 'pending' }" :aria-pressed="filter === 'pending'" @click="filter = 'pending'">未签到</button>
            <button type="button" :class="{ active: filter === 'scheduled' }" :aria-pressed="filter === 'scheduled'" @click="filter = 'scheduled'">定时</button>
          </div>
          <div class="segmented view-toggle" role="group" aria-label="账号视图">
            <button type="button" :class="{ active: viewMode === 'card' }" :aria-pressed="viewMode === 'card'" @click="setViewMode('card')"><Icon name="grid" />卡片</button>
            <button type="button" :class="{ active: viewMode === 'list' }" :aria-pressed="viewMode === 'list'" @click="setViewMode('list')"><Icon name="list" />列表</button>
          </div>
          <div class="toolbar-add">
            <label class="search">
              <Icon name="search" />
              <input v-model="query" class="input" type="search" placeholder="搜索账号" aria-label="搜索账号" />
            </label>
            <button class="btn primary" type="button" :disabled="state.workspaceChanging" @click="openAccount()"><Icon name="plus" />添加账号</button>
          </div>
        </div>

        <div class="workspace-content ak-workspace">
          <div class="account-content">
            <div v-if="!state.ready" class="empty ak-empty"><Icon name="loader" /><p>加载中…</p></div>

            <div v-else-if="!state.sites.length" class="empty ak-empty">
              <div class="empty-illustration"><Icon name="sparkles" /></div>
              <h3>欢迎使用网关签到</h3>
              <p>先添加一个站点：Sub2API（例如 ChatflowsAI）或 New API。之后在站点下添加账号，保存账号密码就能全自动续期和每天定时签到。</p>
              <div class="row">
                <button class="btn primary lg" type="button" @click="openSite('sub2api')"><span class="gw-badge sub2api">S</span>添加 Sub2API 站点</button>
                <button class="btn lg" type="button" @click="openSite('newapi')"><span class="gw-badge newapi">N</span>添加 New API 站点</button>
              </div>
            </div>

            <div v-else-if="!visible.length" class="empty ak-empty">
              <div class="empty-illustration"><Icon name="users" /></div>
              <h3>{{ state.accounts.length ? "没有符合条件的账号" : "还没有账号" }}</h3>
              <p v-if="!state.accounts.length">添加账号后会立即登录验证，并按你设置的时间每天自动签到。</p>
              <div class="row">
                <button class="btn primary" type="button" @click="openAccount()"><Icon name="plus" />添加账号</button>
                <button v-if="query || filter !== 'all'" class="btn" type="button" @click="query = ''; filter = 'all'">清除筛选</button>
              </div>
            </div>

            <div v-else :class="viewMode === 'list' ? 'account-list' : 'grid'">
              <AccountCard
                v-for="account in visible"
                :key="account.id"
                :account="account"
                :view="viewMode"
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
          </div>

          <ActivityFeed />
        </div>

        <footer v-if="state.meta?.version" class="page-footer ak-page-footer">网关签到 v{{ state.meta.version }}</footer>
      </main>
    </div>

    <AccountDetail
      v-if="detailAccount"
      :account="detailAccount"
      @close="closeDetail"
      @edit="openAccount(detailAccount); detailAccountId = ''"
      @checkin="doCheckin(detailAccount)"
      @status="doStatus(detailAccount, $event)"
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
