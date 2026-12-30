// Explanations asked for one file at a time: why the change needed it, and notes on its edits.
import * as db from '../store/store.ts'
import { numberBlocks } from '../diff/blocks.ts'
import { runAgent } from '../ai/runner.ts'
import * as prompts from '../ai/prompts.ts'
import { NOTES_SCHEMA, type NotesAnswer } from '../ai/schemas.ts'
import { fileDiff, getReview, httpError, intent, MAX_DIFF, requireAi, state, type State } from './state.ts'
import { fileNotes, notesKey, saveNotes, whyKey, type SavedNotes } from './cache.ts'
import { reading } from './reading.ts'
import type { FileNotes } from '../shared/types.ts'

/** The changed files for a prompt: without the ones the AI skips, and not hundreds. */
function changedNames(st: State): string[] {
  const names = reading(st).files.map((x) => x.path)
  const rest = st.files.length - Math.min(names.length, 150)
  return [...names.slice(0, 150), ...(rest ? [`and ${rest} more`] : [])]
}

export function whyInput(st: State, path: string) {
  const f = st.files.find((x) => x.path === path)
  if (!f) throw httpError(404, `not a changed file: ${path}`)
  return { path, status: f.status, intent: intent(st), changedFiles: changedNames(st), fileDiff: fileDiff(st, path).slice(0, 30000) }
}

/** Why the change needed this file. From the overview pass when it has one; else asked now (AI CLI).
 *  (Without one, legacy-handoff/paste.ts keeps the answer the user pasted from their own chat.) */
export async function why(key: string, path: string): Promise<{ why: string }> {
  const st = state(key)
  const input = whyInput(st, path)
  const known = getReview(key).files.find((f) => f.path === path)?.why
  if (known) return { why: known }
  requireAi()
  const r = await runAgent({ priority: 'interactive', tier: 'fast', cwd: st.ref.repo, prompt: prompts.whyPrompt(input) })
  const text = r.text.trim()
  if (!text) throw new Error('the AI returned an empty answer. Try again.')
  db.cacheSet(whyKey(key, path), text)
  return { why: text }
}

export function notesInput(st: State, path: string) {
  const f = st.files.find((x) => x.path === path)
  const isNew = f?.status === 'added'
  if (!f || f.generated || f.leftOut?.kind === 'binary' || !(isNew || st.blocks.get(path)?.length)) throw httpError(404, `nothing to explain in ${path}`)
  const diff = fileDiff(st, path)
  return { intent: intent(st), isNew, diffs: [{ path, diff: (isNew ? diff : numberBlocks(diff)).slice(0, MAX_DIFF) }] }
}

/** Explain one file's edits (or a new file's key behaviors) on request, asked now (AI CLI).
 *  (Without one, legacy-handoff/paste.ts keeps the answer the user pasted from their own chat.) */
export async function explain(key: string, path: string): Promise<{ notes: FileNotes }> {
  const st = state(key)
  const input = notesInput(st, path)
  requireAi()
  const found = (await runAgent<NotesAnswer>({
    priority: 'interactive', tier: 'fast', cwd: st.ref.repo, schema: NOTES_SCHEMA, prompt: prompts.notesPrompt(input),
  })).data
  return { notes: keepNotes(st, path, input, found) }
}

/** Save the notes the AI wrote for one file, and return them checked against the code. */
export function keepNotes(st: State, path: string, input: ReturnType<typeof notesInput>, found: NotesAnswer): FileNotes {
  // Only one file was asked about, so a path the AI misspelled can't mean another one.
  for (const x of [...found.notes, ...found.skipped]) x.file = path
  if (!saveNotes(st, found, [path]) && !input.isNew && !found.skipped.length) throw new Error('the AI returned no explanation. Try again.')
  if (input.isNew && !found.notes.length) db.cacheSet(notesKey(st, path), { notes: [], skipped: [] } satisfies SavedNotes)
  return fileNotes(st, path)!
}
