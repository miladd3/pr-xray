<script setup lang="ts">
// A modal on the native <dialog>: focus trap, Esc and the top layer come from the browser.
import { onMounted, ref, watch } from 'vue'

const props = defineProps<{ open: boolean; title: string }>()
const emit = defineEmits<{ close: [] }>()
const dialog = ref<HTMLDialogElement>()

function sync() {
  const d = dialog.value
  if (!d) return
  if (props.open && !d.open) d.showModal()
  if (!props.open && d.open) d.close()
}
watch(() => props.open, sync)
onMounted(sync)

/** A click on the backdrop lands on the dialog itself, outside its box. */
function onClick(e: MouseEvent) {
  if (e.target === dialog.value) emit('close')
}
</script>

<template>
  <dialog ref="dialog" class="base-modal" aria-labelledby="base-modal-title" @close="emit('close')" @click="onClick">
    <div class="base-modal-box">
      <header class="base-modal-header">
        <h2 id="base-modal-title" class="base-modal-title">{{ title }}</h2>
        <button class="base-modal-close" type="button" aria-label="Close" @click="emit('close')">✕</button>
      </header>
      <div class="base-modal-body">
        <slot />
      </div>
    </div>
  </dialog>
</template>

<style scoped>
.base-modal {
  width: min(560px, calc(100vw - 2 * var(--space-4)));
  max-height: calc(100dvh - 2 * var(--space-6));
  padding: 0;
  border: 1px solid var(--color-border);
  background: var(--color-surface);
  color: var(--color-text);

  &::backdrop { background: rgb(0 0 0 / 0.4); }
}
.base-modal-box { display: flex; flex-direction: column; max-height: inherit; }
.base-modal-header {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: var(--space-3);
  padding: var(--space-3) var(--space-4);
  border-bottom: 1px solid var(--color-border);
}
.base-modal-title { margin: 0; font-family: var(--font-name); font-size: var(--text-md); font-weight: 700; overflow-wrap: anywhere; }
.base-modal-close { min-width: 36px; min-height: 36px; border: none; background: none; cursor: pointer; }
.base-modal-body { padding: var(--space-4); overflow-y: auto; }

@media (max-width: 760px) {
  /* Phones: a bottom sheet, like the Ask panel. */
  .base-modal {
    width: 100vw;
    max-width: 100vw;
    margin: auto 0 0;
    max-height: 85dvh;
    border: none;
    border-top: 2px solid var(--color-select);
  }
}
</style>
