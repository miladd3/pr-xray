// `pr-xray load <key> [<file>]`: load the answer the user's own AI chat wrote for a review.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { UserError } from '../cli/target.ts'
import { api, runningServer, serverModules } from '../cli/server-process.ts'
import { plural, say } from '../cli/output.ts'
import { loadChatAnswer, type Loaded } from './task.ts'
import type { Review } from '../shared/types.ts'

/** Chat mode: where the chat agent's task is, while the summaries and notes are missing. */
export function chatTaskLine(r: Review) {
  return r.ai.task && taskLine(r.ai.task)
}

const taskLine = (path: string) => `chat task: ${path} (AI chat agent: read it, write the answer file it names, then run the command it gives)`

/** Load the chat agent's answer: into the running server, or straight into the store when none runs. */
export async function loadAnswer(key: string, file?: string) {
  let given: { text: string; from: string } | undefined
  if (file) {
    const from = resolve(file)
    try { given = { text: readFileSync(from, 'utf8'), from } } catch { throw new UserError(`can't read ${from}`) }
  }
  const s = await runningServer()
  let out: Loaded
  if (s) out = await api(s.url, `/api/reviews/${encodeURIComponent(key)}/chat-answer`, given ?? {})
  else {
    process.env.PR_XRAY_QUIET = '1'
    const { detectBackend, review, store, tidy } = await serverModules()
    if (!store.getRef(key)) throw new UserError(`no review with key ${key}. Start the review first, then load the answer.`)
    if (!process.env.PR_XRAY_AI) process.env.PR_XRAY_AI = 'chat'
    await detectBackend()
    try {
      await review.ensureOpen(key)
      out = loadChatAnswer(key, given)
    } catch (e) {
      throw new UserError((e as Error).message)
    } finally {
      tidy()
    }
  }
  if (out.skipped !== undefined) say(`loaded which files to skip: ${plural(out.skipped, 'file')} left out of the reading.`)
  else say(`loaded summaries for ${plural(out.files, 'file')} and ${plural(out.notes, 'note')} on the changes; ${plural(out.important, 'file')} ${out.important === 1 ? 'is' : 'are'} important.`)
  if (out.next) say(taskLine(out.next))
  say(s ? 'the open page updates by itself.' : 'no server is running; start the review again to see them.')
}
