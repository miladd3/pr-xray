import { ref } from 'vue'
import { getJson, postJson } from '@/lib/http'
import { useBusy } from './useBusy'
import type { ChatPrompt, Flow } from '@shared/types'

export function useFlows(key: () => string | undefined) {
  const flows = ref<Flow[]>([])
  const { busy: tracing, error, run } = useBusy()
  /** Chat mode: a question waiting for the steps the user's own AI chat gives. */
  const handoff = ref<{ question: string; prompt: string } | null>(null)

  async function load() {
    if (key()) flows.value = await getJson<Flow[]>(`/reviews/${key()}/flows`)
  }

  /** Trace with the AI CLI, or (chat mode, with `answer`) check the pasted steps against the code. */
  const trace = (question: string, answer?: string) => run(async () => {
    flows.value = [await postJson<Flow>(`/reviews/${key()}/flows`, { question, answer }), ...flows.value]
  })

  /** Chat mode: build the prompt for the user's own AI chat. */
  const prepare = (question: string) => run(async () => {
    const { prompt } = await postJson<ChatPrompt>(`/reviews/${key()}/flow-prompt`, { question })
    handoff.value = { question, prompt }
  })

  /** Chat mode: check the pasted steps against the code and keep the flow. */
  async function saveAnswer(answer: string) {
    if (handoff.value && (await trace(handoff.value.question, answer))) handoff.value = null
  }

  function cancelHandoff() {
    handoff.value = null
    error.value = null
  }

  return { flows, tracing, error, handoff, load, trace, prepare, saveAnswer, cancelHandoff }
}
