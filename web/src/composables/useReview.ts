import { computed, onUnmounted, ref, shallowRef } from 'vue'
import { getJson, patchJson, postJson, query } from '@/lib/http'
import { useBusy } from './useBusy'
import type { ChangedFile, FileClass, FileView, Review } from '@shared/types'

export function useReview() {
  const review = ref<Review | null>(null)
  const { busy: loading, error, run } = useBusy()
  let timer: ReturnType<typeof setTimeout> | undefined

  const important = computed(() => review.value?.files.filter((f) => f.class === 'important') ?? [])
  const boring = computed(() => review.value?.files.filter((f) => f.class === 'boring') ?? [])
  const reviewedCount = computed(() => important.value.filter((f) => f.reviewed).length)
  /** The AI hasn't finished deciding which boring files are really important yet. */
  const checking = computed(() => review.value?.aiStatus === 'pending' || review.value?.aiStatus === 'waiting')

  function poll() {
    clearTimeout(timer)
    const r = review.value
    if (!r) return
    // The prompts and their scope check arrive after the summaries: keep checking until they're in too.
    const busy = [r.aiStatus, r.notesStatus, r.askStatus, r.scopeStatus].includes('pending')
    // Chat mode: the chat agent may load its summaries any time; check now and then.
    const waiting = r.aiStatus === 'waiting' || r.notesStatus === 'waiting'
    if (!busy && !waiting) return
    timer = setTimeout(async () => {
      try {
        review.value = await getJson<Review>(`/reviews/${r.key}`)
      } catch { /* server gone for a moment: try again */ }
      poll()
    }, busy ? 2000 : 4000)
  }
  onUnmounted(() => clearTimeout(timer))

  /** Load a review the server already opened (the CLI opens it before printing the link). */
  async function open(key: string) {
    await run(async () => {
      review.value = await getJson<Review>(`/reviews/${encodeURIComponent(key)}`)
      poll()
    })
  }

  async function update(patch: { path: string; override?: FileClass | null; reviewed?: boolean }) {
    review.value = await patchJson<Review>(`/reviews/${review.value!.key}/files`, patch)
  }

  async function retryAi() {
    review.value = await postJson<Review>(`/reviews/${review.value!.key}/retry`)
    poll()
  }

  /** An explanation asked for by hand arrived: show it without a reload. */
  function learn(path: string, patch: Partial<ChangedFile>) {
    const f = review.value?.files.find((x) => x.path === path)
    if (f) Object.assign(f, patch)
  }

  return { review, error, loading, important, boring, reviewedCount, checking, open, update, retryAi, learn }
}

export function useFileView(key: () => string | undefined) {
  const cache = new Map<string, FileView>()
  const view = shallowRef<FileView | null>(null)
  const loading = ref(false)
  const error = ref<string | null>(null)

  async function load(path: string) {
    const k = key()
    if (!k) return
    error.value = null
    if (cache.has(path)) return void (view.value = cache.get(path)!)
    loading.value = true
    try {
      const v = await getJson<FileView>(`/reviews/${k}/file?${query({ path })}`)
      cache.set(path, v)
      view.value = v
    } catch (e) {
      error.value = (e as Error).message
    } finally {
      loading.value = false
    }
  }
  return { view, loading, error, load }
}
