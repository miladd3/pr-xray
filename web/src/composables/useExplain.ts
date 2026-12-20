import { reactive, ref } from 'vue'
import { postJson } from '@/lib/http'
import type { ChangedFile, ChatPrompt } from '@shared/types'

/** 'why': why the file is part of the change. 'notes': its edits, or a new file's key behaviors. */
export type ExplainKind = 'why' | 'notes'

/** Legacy handoff: the prompt to paste for one file, until its answer is saved. */
export interface ExplainHandoff { kind: ExplainKind; file: ChangedFile; prompt: string }

/** Explanations asked for by hand, when the review doesn't have them. */
export function useExplain(key: () => string | undefined, onLearned: (path: string, patch: Partial<ChangedFile>) => void) {
  /** What's running or failed, by `kind|path`, so switching files doesn't mix them up. */
  const busy = reactive(new Set<string>())
  const errors = reactive(new Map<string, string>())
  const handoff = ref<ExplainHandoff | null>(null)
  const id = (kind: ExplainKind, path: string) => `${kind}|${path}`

  async function run(kind: ExplainKind, path: string, action: () => Promise<void>) {
    const k = id(kind, path)
    if (busy.has(k)) return
    busy.add(k)
    errors.delete(k)
    try {
      await action()
    } catch (e) {
      errors.set(k, (e as Error).message)
    } finally {
      busy.delete(k)
    }
  }

  const learn = async (kind: ExplainKind, path: string, answer?: string) =>
    onLearned(path, await postJson<Partial<ChangedFile>>(`/reviews/${key()}/${kind}`, { path, answer }))

  function explain(kind: ExplainKind, file: ChangedFile, opts: { chat: boolean }) {
    return run(kind, file.path, async () => {
      if (opts.chat) handoff.value = { kind, file, prompt: (await postJson<ChatPrompt>(`/reviews/${key()}/${kind}-prompt`, { path: file.path })).prompt }
      else await learn(kind, file.path)
    })
  }

  /** Chat mode: keep the answer the user pasted from their chat. */
  async function saveAnswer(answer: string) {
    const h = handoff.value
    if (!h) return
    await run(h.kind, h.file.path, async () => {
      await learn(h.kind, h.file.path, answer)
      handoff.value = null
    })
  }

  function cancel() {
    if (handoff.value) errors.delete(id(handoff.value.kind, handoff.value.file.path))
    handoff.value = null
  }

  return {
    handoff, explain, saveAnswer, cancel,
    isBusy: (kind: ExplainKind, path: string) => busy.has(id(kind, path)),
    errorOf: (kind: ExplainKind, path: string) => errors.get(id(kind, path)) ?? null,
  }
}
