<script setup>
import { computed } from "vue";
import Icon from "./Icon.vue";
import BatchResults from "./BatchResults.vue";
import { state } from "../state.js";
import { dayTime, fromNow } from "../format.js";

const KIND = {
  checkin: { icon: "checkCircle", label: "签到" },
  login: { icon: "login", label: "登录" },
  refresh: { icon: "refresh", label: "续期" },
  status: { icon: "search", label: "查询" },
};

const items = computed(() => state.activity.slice(0, 60).map((item) => {
  const account = state.accounts.find((entry) => entry.id === item.accountId);
  const site = state.sites.find((entry) => entry.id === item.siteId);
  const name = account
    ? account.label || account.identity?.email || account.identity?.username || account.username || "账号"
    : "已删除账号";
  return { ...item, name, siteName: site?.name || "", kindInfo: KIND[item.kind] || KIND.status };
}));
</script>

<template>
  <section class="panel aside" aria-label="最近动态">
    <div class="panel-head">
      <h2>最近动态</h2>
      <span class="muted small">自动续期 · 定时签到 · 手动操作</span>
    </div>
    <div class="activity-content">
      <BatchResults />
      <ul v-if="items.length" class="activity-list">
        <li v-for="item in items" :key="item.id" class="activity-item">
          <span class="activity-icon" :class="item.ok ? 'ok' : 'fail'"><Icon :name="item.kindInfo.icon" /></span>
          <div class="activity-body">
            <div class="line">{{ item.message }}</div>
            <div class="who">
              <span>{{ item.name }}</span>
              <span v-if="item.siteName">· {{ item.siteName }}</span>
              <span :title="dayTime(item.at, state.settings.timezone)">· {{ fromNow(item.at) }}</span>
            </div>
          </div>
        </li>
      </ul>
      <div v-else class="activity-empty">还没有动态。添加账号后，登录、续期和签到记录会显示在这里。</div>
    </div>
  </section>
</template>

<style scoped>
.activity-content { overflow-y: auto; min-height: 0; }
</style>
