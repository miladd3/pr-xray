// Where pr-xray keeps its own files. Nothing is written into the user's repo except
// git worktree metadata and fetched PR refs under refs/pr-xray/.
import { homedir } from 'node:os'
import { join } from 'node:path'

export const NAME = 'pr-xray'

export const cacheDir = process.env.PR_XRAY_HOME ?? join(process.env.XDG_CACHE_HOME || join(homedir(), '.cache'), NAME)
export const storeFile = join(cacheDir, 'store.json')
export const worktreesDir = join(cacheDir, 'worktrees')
export const reposDir = join(cacheDir, 'repos')
export const logFile = join(cacheDir, 'server.log')
export const serverFile = join(cacheDir, 'server.json')
/** Chat mode: the task for the chat agent and its answer, per review. */
export const handoffDir = join(cacheDir, 'handoff')
