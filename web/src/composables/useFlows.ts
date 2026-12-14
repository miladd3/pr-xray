import { ref } from 'vue'
import { getJson, postJson } from '@/lib/http'
import type { ChatPrompt, Flow } from '@shared/types'

export function useFlows(key: () => string | undefined) {
  const flows = ref<Flow[]>([])
  const tracing = ref(false)
  const error = ref<string | null>(null)
  /** Chat mode: a question waiting for the steps the user's own AI chat gives. */
  const handoff = ref<{ question: string; prompt: string } | null>(null)

  async function load() {
    if (key()) flows.value = await getJson<Flow[]>(`/reviews/${key()}/flows`)
  }

  async function run(question: string, answer?: string) {
    tracing.value = true
    error.value = null
    try {
      const f = await postJson<Flow>(`/reviews/${key()}/flows`, { question, answer })
      flows.value = [f, ...flows.value]
      return true
    } catch (e) {
      error.value = (e as Error).message
      return false
    } finally {
      tracing.value = false
    }
  }

  const trace = (question: string) => run(question)

  /** Chat mode: build the prompt for the user's own AI chat. */
  async function prepare(question: string) {
    tracing.value = true
    error.value = null
    try {
      const { prompt } = await postJson<ChatPrompt>(`/reviews/${key()}/flow-prompt`, { question })
      handoff.value = { question, prompt }
    } catch (e) {
      error.value = (e as Error).message
    } finally {
      tracing.value = false
    }
  }

  /** Chat mode: check the pasted steps against the code and keep the flow. */
  async function saveAnswer(answer: string) {
    if (handoff.value && (await run(handoff.value.question, answer))) handoff.value = null
  }

  function cancelHandoff() {
    handoff.value = null
    error.value = null
  }

  return { flows, tracing, error, handoff, load, trace, prepare, saveAnswer, cancelHandoff }
}
