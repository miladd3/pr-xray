// Legacy handoff, the path for machines with no AI CLI: summaries, importance and change notes come from the user's own
// AI chat. pr-xray writes a task file; the chat agent writes its answer as JSON; `pr-xray load` loads it.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import * as db from '../store/store.ts'
import { numberBlocks } from '../diff/blocks.ts'
import { handoffDir } from '../store/paths.ts'
import { getReview, httpError, intent, MAX_DIFF, isOpen, state, type State } from '../review/state.ts'
import { notedKey, saveNotes, saveOverview, scopeKey, type ScopeAnswer } from '../review/cache.ts'
import { taskMarkdown } from './task-file.ts'
import { validateAnswer } from './answers.ts'

export function chatFiles(key: string) {
  const dir = join(handoffDir, key)
  return { dir, task: join(dir, 'task.md'), answer: join(dir, 'answer.json') }
}

/** The command that loads the chat agent's answer: this same build of pr-xray. */
function loadCommand(key: string) {
  return `node ${JSON.stringify(process.argv[1] ?? 'pr-xray.mjs')} load ${key}`
}

/** Chat mode: write the task for the chat agent (summaries, importance, notes), unless it's all done. */
export function writeChatTask(st: State) {
  if (db.cacheGet(`overview:${st.key}`) && st.notesStatus === 'done') return
  const f = chatFiles(st.key)
  const diff = [...st.diffs].map(([path, d]) => (st.blocks.has(path) ? numberBlocks(d) : d)).join('\n')
  mkdirSync(f.dir, { recursive: true })
  writeFileSync(f.task, taskMarkdown({
    title: `${st.ref.headLabel ?? st.ref.head} against ${st.ref.baseLabel ?? st.ref.base} in ${st.ref.repo}`,
    answerFile: f.answer, rerun: loadCommand(st.key), intent: intent(st), files: st.files,
    diff: diff.slice(0, MAX_DIFF), diffCut: diff.length > MAX_DIFF, scope: scopeFiles(st),
  }))
}

/** Files the scope check covers, with the prompts that wrote them: those an agent session may have written. */
function scopeFiles(st: State): { path: string; by: string[] }[] {
  return st.files.filter((f) => !f.generated && st.ask.files.has(f.path)).map((f) => ({ path: f.path, by: st.ask.files.get(f.path)!.prompts }))
}

/** Chat mode: load the chat agent's answer file into the review. Throws (status 400) with what to fix. */
export function loadChatAnswer(key: string, given?: { text: string; from: string }): { files: number; notes: number; important: number } {
  if (!isOpen(key)) throw httpError(404, `no review with key ${key}. Start the review first, then load the answer.`)
  const st = state(key)
  const f = chatFiles(key)
  let text: string
  if (given) text = given.text
  else try {
    text = readFileSync(f.answer, 'utf8')
  } catch {
    throw httpError(400, `no answer file yet. Write it to ${f.answer} as ${f.task} says.`)
  }
  const from = given?.from ?? f.answer
  const edited = [...st.blocks].filter(([, b]) => b.length > 0).map(([path]) => ({ path, important: getReview(key).files.find((x) => x.path === path)?.class === 'important' }))
  let answer: ReturnType<typeof validateAnswer>
  try {
    answer = validateAnswer(text, { files: st.files.map((x) => x.path), edited, scope: scopeFiles(st).map((x) => x.path) })
  } catch (e) {
    throw httpError(400, `${from}: ${(e as Error).message}. Fix the file and run the command again.`)
  }
  saveOverview(st, answer.overview)
  const saved = saveNotes(st, answer, edited.map((e) => e.path))
  db.cacheSet(notedKey(key), true)
  if (answer.scope) {
    db.cacheSet(scopeKey(st), { files: answer.scope } satisfies ScopeAnswer)
    st.scopeStatus = 'done'
  }
  st.aiStatus = 'done'
  st.notesStatus = 'done'
  const points = answer.overview.files.reduce((n, f) => n + (f.points?.length ?? 0), 0)
  return { files: answer.overview.files.length, notes: saved + points, important: getReview(key).files.filter((x) => x.class === 'important').length }
}
