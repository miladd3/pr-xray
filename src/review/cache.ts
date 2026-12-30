// What the AI wrote for a review, as saved in the store, and how it is read back: the overview, notes, scope check
// and "why" answers. Cache keys change with the code they describe, so a new commit only redoes what it touched.
import * as db from '../store/store.ts'
import { blockId, blocksHash, checkNotes, checkPoints, parseBlocks, type RawNote } from '../diff/blocks.ts'
import type { CloseAnswer, NotesAnswer, Overview } from '../ai/schemas.ts'
import { hash, type State } from './state.ts'
import type { FileAsk, FileNotes } from '../shared/types.ts'

export interface ScopeAnswer { files: { path: string; asked: boolean; reason: string }[] }

/** Cache key of the scope check: changes with the prompts and the diff. */
export const scopeKey = (st: State) => `scope:${st.key}:${hash(JSON.stringify(st.ask.prompts.map((p) => p.text)))}`

/** A file's link to the prompts, with the AI's scope check when it ran. */
export function fileAsk(st: State, path: string, scope?: ScopeAnswer): FileAsk | undefined {
  const a = st.ask.files.get(path)
  if (!a) return undefined
  const s = scope?.files.find((x) => x.path === path)
  return s ? { ...a, scope: { asked: s.asked, reason: s.reason } } : a
}

/** Set once a review's notes pass ran, so what the AI left out isn't asked again on every start. */
export const notedKey = (key: string) => `noted:${key}`

/** Cache key of a file's notes: changes when its edits do, so a new commit only re-explains files it touched. */
export function notesKey(st: State, path: string): string {
  const blocks = st.blocks.get(path)
  return blocks ? `notes:${path}:${blocksHash(blocks)}` : `points:${path}:${hash(st.diffs.get(path) ?? '')}`
}

export interface SavedNotes { notes: RawNote[]; skipped: string[] }

/** A file's notes (or, for a new file, its key behaviors), checked against the code. */
export function fileNotes(st: State, path: string): FileNotes | undefined {
  const saved = db.cacheGet<SavedNotes>(notesKey(st, path))
  if (!saved) return undefined
  const blocks = st.blocks.get(path)
  if (blocks) {
    const notes = checkNotes(saved.notes, blocks)
    return { notes, skipped: saved.skipped.filter((id) => !notes.some((n) => n.blocks.includes(id))) }
  }
  return { notes: checkPoints(saved.notes, parseBlocks(st.diffs.get(path) ?? '').flatMap((b) => b.added).join('\n')), skipped: [] }
}

/** Keep the notes on `paths`. A file the AI said nothing about stays unexplained, so the page can offer to ask again. */
export function saveNotes(st: State, answer: NotesAnswer, paths: string[]): number {
  let count = 0
  for (const path of paths) {
    const notes = answer.notes.filter((n) => n.file === path).map(({ file: _f, ...n }) => n)
    const skipped = answer.skipped.filter((s) => s.file === path).flatMap((s) => s.blocks.map(blockId))
    if (!notes.length && !skipped.length) continue
    db.cacheSet(notesKey(st, path), { notes, skipped } satisfies SavedNotes)
    count += notes.length
  }
  return count
}

export function saveOverview(st: State, ov: Overview) {
  db.cacheSet(`overview:${st.key}`, ov)
  for (const f of ov.files) {
    if (f.points?.length && st.files.some((x) => x.path === f.path && x.status === 'added' && !x.generated))
      db.cacheSet(notesKey(st, f.path), { notes: f.points, skipped: [] } satisfies SavedNotes)
  }
}

/** Save the full read of a large change's risky files: its notes, and better summaries than the outline gave. */
export function saveClose(st: State, answer: CloseAnswer, paths: string[]): number {
  const ov = db.cacheGet<Overview>(`overview:${st.key}`)
  if (ov) db.cacheSet(`overview:${st.key}`, { ...ov, files: ov.files.map((f) => {
    const better = paths.includes(f.path) ? answer.files.find((x) => x.path === f.path) : undefined
    return better ? { ...f, summary: better.summary || f.summary, reason: better.reason || f.reason, why: better.why || f.why } : f
  }) } satisfies Overview)
  return saveNotes(st, answer, paths)
}

export const whyKey = (key: string, path: string) => `why:${key}:${path}`
