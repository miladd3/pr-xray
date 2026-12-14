<script setup lang="ts">
// Chat mode: a prompt for the user's own AI chat, and a box to paste its answer back.
import { onMounted, ref } from 'vue'
import BaseButton from './BaseButton.vue'
import { copyText } from '@/lib/clipboard'

const props = defineProps<{
  prompt: string
  /** What to call the pasted answer, e.g. "answer" or "steps". */
  answerHint: string
  saving: boolean
  error: string | null
}>()
const emit = defineEmits<{ save: [answer: string]; cancel: [] }>()

const answer = ref('')
/** null until the first copy attempt; false when the browser blocked it. */
const copied = ref<boolean | null>(null)
const promptBox = ref<HTMLTextAreaElement>()

async function copy() {
  copied.value = await copyText(props.prompt)
  if (!copied.value) promptBox.value?.select()
}

// The prompt was made on a click, so copying right away still counts as that click in most browsers.
onMounted(copy)
</script>

<template>
  <div class="chat-handoff">
    <p class="chat-handoff-step">
      <strong>1.</strong>{{ ' ' }}<template v-if="copied">Prompt copied. Paste it into your AI chat (e.g. Copilot in VS Code).</template>
      <template v-else-if="copied === false">Your browser blocked copying. Select the prompt below, copy it, and paste it into your AI chat.</template>
      <template v-else>Copy this prompt and paste it into your AI chat (e.g. Copilot in VS Code).</template>
    </p>
    <div class="chat-handoff-actions">
      <BaseButton variant="primary" @click="copy">{{ copied ? 'Copy again' : 'Copy prompt' }}</BaseButton>
    </div>
    <details class="chat-handoff-prompt" :open="copied === false">
      <summary>Show prompt</summary>
      <textarea ref="promptBox" class="chat-handoff-prompt-text" readonly :value="prompt" rows="8" @focus="promptBox?.select()" />
    </details>

    <p class="chat-handoff-step"><strong>2.</strong> Paste the chat's {{ answerHint }} here to keep it with the review.</p>
    <textarea
      v-model="answer"
      class="chat-handoff-answer"
      rows="5"
      :placeholder="`Paste the ${answerHint}`"
      aria-label="Answer from your AI chat"
    />
    <p v-if="error" class="chat-handoff-error">{{ error }}</p>
    <div class="chat-handoff-actions">
      <BaseButton variant="primary" :disabled="saving || !answer.trim()" @click="emit('save', answer)">
        {{ saving ? 'Saving…' : 'Save' }}
      </BaseButton>
      <BaseButton variant="ghost" @click="emit('cancel')">Cancel</BaseButton>
    </div>
  </div>
</template>

<style scoped>
.chat-handoff { display: flex; flex-direction: column; gap: var(--space-2); font-size: var(--text-sm); }
.chat-handoff-step { margin: 0; line-height: 1.45; }
.chat-handoff-actions { display: flex; gap: var(--space-2); flex-wrap: wrap; }
.chat-handoff-actions :deep(.base-button) { min-height: 36px; }
.chat-handoff-prompt { color: var(--color-text-muted); }
.chat-handoff-prompt summary { cursor: pointer; padding: var(--space-1) 0; }
.chat-handoff-prompt-text,
.chat-handoff-answer {
  width: 100%;
  padding: var(--space-2);
  border: 1px solid var(--color-border);
  background: var(--color-bg);
  font-size: var(--text-xs);
  resize: vertical;

  &:focus { outline: none; border-color: var(--color-select); box-shadow: inset 0 0 0 1px var(--color-select); }
}
.chat-handoff-prompt-text { font-family: var(--font-code); color: var(--color-text); }
.chat-handoff-answer { font-size: var(--text-sm); background: var(--color-surface); }
.chat-handoff-error { margin: 0; color: var(--color-important); }
</style>
