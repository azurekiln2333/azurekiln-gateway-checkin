<script setup>
import { computed } from "vue";
import ActivityEntry from "./ActivityEntry.vue";
import { activityItems } from "../activity.js";
import { state } from "../state.js";

const items = computed(() => activityItems(state));
</script>

<template>
  <section class="panel aside ak-workspace-aside" aria-label="最新动态">
    <div class="panel-head">
      <h2>最新动态</h2>
    </div>
    <ul class="activity-list">
      <li v-for="item in items" :key="item.id" class="activity-item">
        <ActivityEntry :item="item" />
      </li>
    </ul>
    <div v-if="!items.length" class="activity-empty">还没有动态。添加账号后，登录、续期和签到记录会显示在这里。</div>
  </section>
</template>

<style scoped>
.activity-list {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  align-content: start;
  gap: 8px;
  min-width: 0;
  min-height: 0;
  margin: 0;
  padding: 12px;
  overflow-y: auto;
  list-style: none;
}

.activity-list:empty {
  padding: 0;
}

.activity-item {
  min-width: 0;
  margin: 0;
  padding: 0;
}

.activity-empty {
  padding: 24px 16px;
  color: var(--muted);
  font-size: 13px;
  line-height: 1.6;
  overflow-wrap: anywhere;
}
</style>
