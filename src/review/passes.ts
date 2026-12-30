// The background AI passes of a review, run when pr-xray has an AI CLI: overview, then notes, then the scope check.
import * as db from '../store/store.ts'
import { numberBlocks } from '../diff/blocks.ts'
import { runAgent } from '../ai/runner.ts'
import * as prompts from '../ai/prompts.ts'
import { describeGroup } from '../diff/triage.ts'
import { CLOSE_SCHEMA, GROUPS_SCHEMA, NOTES_SCHEMA, OUTLINE_SCHEMA, OVERVIEW_SCHEMA, SCOPE_SCHEMA, type CloseAnswer, type GroupsAnswer, type NotesAnswer, type Overview } from '../ai/schemas.ts'
import { closeReads, groupsOf, leftOutLines, needsGroups, outlined, reading, saveFull, saveGroups } from './reading.ts'
import { fullDiff, getReview, intent, MAX_DIFF, promptList, state, type State } from './state.ts'
import { notedKey, saveClose, saveNotes, saveOverview, scopeKey, type ScopeAnswer } from './cache.ts'

/** One AI call: does each file's change do what the prompts asked, or something nobody asked for? */
export async function runScope(st: State) {
  if (st.scopeStatus === 'off') return
  if (db.cacheGet(scopeKey(st))) return void (st.scopeStatus = 'done')
  const ov = db.cacheGet<Overview>(`overview:${st.key}`)
  let room = 80_000
  const files = reading(st).files.filter((f) => st.ask.files.has(f.path)).map((f) => {
    const diff = (st.diffs.get(f.path) ?? '').slice(0, 6000)
    const fits = diff.length <= room && (room -= diff.length, true)
    return { path: f.path, status: f.status, by: st.ask.files.get(f.path)!.prompts,
      summary: ov?.files.find((x) => x.path === f.path)?.summary, diff: fits ? diff : undefined }
  })
  try {
    const { data } = await runAgent<ScopeAnswer>({
      priority: 'background', tier: 'fast', cwd: st.ref.repo, schema: SCOPE_SCHEMA,
      prompt: prompts.scopePrompt({ prompts: promptList(st).trim(), files }),
    })
    db.cacheSet(scopeKey(st), { files: data.files.filter((x) => st.ask.files.has(x.path)) } satisfies ScopeAnswer)
    st.scopeStatus = 'done'
  } catch (e) {
    st.scopeStatus = 'error'
    st.scopeError = (e as Error).message
    console.error('[scope]', e)
  }
}

/** The background AI passes. Notes come second: the overview decides which files are important. */
export async function runPasses(st: State) {
  // The prompts are part of the intent the overview and notes are written from.
  await st.askReady
  await runOverview(st)
  await runNotes(st)
  await runScope(st)
}

async function runOverview(st: State) {
  if (db.cacheGet(`overview:${st.key}`)) return
  const call = { priority: 'background', tier: 'fast', cwd: st.ref.repo } as const
  try {
    if (needsGroups(st)) {
      const { data } = await runAgent<GroupsAnswer>({
        ...call, schema: GROUPS_SCHEMA, prompt: prompts.groupsPrompt({ groups: groupsOf(st).map(describeGroup).join('\n\n') }),
      })
      saveGroups(st, data)
    }
    const { files, large } = reading(st)
    const leftOut = leftOutLines(st)
    if (large) {
      const { data } = await runAgent<Overview>({
        ...call, schema: OUTLINE_SCHEMA, prompt: prompts.outlinePrompt({ intent: intent(st), outlines: outlined(st).text, leftOut }),
      })
      saveOverview(st, data)
    } else {
      const { data } = await runAgent<Overview>({
        ...call, schema: OVERVIEW_SCHEMA, prompt: prompts.overviewPrompt({ intent: intent(st), files, diff: fullDiff(st), leftOut }),
      })
      saveOverview(st, data)
    }
    st.aiStatus = 'done'
  } catch (e) {
    st.aiStatus = 'error'
    st.aiError = (e as Error).message
    console.error('[overview]', e)
  }
}

/** One AI call that explains the edits in the important files. */
export async function runNotes(st: State) {
  if (db.cacheGet(notedKey(st.key))) return void (st.notesStatus = 'done')
  if (st.aiStatus === 'error') {
    st.notesStatus = 'error'
    st.notesError = st.aiError
    return
  }
  if (reading(st).large) return runCloseRead(st)
  let room = MAX_DIFF
  const diffs = getReview(st.key, st).files
    .filter((f) => f.class === 'important' && f.blockCount > 0 && !f.notes)
    .sort((a, b) => Number(!!b.aiReason) - Number(!!a.aiReason))
    .map((f) => ({ path: f.path, diff: numberBlocks(st.diffs.get(f.path) ?? '') }))
    .filter((d) => d.diff.length <= room && (room -= d.diff.length, true))
  try {
    if (diffs.length) {
      const { data } = await runAgent<NotesAnswer>({
        priority: 'background', tier: 'fast', cwd: st.ref.repo, schema: NOTES_SCHEMA,
        prompt: prompts.notesPrompt({ intent: intent(st), diffs }),
      })
      saveNotes(st, data, diffs.map((d) => d.path))
    }
    db.cacheSet(notedKey(st.key), true)
    st.notesStatus = 'done'
    st.notesError = undefined
  } catch (e) {
    st.notesStatus = 'error'
    st.notesError = (e as Error).message
    console.error('[notes]', e)
  }
}

/** Large change: read the important files in full, up to a limit, and explain them. */
async function runCloseRead(st: State) {
  const important = new Set(getReview(st.key, st).files.filter((f) => f.class === 'important').map((f) => f.path))
  const files = closeReads(st, (p) => important.has(p))
  try {
    if (files.length) {
      const { data } = await runAgent<CloseAnswer>({
        priority: 'background', tier: 'fast', cwd: st.ref.repo, schema: CLOSE_SCHEMA, prompt: prompts.closePrompt({ intent: intent(st), files }),
      })
      saveClose(st, data, files.map((f) => f.path))
    }
    saveFull(st, files.map((f) => f.path))
    db.cacheSet(notedKey(st.key), true)
    st.notesStatus = 'done'
    st.notesError = undefined
  } catch (e) {
    st.notesStatus = 'error'
    st.notesError = (e as Error).message
    console.error('[notes]', e)
  }
}

export function retryAi(key: string) {
  const st = state(key)
  if (st.aiStatus === 'error') {
    st.aiStatus = st.notesStatus = 'pending'
    st.settled = runPasses(st)
  } else if (st.notesStatus === 'error') {
    st.notesStatus = 'pending'
    st.settled = runNotes(st).then(() => runScope(st))
  } else if (st.scopeStatus === 'error') {
    st.scopeStatus = 'pending'
    st.settled = runScope(st)
  }
  return getReview(key)
}
