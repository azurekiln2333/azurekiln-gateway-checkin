<script setup>
import { nextTick, onBeforeMount, onBeforeUnmount, onMounted, ref } from "vue";
import Icon from "./Icon.vue";

const props = defineProps({
  title: { type: String, default: "" },
  subtitle: { type: String, default: "" },
  narrow: { type: Boolean, default: false },
  dismissible: { type: Boolean, default: true },
  closeOnBackdrop: { type: Boolean, default: true },
});
const emit = defineEmits(["close"]);

const backdrop = ref(null);
const dialog = ref(null);
let pressedBackdrop = false;
let opener = null;

function isTopmost() {
  // Teleports share the same stacking level; the last backdrop is on top.
  const backdrops = document.querySelectorAll(".modal-backdrop");
  return backdrops[backdrops.length - 1] === backdrop.value;
}

function focusableControls() {
  return [...dialog.value.querySelectorAll("button, a[href], input, select, textarea, summary, [tabindex], [contenteditable='true']")]
    .filter((element) => element instanceof HTMLElement && element.tabIndex >= 0
      && !element.matches(":disabled") && !element.closest("[inert]") && element.getClientRects().length > 0);
}

function onDown(event) {
  pressedBackdrop = isTopmost() && event.target === event.currentTarget;
}

function onBackdropClick(event) {
  if (pressedBackdrop && isTopmost() && event.target === event.currentTarget && props.dismissible && props.closeOnBackdrop) emit("close");
  pressedBackdrop = false;
}

function onKey(event) {
  if (event.defaultPrevented || !isTopmost()) return;
  if (event.key === "Escape") {
    event.preventDefault();
    event.stopImmediatePropagation();
    if (props.dismissible) emit("close");
    return;
  }
  if (event.key !== "Tab") return;
  const controls = focusableControls();
  const first = controls[0];
  const last = controls[controls.length - 1];
  const active = document.activeElement;
  if (!first) {
    event.preventDefault();
    dialog.value.focus({ preventScroll: true });
  } else if (!controls.includes(active) || (event.shiftKey ? active === first : active === last)) {
    event.preventDefault();
    (event.shiftKey ? last : first).focus({ preventScroll: true });
  }
}

onBeforeMount(() => { opener = document.activeElement; });
onMounted(() => {
  document.addEventListener("keydown", onKey);
  nextTick(() => {
    if (!isTopmost()) return;
    const controls = focusableControls();
    const autofocus = controls.find((element) => element.hasAttribute("autofocus"));
    const target = autofocus || (dialog.value.contains(document.activeElement) ? null : controls[0] || dialog.value);
    target?.focus({ preventScroll: true });
  });
});
onBeforeUnmount(() => {
  const wasTopmost = isTopmost();
  document.removeEventListener("keydown", onKey);
  nextTick(() => {
    if (!wasTopmost || !(opener instanceof HTMLElement) || !opener.isConnected
      || opener.matches(":disabled") || opener.closest("[inert]")) return;
    const backdrops = document.querySelectorAll(".modal-backdrop");
    const top = backdrops[backdrops.length - 1];
    // Do not move focus behind a replacement dialog or into a cleared workspace.
    if (!top || top.contains(opener)) opener.focus({ preventScroll: true });
  });
});
</script>

<template>
  <Teleport to="body">
    <div ref="backdrop" class="modal-backdrop ak-modal-backdrop" @pointerdown="onDown" @click="onBackdropClick">
      <section ref="dialog" class="modal ak-modal" :class="{ narrow, 'is-sm': narrow }" role="dialog" aria-modal="true" :aria-label="title" tabindex="-1">
        <header class="modal-head ak-modal-head">
          <div class="grow">
            <h2>{{ title }}</h2>
            <p v-if="subtitle">{{ subtitle }}</p>
          </div>
          <button v-if="dismissible" class="icon-btn" type="button" aria-label="关闭" @click="emit('close')">
            <Icon name="x" />
          </button>
        </header>
        <div class="modal-body ak-modal-body">
          <slot />
        </div>
        <footer v-if="$slots.footer" class="modal-foot ak-modal-foot">
          <slot name="footer" />
        </footer>
      </section>
    </div>
  </Teleport>
</template>
