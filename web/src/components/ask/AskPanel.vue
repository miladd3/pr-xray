<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import BaseButton from '@/components/base/BaseButton.vue'
import BaseNotice from '@/components/base/BaseNotice.vue'
import LegacyHandoff from '@/components/legacy-handoff/LegacyHandoff.vue'
import { renderMarkdown } from '@/lib/markdown'
import type { AskTarget, AskThread } from '@shared/types'

const props = defineProps<{
  active: AskTarget | null
  /** The file being read, to offer asking about it. */
  openFile?: string | null
  thread?: AskThread
  threads: AskThread[]
  sending: boolean
  pendingQuestion: string | null
  /** Increments each time the user asks to focus the input. */
  focusRequest: number
  /** Shown instead of the question form when Ask can't run (AI off, or a saved copy). */
  disabledReason?: string | null
  /** Chat mode: questions become prompts for the user's own AI chat. */
  chatMode?: boolean
  /** Chat mode: the prompt for the question being asked, until its answer is pasted. */
  handoff?: { question: string; prompt: string } | null
  handoffError?: string | null
}>()
const emit = defineEmits<{
  send: [question: string]; focus: [about: AskTarget]; close: []; dismiss: []
  saveAnswer: [answer: string]; cancelHandoff: []
}>()

const baseName = (path: string) => path.split('/').pop()!
const isFile = computed(() => !!props.active && !props.active.symbol)
const kicker = computed(() => (props.active?.blocks ? 'Ask about this change' : isFile.value ? 'Ask about this file' : 'Ask about'))
const suggestions = computed(() => isFile.value
  ? ['What should I check first?', 'How does it work, step by step?', 'What could break?']
  : ['What could break?', 'Give me an example', 'Is there a simpler way?'])
const draft = ref('')
const input = ref<HTMLTextAreaElement>()
const scroller = ref<HTMLElement>()
/** Changes whenever something else is opened, so the panel replays its entrance. */
const activeKey = computed(() => (props.active ? `${props.active.file}|${props.active.blocks ?? props.active.symbol}` : 'notes'))

function submit(q = draft.value) {
  const text = q.trim()
  if (!text || props.sending) return
  emit('send', text)
  draft.value = ''
}

watch(activeKey, () => (draft.value = ''))

const flash = ref(false)

/** Focus the input and flash it, so it's obvious where to type. */
function focusInput() {
  if (!input.value) return
  input.value.focus({ preventScroll: true })
  flash.value = false
  requestAnimationFrame(() => (flash.value = true))
}

// Same subject again: no slide-in runs, so focus now. A new one focuses after its slide-in (@after-enter).
watch(() => props.focusRequest, async () => {
  await nextTick()
  if (input.value?.isConnected) focusInput()
})

watch(() => [props.thread?.messages.length, props.pendingQuestion], async () => {
  await nextTick()
  scroller.value?.scrollTo({ top: scroller.value.scrollHeight, behavior: 'smooth' })
})
</script>

