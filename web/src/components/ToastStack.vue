<script setup>
import Icon from "./Icon.vue";
import { state, dismissToast } from "../state.js";

const ICONS = { success: "checkCircle", warning: "alert", error: "alert", info: "info" };
</script>

<template>
  <div class="toasts" aria-live="polite">
    <div v-for="item in state.toasts" :key="item.id" class="toast" :class="item.kind">
      <Icon :name="ICONS[item.kind] || 'info'" />
      <div class="grow">{{ item.message }}</div>
      <button class="icon-btn" type="button" aria-label="关闭提示" @click="dismissToast(item.id)">
        <Icon name="x" />
      </button>
    </div>
  </div>
</template>
