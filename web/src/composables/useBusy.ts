import { ref } from 'vue'

/** A busy flag and an error message for async actions: `run` sets both, so callers only write the action. */
export function useBusy() {
  const busy = ref(false)
  const error = ref<string | null>(null)

  /** Run `action` while `busy` is set; a failure becomes `error`. Resolves true when it succeeded. */
  async function run(action: () => Promise<unknown>): Promise<boolean> {
    busy.value = true
    error.value = null
    try {
      await action()
      return true
    } catch (e) {
      error.value = (e as Error).message
      return false
    } finally {
      busy.value = false
    }
  }

  return { busy, error, run }
}
