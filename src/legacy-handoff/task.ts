// Legacy handoff, the path for machines with no AI CLI: summaries, importance and change notes come from the user's own
// AI chat. pr-xray writes a task file; the chat agent writes its answer as JSON; `pr-xray load` loads it.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { CloseRead } from '../ai/prompts.ts'
import * as db from '../store/store.ts'
import { numberBlocks } from '../diff/blocks.ts'
import { describeGroup } from '../diff/triage.ts'
import { handoffDir } from '../store/paths.ts'
import { getReview, httpError, intent, isOpen, state, type State } from '../review/state.ts'
import { closeReads, groupsOf, leftOut, leftOutLines, needsGroups, outlined, reading, saveFull, saveGroups } from '../review/reading.ts'
import { notedKey, saveClose, saveNotes, saveOverview, scopeKey, type ScopeAnswer } from '../review/cache.ts'
import { closeTask, groupsTask, outlineTask, taskMarkdown, type TaskBase } from './task-file.ts'
import { validateAnswer, validateClose, validateGroups } from './answers.ts'

/** What the chat agent is asked now. A change that fits in one prompt takes one step, 'all'. A larger one takes up to
 *  three: which groups to skip, an outline of the rest, and the risky files in full. */
type Step = 'all' | 'groups' | 'outline' | 'close'

/** The next step, or undefined when everything is loaded. */
function nextStep(st: State): Step | undefined {
  const ov = !!db.cacheGet(`overview:${st.key}`)
  if (ov && st.notesStatus === 'done') return undefined
  if (needsGroups(st)) return 'groups'
  if (!reading(st).large) return 'all'
  return ov ? 'close' : 'outline'
}

export function chatFiles(key: string, step: Step = 'all') {
  const dir = join(handoffDir, key)
  // One answer file per step, so an old answer is never loaded as the next one.
  return { dir, task: join(dir, 'task.md'), answer: join(dir, step === 'all' ? 'answer.json' : `answer-${step}.json`) }
}

/** The command that loads the chat agent's answer: this same build of pr-xray. */
function loadCommand(key: string) {
  return `node ${JSON.stringify(process.argv[1] ?? 'pr-xray.mjs')} load ${key}`
}

/** Chat mode: write the task for the chat agent's next step, unless it's all done. */
export function writeChatTask(st: State) {
  const step = nextStep(st)
  if (!step) return
  const f = chatFiles(st.key, step)
  const base = { title: `${st.ref.headLabel ?? st.ref.head} against ${st.ref.baseLabel ?? st.ref.base} in ${st.ref.repo}`,
    answerFile: f.answer, rerun: loadCommand(st.key), intent: intent(st) }
  mkdirSync(f.dir, { recursive: true })
  writeFileSync(f.task, step === 'groups' ? groupsTask({ ...base, groups: groupsOf(st).map(describeGroup).join('\n\n') })
    : step === 'outline' ? outlineTask({ ...base, count: outlined(st).files.length, outlines: outlined(st).text, leftOut: leftOutLines(st), scope: scopeFiles(st) })
    : step === 'close' ? closeTask({ ...base, files: toClose(st) })
    : allTask(st, base))
}

function allTask(st: State, base: TaskBase) {
  const { files } = reading(st)
  const diff = files.map((f) => { const d = st.diffs.get(f.path) ?? ''; return st.blocks.has(f.path) ? numberBlocks(d) : d }).filter(Boolean).join('\n')
  return taskMarkdown({ ...base, files, diff, leftOut: leftOutLines(st), scope: scopeFiles(st) })
}

/** Kept per review, so a file the user flips on the page while the chat works doesn't change what the task asked. */
const closing = new WeakMap<State, CloseRead[]>()

/** The important files the last step reads in full. */
function toClose(st: State): CloseRead[] {
  const known = closing.get(st)
  if (known) return known
  const important = new Set(getReview(st.key, st).files.filter((f) => f.class === 'important').map((f) => f.path))
  const files = closeReads(st, (p) => important.has(p))
  closing.set(st, files)
  return files
}