<template>
  <aside class="ask-panel">
    <Transition name="ask-panel-swap" mode="out-in" @after-enter="focusInput">
      <div v-if="active" :key="activeKey" class="ask-panel-view">
        <header class="ask-panel-header">
          <div class="ask-panel-title">
            <span class="ask-panel-kicker">{{ kicker }}</span>
            <span class="ask-panel-symbol">{{ active.symbol || baseName(active.file) }}</span>
            <span class="ask-panel-file">{{ active.file }}</span>
          </div>
          <button class="ask-panel-close" type="button" aria-label="Back to notes" @click="emit('close')">✕</button>
        </header>

        <div ref="scroller" class="ask-panel-messages">
          <div
            v-for="(m, i) in thread?.messages ?? []"
            :key="i"
            class="ask-panel-message"
            :class="`ask-panel-message--${m.role}`"
          >
            <p v-if="m.role === 'user'" class="ask-panel-question">{{ m.text }}</p>
            <div v-else class="ask-panel-answer" v-html="renderMarkdown(m.text)" />
          </div>
          <p
            v-if="pendingQuestion && !thread?.messages.some((m) => m.text === pendingQuestion)"
            class="ask-panel-question"
          >{{ pendingQuestion }}</p>
          <template v-if="handoff">
            <p class="ask-panel-question">{{ handoff.question }}</p>
            <LegacyHandoff
              :key="handoff.prompt"
              :prompt="handoff.prompt"
              answer-hint="answer"
              :saving="sending"
              :error="handoffError ?? null"
              @save="emit('saveAnswer', $event)"
              @cancel="emit('cancelHandoff')"
            />
          </template>
          <p v-else-if="sending" class="ask-panel-thinking">{{ chatMode ? 'Writing the prompt…' : 'Reading the code…' }}</p>
          <BaseNotice v-if="handoffError && !handoff">{{ handoffError }}</BaseNotice>
          <BaseNotice v-if="disabledReason">{{ disabledReason }}</BaseNotice>
          <p v-else-if="chatMode && !thread && !handoff && !sending" class="ask-panel-chat-hint">
            Your question becomes a prompt with the code and diff it's about. Paste it into your AI chat, then paste the answer back here.
          </p>
          <div v-if="!disabledReason && !thread && !sending && !handoff" class="ask-panel-suggestions">
            <button v-for="s in suggestions" :key="s" class="ask-panel-suggestion" type="button" @click="submit(s)">{{ s }}</button>
          </div>
        </div>

        <form v-if="!disabledReason && !handoff" class="ask-panel-form" @submit.prevent="submit()">
          <textarea
            ref="input"
            v-model="draft"
            class="ask-panel-input"
            :class="{ 'ask-panel-input--flash': flash }"
            @animationend="flash = false"
            rows="2"
            :placeholder="thread ? 'Ask a follow-up' : `Ask anything about this ${active.blocks ? 'change' : isFile ? 'file' : 'name'}`"
            @keydown.enter.exact.prevent="submit()"
            @keydown.esc="emit('close')"
          />
          <BaseButton type="submit" variant="primary" :disabled="sending || !draft.trim()">{{ chatMode ? 'Get prompt' : 'Ask' }}</BaseButton>
        </form>
      </div>

      <div v-else key="notes" class="ask-panel-view">
        <header class="ask-panel-header ask-panel-header--plain">
          <h2 class="ask-panel-heading">Review notes <span>{{ threads.length }}</span></h2>
          <button class="ask-panel-dismiss" type="button" aria-label="Close notes" @click="emit('dismiss')">✕</button>
        </header>
        <div class="ask-panel-messages ask-panel-messages--notes">
          <button v-if="openFile" class="ask-panel-suggestion" type="button" @click="emit('focus', { file: openFile, symbol: '' })">
            Ask about <strong>{{ baseName(openFile) }}</strong>
          </button>
          <p v-if="threads.length === 0" class="ask-panel-hint">
            Ask about a change from its card, or about the whole file here. Answers are saved as notes.
          </p>
          <button
            v-for="t in threads"
            :key="t.id"
            class="ask-panel-note"
            type="button"
            @click="emit('focus', t)"
          >
            <span class="ask-panel-note-symbol">{{ t.symbol || baseName(t.file) }}</span>
            <span class="ask-panel-note-q">{{ t.messages[0]?.text }}</span>
            <span class="ask-panel-note-meta">{{ t.file }}, {{ Math.ceil(t.messages.length / 2) }} {{ t.messages.length > 2 ? 'answers' : 'answer' }}</span>
          </button>
        </div>
      </div>
    </Transition>
  </aside>
</template>

<style scoped>
.ask-panel {
  min-height: 0;
  height: 100%;
  overflow: hidden;
  background: var(--color-surface);
}
.ask-panel-view { display: flex; flex-direction: column; height: 100%; min-height: 0; }

/* Entrance: slides in from the code side so the eye follows the click. */
.ask-panel-swap-enter-active { transition: transform 0.22s cubic-bezier(0.2, 0.8, 0.2, 1), opacity 0.22s ease-out; }
.ask-panel-swap-leave-active { transition: opacity 0.08s linear; }
.ask-panel-swap-enter-from { transform: translateX(-28px); opacity: 0; }
.ask-panel-swap-leave-to { opacity: 0; }
.ask-panel-swap-enter-active .ask-panel-header:not(.ask-panel-header--plain) { animation: ask-panel-arrive 0.9s ease-out; }
@keyframes ask-panel-arrive {
  0% { box-shadow: inset 0 -3px 0 var(--color-select-text); }
  100% { box-shadow: inset 0 0 0 transparent; }
}

