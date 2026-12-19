import { computed, ref, watch } from 'vue'
import { getJson, postJson } from '@/lib/http'
import { useBusy } from './useBusy'
import type { AskTarget, AskThread, ChatPrompt } from '@shared/types'

/** Chat mode: a question waiting for the answer the user's own AI chat gives. */
interface Handoff { question: string; prompt: string; about: AskTarget }

/** A change is the same by its blocks, whatever its title says. */
const same = (a: AskTarget, b: AskTarget) =>
  a.file === b.file && (a.blocks || b.blocks ? a.blocks?.join() === b.blocks?.join() : a.symbol === b.symbol)

export function useAsk(key: () => string | undefined) {
  const threads = ref<AskThread[]>([])
  const active = ref<AskTarget | null>(null)
  /** `sending` covers asking and (chat mode) the prompt and answer steps; `handoffError` is only for chat mode. */
  const { busy: sending, error: handoffError, run } = useBusy()
  const pendingQuestion = ref<string | null>(null)
  /** Bumped on every "ask about X" click, so the panel focuses its input even if X is already open. */
  const focusRequest = ref(0)
  const handoff = ref<Handoff | null>(null)

  const thread = computed(() =>
    active.value ? threads.value.find((t) => same(t, active.value!)) : undefined)

  watch(active, () => cancelHandoff())

  async function load() {
    if (key()) threads.value = await getJson<AskThread[]>(`/reviews/${key()}/threads`)
  }

  function focus({ file, symbol, blocks }: AskTarget) {
    active.value = { file, symbol, blocks }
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
        threadId: thread.value?.id, ...active.value, question,
      }))
    } finally {
      sending.value = false
      pendingQuestion.value = null
    }
  }

  /** Chat mode: build the prompt for the user's own AI chat. */
  async function prepare(question: string) {
    if (!active.value || sending.value) return
    const about = active.value
    await run(async () => {
      const { prompt } = await postJson<ChatPrompt>(`/reviews/${key()}/ask-prompt`, { threadId: thread.value?.id, ...about, question })
      if (active.value && same(active.value, about)) handoff.value = { question, prompt, about }
    })
  }

  /** Chat mode: keep the question and the answer the chat gave as a note. */
  async function saveAnswer(answer: string) {
    const h = handoff.value
    if (!h || sending.value) return
    await run(async () => {
      keep(await postJson<AskThread>(`/reviews/${key()}/ask`, {
        threadId: thread.value?.id, ...h.about, question: h.question, answer,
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
