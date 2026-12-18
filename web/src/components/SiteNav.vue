<script setup>
import { computed } from "vue";
import Icon from "./Icon.vue";
import { state, checkedToday } from "../state.js";
import { GATEWAY_LABEL } from "../format.js";

const props = defineProps({
  selected: { type: String, default: "all" },
  collapsed: { type: Boolean, default: false },
});
const emit = defineEmits(["select", "add-site", "edit-site"]);

const groups = computed(() => ["sub2api", "newapi"].map((gateway) => ({
  gateway,
  label: GATEWAY_LABEL[gateway],
  sites: state.sites.filter((site) => site.gateway === gateway),
})));

function accountsOf(siteId) {
  return state.accounts.filter((account) => account.siteId === siteId);
}

function health(siteId) {
  const accounts = accountsOf(siteId).filter((account) => account.enabled);
  if (!accounts.length) return "";
  if (accounts.some((account) => account.attention)) return "warn";
  if (accounts.every((account) => checkedToday(account))) return "ok";
  return "accent";
}
</script>

<template>
  <nav class="nav" :class="{ 'is-collapsed': props.collapsed }" aria-label="站点">
    <button
      class="nav-item"
      :class="{ active: props.selected === 'all' }"
      type="button"
      aria-label="全部账号"
      :title="props.collapsed ? '全部账号' : undefined"
      :aria-current="props.selected === 'all' ? 'page' : undefined"
      @click="emit('select', 'all')"
    >
      <Icon name="users" />
      <span class="name">全部账号</span>
      <span class="count">{{ state.accounts.length }}</span>
    </button>
    <button
      class="nav-item"
      :class="{ active: props.selected === 'attention' }"
      type="button"
      aria-label="需要处理"
      :title="props.collapsed ? '需要处理' : undefined"
      :aria-current="props.selected === 'attention' ? 'page' : undefined"
      @click="emit('select', 'attention')"
    >
      <Icon name="alert" />
      <span class="name">需要处理</span>
      <span class="count">{{ state.accounts.filter((a) => a.attention).length }}</span>
    </button>

    <button
      class="nav-item nav-add"
      type="button"
      aria-label="添加站点"
      :disabled="state.workspaceChanging"
      :title="props.collapsed ? '添加站点' : undefined"
      @click="emit('add-site', '')"
    >
      <Icon name="plus" />
      <span class="name">添加站点</span>
    </button>

    <div v-for="group in groups" :key="group.gateway" class="nav-group">
      <div class="nav-group-head">
        <span class="nav-group-label">{{ group.label }}</span>
        <button class="icon-btn" type="button" :aria-label="`添加 ${group.label} 站点`" :title="`添加 ${group.label} 站点`" @click="emit('add-site', group.gateway)">
          <Icon name="plus" />
        </button>
      </div>
      <button
        v-for="site in group.sites"
        :key="site.id"
        class="nav-item"
        :class="{ active: props.selected === site.id }"
        type="button"
        :aria-label="site.name"
        :title="props.collapsed ? `${site.name} · ${site.baseUrl}` : undefined"
        :aria-current="props.selected === site.id ? 'page' : undefined"
        @click="emit('select', site.id)"
      >
        <span class="gw-badge" :class="site.gateway">{{ site.gateway === "sub2api" ? "S" : "N" }}</span>
        <span class="name" :title="props.collapsed ? `${site.name} · ${site.baseUrl}` : site.baseUrl">{{ site.name }}</span>
        <span v-if="health(site.id)" class="dot" :class="health(site.id)" aria-hidden="true"></span>
        <span class="count">{{ accountsOf(site.id).length }}</span>
        <span
          class="icon-btn edit"
          role="button"
          tabindex="0"
          aria-label="编辑站点"
          title="编辑站点"
          @click.stop="emit('edit-site', site)"
          @keydown.enter.stop.prevent="emit('edit-site', site)"
          @keydown.space.stop.prevent="emit('edit-site', site)"
        >
          <Icon name="edit" />
        </span>
      </button>
      <p v-if="!group.sites.length" class="nav-empty">还没有 {{ group.label }} 站点</p>
    </div>
  </nav>
</template>
