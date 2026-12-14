import { ref } from 'vue'
import { postJson } from '@/lib/http'
import { useBusy } from './useBusy'
import type { ChangedFile, ChatPrompt } from '@shared/types'

/** "Why was this file changed?": the answer for one file, asked for when the review doesn't have it yet. */
export function useWhy(key: () => string | undefined, onLearned: (path: string, why: string) => void) {
  const file = ref<ChangedFile | null>(null)
  const { busy: loading, error, run } = useBusy()
  /** Chat mode: the prompt to paste, when the answer isn't known yet. */
  const prompt = ref<string | null>(null)

  async function show(f: ChangedFile, opts: { chat: boolean; canAsk: boolean }) {
    file.value = f
    error.value = null
    prompt.value = null
    if (f.why || !opts.canAsk) return
    await run(async () => {
      if (opts.chat) prompt.value = (await postJson<ChatPrompt>(`/reviews/${key()}/why-prompt`, { path: f.path })).prompt
      else onLearned(f.path, (await postJson<{ why: string }>(`/reviews/${key()}/why`, { path: f.path })).why)
    })
  }

  /** Chat mode: keep the answer the user pasted from their chat. */
  async function saveAnswer(answer: string) {
    const f = file.value
    if (!f) return
    await run(async () => {
      const { why } = await postJson<{ why: string }>(`/reviews/${key()}/why`, { path: f.path, answer })
      prompt.value = null
      onLearned(f.path, why)
    })
  }

  function close() {
    file.value = null
  }

  return { file, loading, error, prompt, show, saveAnswer, close }
}