/** Files the scope check covers, with the prompts that wrote them: those an agent session may have written. */
function scopeFiles(st: State): { path: string; by: string[] }[] {
  const { files, large } = reading(st)
  return (large ? outlined(st).files : files).filter((f) => st.ask.files.has(f.path)).map((f) => ({ path: f.path, by: st.ask.files.get(f.path)!.prompts }))
}

/** What an answer added. `next`: the task file of the next step, when there is one. */
export interface Loaded { files: number; notes: number; important: number; skipped?: number; next?: string }

/** Chat mode: load the chat agent's answer file into the review. Throws (status 400) with what to fix. */
export function loadChatAnswer(key: string, given?: { text: string; from: string }): Loaded {
  if (!isOpen(key)) throw httpError(404, `no review with key ${key}. Start the review first, then load the answer.`)
  const st = state(key)
  // Loading again after the last step replaces a one-step answer.
  const step = nextStep(st) ?? 'all'
  if (step === 'all' && reading(st).large) throw httpError(400, 'every step of this review is already loaded.')
  const f = chatFiles(key, step)
  let text: string
  if (given) text = given.text
  else try {
    text = readFileSync(f.answer, 'utf8')
  } catch {
    throw httpError(400, `no answer file yet. Write it to ${f.answer} as ${f.task} says.`)
  }
  let added: Omit<Loaded, 'important' | 'next'>
  try {
    added = loadStep(st, step, text)
  } catch (e) {
    throw httpError(400, `${given?.from ?? f.answer}: ${(e as Error).message}. Fix the JSON as ${f.task} says and load it again.`)
  }
  // Nothing important to read in full: the outline was the last step.
  if (nextStep(st) === 'close' && !toClose(st).length) finish(st, [])
  writeChatTask(st)
  // On disk before the command returns: the next one may be a `--static` export, which is another process.
  db.flush()
  return { ...added, important: getReview(key).files.filter((x) => x.class === 'important').length, next: nextStep(st) && f.task }
}

function finish(st: State, readInFull?: string[]) {
  if (readInFull) saveFull(st, readInFull)
  db.cacheSet(notedKey(st.key), true)
  st.notesStatus = 'done'
}

/** Check and save one step's answer. Throws with what to fix, and then saves nothing. */
function loadStep(st: State, step: Step, text: string): Omit<Loaded, 'important' | 'next'> {
  if (step === 'groups') {
    const answer = validateGroups(text, groupsOf(st).map((g) => g.id))
    saveGroups(st, answer)
    return { files: 0, notes: 0, skipped: leftOut(st).size }
  }
  if (step === 'close') {
    const files = toClose(st)
    const answer = validateClose(text, files)
    const notes = saveClose(st, answer, files.map((f) => f.path))
    finish(st, files.map((f) => f.path))
    return { files: files.length, notes }
  }
  const all = step === 'all'
  const files = all ? reading(st).files : outlined(st).files
  const inTask = new Set(files.map((f) => f.path))
  const edited = !all ? [] : [...st.blocks].filter(([path, b]) => b.length > 0 && inTask.has(path))
    .map(([path]) => ({ path, important: getReview(st.key).files.find((x) => x.path === path)?.class === 'important' }))
  const answer = validateAnswer(text, { files: [...inTask], edited, scope: scopeFiles(st).map((x) => x.path), noNotes: !all })
  saveOverview(st, answer.overview)
  st.aiStatus = 'done'
  if (answer.scope) {
    db.cacheSet(scopeKey(st), { files: answer.scope } satisfies ScopeAnswer)
    st.scopeStatus = 'done'
  }
  let notes = 0
  if (all) {
    notes = saveNotes(st, answer, edited.map((e) => e.path)) + answer.overview.files.reduce((n, f) => n + (f.points?.length ?? 0), 0)
    finish(st)
  }
  return { files: answer.overview.files.length, notes }
}
