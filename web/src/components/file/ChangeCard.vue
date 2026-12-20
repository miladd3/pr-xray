<script setup lang="ts">
// Why one change was made: the card over a hovered or tapped change block.
import NoteText from '@/components/file/NoteText.vue'
import { AGENT_NAMES, shortPrompt } from '@/lib/agents'
import type { AgentPrompt, Note } from '@shared/types'

defineProps<{
  /** The prompt that wrote this change; null: no agent session wrote it; undefined: no sessions found. */
  asked?: AgentPrompt | null
  /** Lines in this change that the agent didn't write. */
  extra?: string[]
  /** Missing: nobody explained this change (yet). */
  note?: Note
  /** The explanation is still being written. */
  pending: boolean
}>()
const emit = defineEmits<{ ask: []; reveal: [line: number] }>()
</script>

<template>
  <div class="change-card" role="dialog" aria-label="Why this changed">
    <p v-if="asked" class="change-card-asked" :title="asked.text">
      <span class="change-card-asked-id">{{ asked.id }}</span> You asked {{ AGENT_NAMES[asked.agent] }}: <q>{{ shortPrompt(asked, 70) }}</q>
    </p>
    <p v-else-if="asked === null" class="change-card-asked change-card-asked--manual">Not from an agent session: by hand, or by a shell command.</p>
    <div v-if="extra?.length" class="change-card-extra">
      <p class="change-card-extra-title">Not written by the agent:</p>
      <code v-for="(l, i) in extra" :key="i" class="change-card-extra-line">{{ l }}</code>
    </div>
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
.change-card-asked {
  flex: none;
  margin: 0;
  padding: var(--space-1) var(--space-4);
  border-bottom: 1px solid var(--color-border);
  background: var(--color-select-soft);
  font-size: var(--text-xs);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.change-card-asked q { font-weight: 600; }
.change-card-asked-id { font-family: var(--font-code); font-weight: 700; color: var(--color-select); }
.change-card-asked--manual { background: var(--color-warn-soft); color: var(--color-warn); font-weight: 600; }
.change-card-extra { flex: none; display: flex; flex-direction: column; gap: 2px; padding: var(--space-2) var(--space-4); background: var(--color-warn-soft); }
.change-card-extra-title { margin: 0; font-size: var(--text-xs); font-weight: 700; color: var(--color-warn); }
.change-card-extra-line { font-size: var(--text-xs); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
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