.ask-panel-header {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  padding: var(--space-3) var(--space-4);
  background: var(--color-select);
  color: var(--color-select-text);
}
.ask-panel-header--plain {
  background: none;
  color: var(--color-text);
  border-bottom: 1px solid var(--color-border);
}
.ask-panel-title { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.ask-panel-kicker { font-size: var(--text-sm); opacity: 0.8; }
.ask-panel-symbol { font-size: var(--text-lg); font-weight: 700; line-height: 1.3; overflow-wrap: anywhere; }
.ask-panel-file { font-family: var(--font-name); font-size: var(--text-xs); opacity: 0.75; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ask-panel-dismiss,
.ask-panel-close {
  padding: 2px 4px;
  border: none;
  background: none;
  color: inherit;
  cursor: pointer;
}
.ask-panel-heading {
  margin: 0;
  font-family: var(--font-name);
  font-size: var(--text-sm);
  font-weight: 700;

  & span { font-weight: 400; color: var(--color-text-muted); margin-left: 4px; }
}
.ask-panel-messages {
  flex: 1;
  overflow-y: auto;
  padding: var(--space-4);
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}
.ask-panel-messages--notes { gap: 2px; padding: var(--space-2); }
.ask-panel-question {
  margin: 0;
  padding-left: var(--space-2);
  border-left: 2px solid var(--color-text);
  font-weight: 600;
}
.ask-panel-answer {
  font-size: var(--text-sm);
  line-height: 1.55;

  & :deep(p) { margin: 0 0 var(--space-2); }
  & :deep(ul) { margin: 0 0 var(--space-2); padding-left: 18px; }
  & :deep(code) { font-family: var(--font-code); font-size: 0.92em; padding: 0 3px; background: var(--color-surface-2); }
  & :deep(pre) { margin: 0 0 var(--space-2); padding: var(--space-2); background: var(--color-surface-2); overflow-x: auto; }
  & :deep(pre code) { padding: 0; background: none; }
}
.ask-panel-thinking { margin: 0; color: var(--color-text-muted); font-size: var(--text-sm); animation: pulse 1.2s ease-in-out infinite; }
.ask-panel-chat-hint { margin: 0; font-size: var(--text-sm); color: var(--color-text-muted); }
.ask-panel-suggestions { display: flex; flex-direction: column; gap: var(--space-2); }
.ask-panel-suggestion {
  padding: var(--space-2) var(--space-3);
  border: 1px solid var(--color-border);
  background: none;
  text-align: left;
  font-size: var(--text-sm);
  cursor: pointer;
  &:hover { border-color: var(--color-select); background: var(--color-select-soft); }
}
.ask-panel-form {
  display: flex;
  gap: var(--space-2);
  align-items: flex-end;
  padding: var(--space-3) var(--space-4);
  border-top: 1px solid var(--color-border);
}
.ask-panel-input {
  flex: 1;
  padding: var(--space-2);
  border: 1px solid var(--color-border);
  background: var(--color-bg);
  font-size: var(--text-sm);
  resize: none;

  &:focus { outline: none; border-color: var(--color-select); box-shadow: inset 0 0 0 1px var(--color-select); background: var(--color-surface); }
}
.ask-panel-input--flash { animation: ask-panel-input-flash 0.7s ease-out; }
@keyframes ask-panel-input-flash {
  0% { background: var(--color-select); }
  100% { background: var(--color-surface); }
}
.ask-panel-hint { margin: 0; padding: var(--space-2); color: var(--color-text-muted); font-size: var(--text-sm); }
.ask-panel-note {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: var(--space-2);
  border: none;
  background: none;
  text-align: left;
  cursor: pointer;
  &:hover { background: var(--color-select-soft); }
}
.ask-panel-note-symbol { font-weight: 700; }
.ask-panel-note-q { font-size: var(--text-sm); }
.ask-panel-note-meta { font-size: var(--text-xs); color: var(--color-text-muted); }
</style>
