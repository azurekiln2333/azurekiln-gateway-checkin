<script setup>
import { onBeforeUnmount, onMounted } from "vue";
import Icon from "./Icon.vue";

const props = defineProps({
  title: { type: String, default: "" },
  subtitle: { type: String, default: "" },
  narrow: { type: Boolean, default: false },
  dismissible: { type: Boolean, default: true },
  closeOnBackdrop: { type: Boolean, default: true },
});
const emit = defineEmits(["close"]);

let pressedBackdrop = false;

function onDown(event) {
  pressedBackdrop = event.target === event.currentTarget;
}

function onBackdropClick(event) {
  if (pressedBackdrop && event.target === event.currentTarget && props.dismissible && props.closeOnBackdrop) emit("close");
  pressedBackdrop = false;
}

function onKey(event) {
  if (event.key === "Escape" && props.dismissible) emit("close");
}

onMounted(() => document.addEventListener("keydown", onKey));
onBeforeUnmount(() => document.removeEventListener("keydown", onKey));
</script>

<template>
  <Teleport to="body">
    <div class="modal-backdrop" @pointerdown="onDown" @click="onBackdropClick">
      <section class="modal" :class="{ narrow }" role="dialog" aria-modal="true" :aria-label="title">
        <header class="modal-head">
          <div class="grow">
            <h2>{{ title }}</h2>
            <p v-if="subtitle">{{ subtitle }}</p>
          </div>
          <button v-if="dismissible" class="icon-btn" type="button" aria-label="关闭" @click="emit('close')">
            <Icon name="x" />
          </button>
        </header>
        <div class="modal-body">
          <slot />
        </div>
        <footer v-if="$slots.footer" class="modal-foot">
          <slot name="footer" />
        </footer>
      </section>
    </div>
  </Teleport>
</template>
