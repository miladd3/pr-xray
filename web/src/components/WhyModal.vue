<script setup lang="ts">
import { computed } from 'vue'
import BaseModal from './BaseModal.vue'
import ChatHandoff from './ChatHandoff.vue'
import { whyQuestion } from '@/lib/why'
import type { ChangedFile } from '@shared/types'

const props = defineProps<{
  file: ChangedFile | null
  loading: boolean
  error: string | null
  /** Chat mode: the prompt to paste into the user's AI chat. */
  prompt: string | null
  /** Why no answer can be made here (AI off, or a saved copy). */
  unavailable?: string | null
}>()
const emit = defineEmits<{ close: []; saveAnswer: [answer: string] }>()

const title = computed(() => (props.file ? whyQuestion(props.file) : ''))
</script>

<template>
  <BaseModal :open="!!file" :title="title" @close="emit('close')">
    <div v-if="file" class="why-modal">
      <code class="why-modal-path">{{ file.path }}</code>
      <p v-if="file.why" class="why-modal-text">{{ file.why }}</p>
      <ChatHandoff
        v-else-if="prompt"
        :key="prompt"
        :prompt="prompt"
        answer-hint="answer"
        :saving="loading"
        :error="error"
        @save="emit('saveAnswer', $event)"
        @cancel="emit('close')"
      />
      <p v-else-if="loading" class="why-modal-loading">Reading the change…</p>
      <p v-else-if="error" class="why-modal-error">{{ error }}</p>
      <p v-else-if="unavailable" class="why-modal-off">{{ unavailable }}</p>
      <p v-if="file.why && file.summary" class="why-modal-summary">In short: {{ file.summary }}</p>
    </div>
  </BaseModal>
</template>

<style scoped>
.why-modal { display: flex; flex-direction: column; gap: var(--space-3); }
.why-modal-path { font-family: var(--font-name); font-size: var(--text-xs); color: var(--color-text-muted); overflow-wrap: anywhere; }
.why-modal-text { margin: 0; font-size: var(--text-md); line-height: 1.6; white-space: pre-line; }
.why-modal-summary { margin: 0; font-size: var(--text-sm); color: var(--color-text-muted); }
.why-modal-loading { margin: 0; color: var(--color-text-muted); animation: pulse 1.2s ease-in-out infinite; }
@keyframes pulse { 50% { opacity: 0.4; } }
.why-modal-error { margin: 0; color: var(--color-important); }
.why-modal-off {
  margin: 0;
  padding: var(--space-2) var(--space-3);
  border-left: 2px solid var(--color-warn);
  background: var(--color-warn-soft);
  font-size: var(--text-sm);
}
</style>
