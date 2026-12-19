<script setup lang="ts">
// Why one change was made: the card over a hovered or tapped change block.
import NoteText from './NoteText.vue'
import type { Note } from '@shared/types'

defineProps<{
  /** Missing: nobody explained this change (yet). */
  note?: Note
  /** The explanation is still being written. */
  pending: boolean
}>()
const emit = defineEmits<{ ask: []; reveal: [line: number] }>()
</script>

<template>
  <div class="change-card" role="dialog" aria-label="Why this changed">
    <div class="change-card-body">
      <NoteText v-if="note" :note="note" @reveal="emit('reveal', $event)" />
      <p v-else-if="pending" class="change-card-empty change-card-empty--pending">Writing the explanation…</p>
      <p v-else class="change-card-empty">This change isn't explained.</p>
    </div>
    <button class="change-card-ask" type="button" @click="emit('ask')">Ask about this change</button>
  </div>
</template>

<style scoped>
.change-card {
  display: flex;
  flex-direction: column;
  width: min(380px, calc(100vw - 16px));
  max-height: min(340px, 60vh);
  border: 2px solid var(--color-select);
  background: var(--color-surface);
  box-shadow: 0 6px 24px rgb(0 0 0 / 0.18);
}
.change-card-body { padding: var(--space-3) var(--space-4); overflow-y: auto; overscroll-behavior: contain; }
.change-card-empty { margin: 0; color: var(--color-text-muted); }
.change-card-empty--pending { animation: pulse 1.2s ease-in-out infinite; }
.change-card-ask {
  flex: none;
  min-height: 36px;
  padding: var(--space-2) var(--space-4);
  border: none;
  background: var(--color-select);
  color: var(--color-select-text);
  font-size: var(--text-sm);
  font-weight: 600;
  text-align: left;
  cursor: pointer;

  &:hover { text-decoration: underline; text-underline-offset: 3px; }
}
</style>
