import { computed, ref, watch } from 'vue'
import { getJson, postJson } from '@/lib/http'
import { useBusy } from './useBusy'
import type { AskThread, ChatPrompt } from '@shared/types'

/** Chat mode: a question waiting for the answer the user's own AI chat gives. */
interface Handoff { question: string; prompt: string; file: string; symbol: string }

export function useAsk(key: () => string | undefined) {
  const threads = ref<AskThread[]>([])
  const active = ref<{ file: string; symbol: string } | null>(null)
  /** `sending` covers asking and (chat mode) the prompt and answer steps; `handoffError` is only for chat mode. */
  const { busy: sending, error: handoffError, run } = useBusy()
  const pendingQuestion = ref<string | null>(null)
  /** Bumped on every "ask about X" click, so the panel focuses its input even if X is already open. */
  const focusRequest = ref(0)
  const handoff = ref<Handoff | null>(null)

  const thread = computed(() =>
    active.value ? threads.value.find((t) => t.file === active.value!.file && t.symbol === active.value!.symbol) : undefined)

  watch(active, () => cancelHandoff())

  async function load() {
    if (key()) threads.value = await getJson<AskThread[]>(`/reviews/${key()}/threads`)
  }

  function focus(file: string, symbol: string) {
    active.value = { file, symbol }
    focusRequest.value++
  }

  function keep(t: AskThread) {
    threads.value = [t, ...threads.value.filter((x) => x.id !== t.id)]
  }

  async function send(question: string) {
    if (!active.value || sending.value) return
    sending.value = true
    pendingQuestion.value = question
    try {
      keep(await postJson<AskThread>(`/reviews/${key()}/ask`, {
        threadId: thread.value?.id, file: active.value.file, symbol: active.value.symbol, question,
      }))
    } finally {
      sending.value = false
      pendingQuestion.value = null
    }
  }

  /** Chat mode: build the prompt for the user's own AI chat. */
  async function prepare(question: string) {
    if (!active.value || sending.value) return
    const { file, symbol } = active.value
    await run(async () => {
      const { prompt } = await postJson<ChatPrompt>(`/reviews/${key()}/ask-prompt`, { threadId: thread.value?.id, file, symbol, question })
      if (active.value?.file === file && active.value.symbol === symbol) handoff.value = { question, prompt, file, symbol }
    })
  }

  /** Chat mode: keep the question and the answer the chat gave as a note. */
  async function saveAnswer(answer: string) {
    const h = handoff.value
    if (!h || sending.value) return
    await run(async () => {
      keep(await postJson<AskThread>(`/reviews/${key()}/ask`, {
        threadId: thread.value?.id, file: h.file, symbol: h.symbol, question: h.question, answer,
      }))
      handoff.value = null
    })
  }

  function cancelHandoff() {
    handoff.value = null
    handoffError.value = null
  }

  return { threads, active, thread, sending, pendingQuestion, focusRequest, handoff, handoffError,
    load, focus, send, prepare, saveAnswer, cancelHandoff }
}
