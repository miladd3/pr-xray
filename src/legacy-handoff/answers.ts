// Checks what the user's own AI chat wrote back, a task answer file or a pasted reply, and says what to fix.
import type { RawNote } from '../diff/blocks.ts'
import type { CloseAnswer, GroupsAnswer, NotesAnswer, Overview } from '../ai/schemas.ts'

export class AnswerError extends Error {
  status = 400
}

const isStr = (v: unknown) => typeof v === 'string'

const sample = (xs: string[]) => (xs.length > 8 ? `${xs.slice(0, 8).join(', ')} and ${xs.length - 8} more` : xs.join(', '))

/** A key behavior or note in the right shape, or undefined. `unsure` may be left out. */
function readNote(n: any): RawNote | undefined {
  if (!n || !isStr(n.title) || !n.title.trim() || !isStr(n.text) || !n.text.trim() || (n.evidence !== undefined && !isStr(n.evidence))) return undefined
  if (n.blocks !== undefined && !(Array.isArray(n.blocks) && n.blocks.every(isStr))) return undefined
  return { blocks: n.blocks ?? [], title: n.title, text: n.text, evidence: n.evidence ?? '', unsure: n.unsure === true }
}

const cleanPath = (p: string) => p.trim().replace(/^\.?\//, '')

/** Read `notes` and `skipped`. What's wrong with their shape goes to `problems`. */
function readNotes(raw: any, problems: string[]): NotesAnswer {
  const out: NotesAnswer = { notes: [], skipped: [] }
  if (!Array.isArray(raw?.notes)) problems.push('"notes" must be an array')
  else {
    const bad: string[] = []
    for (const [i, n] of raw.notes.entries()) {
      const note = readNote(n)
      if (note && isStr(n.file)) out.notes.push({ ...note, file: cleanPath(n.file) })
      else bad.push(`notes[${i}]`)
    }
    if (bad.length) problems.push(`${sample(bad)} must each have file, blocks (array of block names), title, text, evidence (strings) and unsure (true or false)`)
  }
  if (raw?.skipped !== undefined && !Array.isArray(raw.skipped)) problems.push('"skipped" must be an array')
  else for (const [i, s] of (raw?.skipped ?? []).entries()) {
    if (s && isStr(s.file) && Array.isArray(s.blocks) && s.blocks.every(isStr)) out.skipped.push({ file: cleanPath(s.file), blocks: s.blocks })
    else problems.push(`skipped[${i}] must have file and blocks (array of block names)`)
  }
  return out
}

function readJson(text: string): any {
  let raw: any
  try {
    raw = JSON.parse(text.replace(/^\uFEFF/, '').trim().replace(/^```(?:json)?\s*|\s*```$/g, ''))
  } catch (e) {
    throw new AnswerError(`it is not valid JSON (${(e as Error).message})`)
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new AnswerError('it must be one JSON object, as the task shows')
  return raw
}

/** Check which groups to skip. Every group needs an entry. */
export function validateGroups(text: string, ids: string[]): GroupsAnswer {
  const raw = readJson(text)
  if (!Array.isArray(raw.groups)) throw new AnswerError('"groups" must be an array')
  const bad = raw.groups.flatMap((g: any, i: number) => (g && isStr(g.id) && typeof g.skip === 'boolean' && (g.note === undefined || isStr(g.note)) ? [] : [`groups[${i}]`]))
  if (bad.length) throw new AnswerError(`${sample(bad)} must each have id (string), skip (true or false) and note (string)`)
  const groups: GroupsAnswer['groups'] = raw.groups.map((g: any) => ({ id: g.id.trim(), skip: g.skip, note: (g.note ?? '').trim() }))
  const missing = ids.filter((id) => !groups.some((g) => g.id === id))
  if (missing.length) throw new AnswerError(`"groups" has no entry for: ${sample(missing)}`)
  return { groups }
}

/** Check the notes on the files read in full. */
export function validateClose(text: string, expect: { path: string; isNew: boolean }[]): CloseAnswer {
  const raw = readJson(text)
  const problems: string[] = []
  const { notes, skipped } = readNotes(raw, problems)
  const files: CloseAnswer['files'] = []
  if (!Array.isArray(raw.files)) problems.push('"files" must be an array')
  else {
    const bad: string[] = []
    for (const [i, f] of raw.files.entries()) {
      if (f && isStr(f.path) && isStr(f.summary) && (f.reason === undefined || isStr(f.reason)) && isStr(f.why) && f.why.trim())
        files.push({ path: cleanPath(f.path), summary: f.summary.trim(), reason: (f.reason ?? '').trim(), why: f.why.trim() })
      else bad.push(`files[${i}]`)
    }
    if (bad.length) problems.push(`${sample(bad)} must each have path, summary, reason (strings) and why (non-empty string)`)
    const missing = expect.filter((e) => !files.some((f) => f.path === e.path)).map((e) => e.path)
    if (missing.length && !bad.length) problems.push(`"files" has no entry for: ${sample(missing)}`)
  }
  const silent = expect.filter((e) => !e.isNew && ![...notes, ...skipped].some((n) => n.file === e.path)).map((e) => e.path)
  if (!problems.length && silent.length) problems.push(`"notes" and "skipped" say nothing about the numbered blocks of: ${sample(silent)}`)
  if (problems.length) throw new AnswerError(problems.join('; '))
  return { files, notes, skipped }
}

/** Check the chat agent's answer against what the task asked for. Throws AnswerError with what to fix.
 *  `noNotes`: the outline step of a large change, which has no notes. `edited`: files whose blocks can have notes, and whether a rule makes them important. */
export function validateAnswer(text: string, expect: { files: string[]; edited: { path: string; important: boolean }[]; scope?: string[]; noNotes?: boolean }):
  { overview: Overview; scope?: { path: string; asked: boolean; reason: string }[] } & NotesAnswer {
  const raw = readJson(text)
  const problems: string[] = []
  if (!isStr(raw.overall) || !raw.overall.trim()) problems.push('"overall" must be a non-empty string')
  if (!isStr(raw.boringSummary)) problems.push('"boringSummary" must be a string')

  const files: Overview['files'] = []
  if (!Array.isArray(raw.files)) problems.push('"files" must be an array')
  else {
    const bad: string[] = []
    for (const [i, f] of raw.files.entries()) {
      const points = f?.points === undefined ? [] : Array.isArray(f.points) ? f.points.map(readNote) : [undefined]
      if (!f || !isStr(f.path) || !isStr(f.summary) || typeof f.risky !== 'boolean' || (f.reason !== undefined && !isStr(f.reason)) || !isStr(f.why) || !f.why.trim()) {
        bad.push(`files[${i}]`)
        continue
      }
      if (points.includes(undefined)) problems.push(`files[${i}].points must be an array of objects with title, text, evidence (strings) and unsure (true or false)`)
      const path = cleanPath(f.path)
      if (expect.files.includes(path)) files.push({ path, summary: f.summary.trim(), risky: f.risky, reason: (f.reason ?? '').trim(), why: f.why.trim(), points: points.filter(Boolean) })
    }
    if (bad.length) problems.push(`${sample(bad)} must each have path (string), summary (string), risky (true or false), reason (string) and why (non-empty string)`)
    const missing = expect.files.filter((p) => !files.some((f) => f.path === p))
    if (missing.length && !bad.length) problems.push(`"files" has no entry for: ${sample(missing)}`)
  }

  const { notes, skipped } = expect.noNotes ? { notes: [], skipped: [] } : readNotes(raw, problems)
  const wanted = expect.edited.filter((e) => e.important || files.some((f) => f.path === e.path && f.risky)).map((e) => e.path)
  if (!problems.length && wanted.length && !notes.length && !skipped.length) problems.push(`"notes" is empty. Explain the numbered blocks of: ${sample(wanted)}`)
  let scope: { path: string; asked: boolean; reason: string }[] | undefined
  if (expect.scope?.length) {
    if (!Array.isArray(raw.scope)) problems.push('"scope" must be an array with one { path, asked, reason } for each file the task lists under scope')
    else {
      scope = []
      const bad: string[] = []
      for (const [i, x] of raw.scope.entries()) {
        if (!x || !isStr(x.path) || typeof x.asked !== 'boolean' || !isStr(x.reason)) { bad.push(`scope[${i}]`); continue }
        const path = cleanPath(x.path)
        if (expect.scope.includes(path)) scope.push({ path, asked: x.asked, reason: x.reason.trim() })
      }
      if (bad.length) problems.push(`${sample(bad)} must each have path (string), asked (true or false) and reason (string)`)
      const missing = expect.scope.filter((p) => !scope!.some((x) => x.path === p))
      if (missing.length && !bad.length) problems.push(`"scope" has no entry for: ${sample(missing)}`)
    }
  }
  if (problems.length) throw new AnswerError(problems.join('; '))
  return { overview: { overall: raw.overall.trim(), boringSummary: raw.boringSummary.trim(), files }, notes, skipped, ...(scope ? { scope } : {}) }
}

/** Every JSON value in a pasted answer, with or without chat text around it. */
function* jsonIn(text: string): Generator<any> {
  const candidates = [...text.matchAll(/```(?:json)?\s*([\s\S]*?)```/g)].map((m) => m[1])
  candidates.push(text, text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1), text.slice(text.indexOf('['), text.lastIndexOf(']') + 1))
  for (const c of candidates) {
    try { yield JSON.parse(c.trim()) } catch { /* not this one */ }
  }
}

/** Notes out of a pasted answer (see notesPrompt). */
export function parseNotesAnswer(text: string): NotesAnswer {
  let problems: string[] = []
  for (const v of jsonIn(text)) {
    if (!v || typeof v !== 'object' || !('notes' in v)) continue
    problems = []
    const out = readNotes(v, problems)
    if (!problems.length) return out
  }
  throw new AnswerError(problems.length ? problems.join('; ') : 'no notes found in the answer. Paste the JSON block the chat replied with: {"notes": […], "skipped": […]}')
}
