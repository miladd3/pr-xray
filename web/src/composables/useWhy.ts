import { ref } from 'vue'
import { postJson } from '@/lib/http'
import type { ChangedFile, ChatPrompt } from '@shared/types'

/** "Why was this file changed?": the answer for one file, asked for when the review doesn't have it yet. */
export function useWhy(key: () => string | undefined, onLearned: (path: string, why: string) => void) {
  const file = ref<ChangedFile | null>(null)
  const loading = ref(false)
  const error = ref<string | null>(null)
  /** Chat mode: the prompt to paste, when the answer isn't known yet. */
  const prompt = ref<string | null>(null)

  async function show(f: ChangedFile, opts: { chat: boolean; canAsk: boolean }) {
    file.value = f
    error.value = null
    prompt.value = null
    if (f.why || !opts.canAsk) return
    loading.value = true
    try {
      if (opts.chat) prompt.value = (await postJson<ChatPrompt>(`/reviews/${key()}/why-prompt`, { path: f.path })).prompt
      else onLearned(f.path, (await postJson<{ why: string }>(`/reviews/${key()}/why`, { path: f.path })).why)
    } catch (e) {
      error.value = (e as Error).message
    } finally {
      loading.value = false
    }
  }

  /** Chat mode: keep the answer the user pasted from their chat. */
  async function saveAnswer(answer: string) {
    if (!file.value) return
    loading.value = true
    error.value = null
    try {
      const { why } = await postJson<{ why: string }>(`/reviews/${key()}/why`, { path: file.value.path, answer })
      prompt.value = null
      onLearned(file.value.path, why)
    } catch (e) {
      error.value = (e as Error).message
    } finally {
      loading.value = false
    }
  }

  function close() {
    file.value = null
  }

  return { file, loading, error, prompt, show, saveAnswer, close }
}
