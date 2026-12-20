// Read-only checkouts of a review's head commit, so an AI with file tools reads the right version of the code.
import { existsSync, mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { worktreesDir } from '../store/paths.ts'
import { gitSync } from '../git/git.ts'
import { hash, type State } from './state.ts'

/** Worktrees this process created: removed again on exit. */
const created = new Map<string, string>() // dir → repo

/** Read-only checkout of the head commit (in the cache dir) so agents with file tools see the right code. */
export function worktree(st: State): string {
  const dir = join(worktreesDir, `${hash(st.ref.repo).slice(0, 8)}-${st.headSha.slice(0, 12)}`)
  if (!existsSync(dir)) {
    mkdirSync(worktreesDir, { recursive: true })
    gitSync(st.ref.repo, ['worktree', 'add', '--detach', dir, st.headSha])
  }
  if (!created.has(dir)) created.set(dir, st.ref.repo)
  return dir
}

/** Remove the git worktrees this process created (on SIGINT/SIGTERM/exit). Synchronous on purpose. */
export function cleanupWorktrees() {
  for (const [dir, repo] of created) {
    try {
      gitSync(repo, ['worktree', 'remove', '--force', dir])
    } catch {
      rmSync(dir, { recursive: true, force: true })
      try { gitSync(repo, ['worktree', 'prune']) } catch { /* repo gone */ }
    }
  }
  created.clear()
}

/** The full checkout of the change for a chat to read, when one can be made. */
export function checkoutFor(st: State): string | undefined {
  try { return worktree(st) } catch { return undefined }
}
