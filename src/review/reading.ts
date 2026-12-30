// What the AI reads of a review. A change that fits in one prompt is read whole. A larger one is read in steps:
// skip groups of alike files that aren't worth reading, look at an outline of the rest, then read the risky files in full.
import * as db from '../store/store.ts'
import { groupFiles, outline, type FileGroup } from '../diff/triage.ts'
import { numberBlocks } from '../diff/blocks.ts'
import type { GroupsAnswer, Overview } from '../ai/schemas.ts'
import type { LeftOut } from '../shared/types.ts'
import { MAX_DIFF, type State } from './state.ts'

/** Most code the last step reads in full. */
const MAX_FULL = 100_000
/** What the outlines of all files share. */
const MAX_OUTLINE = 50_000
/** Most files that get an outline: the ones with the most changes. */
const MAX_OUTLINED = 300

const groupsKey = (st: State) => `groups:${st.key}`
const fullKey = (st: State) => `full:${st.key}`

const sizeOf = (st: State, files: State['files']) => files.reduce((n, f) => n + (st.diffs.get(f.path)?.length ?? 0), 0)

/** Files the AI can read: not generated, not binary, not a lock file. */
const readable = (st: State) => st.files.filter((f) => !f.leftOut)

/** The groups to ask the AI about. Empty when the whole change fits in one prompt. */
export function groupsOf(st: State): FileGroup[] {
  return (st.groups ??= sizeOf(st, readable(st)) <= MAX_DIFF ? [] : groupFiles(readable(st)
    .filter((f) => f.ruleClass !== 'important').map((f) => ({ ...f, diff: st.diffs.get(f.path) ?? '' }))))
}

/** The AI still has to say which groups to skip. */
export const needsGroups = (st: State) => groupsOf(st).length > 0 && !db.cacheGet(groupsKey(st)) && !db.cacheGet(`overview:${st.key}`)

export function saveGroups(st: State, answer: GroupsAnswer) {
  const known = groupsOf(st)
  db.cacheSet(groupsKey(st), { groups: answer.groups.filter((g) => known.some((k) => k.id === g.id)) } satisfies GroupsAnswer)
}

/** Files left out of the AI's reading, and why. */
export function leftOut(st: State): Map<string, LeftOut> {
  const out = new Map<string, LeftOut>()
  for (const f of st.files) if (f.leftOut) out.set(f.path, f.leftOut)
  const answer = db.cacheGet<GroupsAnswer>(groupsKey(st))
  if (answer) for (const g of groupsOf(st)) {
    const a = answer.groups.find((x) => x.id === g.id)
    if (a?.skip) for (const f of g.files) out.set(f.path, { kind: 'group', label: `${g.ext} files`, note: a.note.trim() || 'The AI judged these files not worth reading.' })
  }
  return out
}

/** The files the AI reads, and whether they're too much for one prompt. */
export function reading(st: State): { files: State['files']; large: boolean } {
  const out = leftOut(st)
  const files = st.files.filter((f) => !out.has(f.path))
  return { files, large: sizeOf(st, files) > MAX_DIFF }
}

/** One line per kind of file left out, so the overview can mention them. */
export function leftOutLines(st: State): string {
  const by = new Map<string, number>()
  for (const x of leftOut(st).values()) by.set(`${x.label}: ${x.note}`, (by.get(`${x.label}: ${x.note}`) ?? 0) + 1)
  return [...by].map(([what, n]) => `- ${n} ${what}`).join('\n')
}

/** The outline of a change too large to read whole. `files`: the ones the AI must answer for. */
export function outlined(st: State): { files: State['files']; text: string } {
  const files = [...reading(st).files]
    .sort((a, b) => Number(b.ruleClass === 'important') - Number(a.ruleClass === 'important') || b.additions + b.deletions - a.additions - a.deletions)
    .slice(0, MAX_OUTLINED)
  // Small files leave room for the others.
  let room = MAX_OUTLINE
  const text = new Map<string, string>()
  const bySize = [...files].sort((a, b) => (st.diffs.get(a.path)?.length ?? 0) - (st.diffs.get(b.path)?.length ?? 0))
  bySize.forEach((f, i) => {
    const o = outline(st.diffs.get(f.path) ?? '', Math.floor(room / (bySize.length - i)))
    room -= o.length
    text.set(f.path, o)
  })
  return { files, text: files.map((f) => `### ${f.path} (${f.status}, +${f.additions} -${f.deletions}${f.ruleClass === 'important' ? ', important by rule' : ''})\n${text.get(f.path)}`).join('\n\n') }
}

/** The important files to read in full, riskiest first, up to the limit. */
export function closeReads(st: State, important: (path: string) => boolean): { path: string; isNew: boolean; diff: string }[] {
  const order = new Map(db.cacheGet<Overview>(`overview:${st.key}`)?.files.map((f, i) => [f.path, i]))
  const rank = (f: State['files'][number]) => (f.ruleClass === 'important' ? -1 : order.get(f.path) ?? Infinity)
  let room = MAX_FULL
  return reading(st).files.filter((f) => f.status !== 'deleted' && important(f.path)).sort((a, b) => rank(a) - rank(b))
    .map((f) => ({ path: f.path, isNew: f.status === 'added', diff: st.blocks.has(f.path) ? numberBlocks(st.diffs.get(f.path) ?? '') : st.diffs.get(f.path) ?? '' }))
    .filter((d) => d.diff.length <= room && (room -= d.diff.length, true))
}

export const saveFull = (st: State, paths: string[]) => db.cacheSet(fullKey(st), paths)

/** How closely the AI looked at each file of a large change. Undefined: it read the change whole, or not yet. */
export function looks(st: State): (path: string) => 'full' | 'outline' | 'none' | undefined {
  const full = db.cacheGet<string[]>(fullKey(st))
  if (!full) return () => undefined
  const read = new Set(full)
  const seen = new Set(outlined(st).files.map((f) => f.path))
  const out = leftOut(st)
  return (path) => (out.has(path) ? undefined : read.has(path) ? 'full' : seen.has(path) ? 'outline' : 'none')
}
