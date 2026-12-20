// A review: diff → classify → AI overview → notes on the important edits → ask / explain.
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { execFileSync } from 'node:child_process'
import * as git from './git.ts'
import * as db from './store.ts'
import { classify, parseConfig, type ImportanceConfig } from './classify.ts'
import { blockId, blocksHash, checkNotes, checkPoints, numberBlocks, parseBlocks, type CodeBlock, type RawNote } from './blocks.ts'
import { languageOf, SymbolIndex, type Def } from './symbols.ts'
import { runAgent, aiBackend, hasCli, AiOffError, ENABLE_AI } from './agent.ts'
import { handoffDir, worktreesDir } from './paths.ts'
import * as chat from './chat.ts'
import { attribute, readSessions, repoCheck, sessionsOff, type Attribution } from './sessions.ts'
import type { NotesAnswer, Overview } from './chat.ts'
import type {
  AskTarget, AskThread, ChatPrompt, ChangedFile, FileAsk, FileNotes, FileView, Review, ReviewRef,
} from '../shared/types.ts'

interface State {
  key: string
  ref: ReviewRef
  baseSha: string
  headSha: string
  commits: Review['commits']
  files: Omit<ChangedFile, 'class' | 'classSource' | 'reviewed' | 'summary' | 'aiReason' | 'blockCount'>[]
  cfg: ImportanceConfig
  index: SymbolIndex
  /** Each file's part of the diff, without generated files. */
  diffs: Map<string, string>
  /** The change blocks of each edited (modified or renamed) file. */
  blocks: Map<string, CodeBlock[]>
  aiStatus: Review['aiStatus']
  aiError?: string
  notesStatus: Review['notesStatus']
  notesError?: string
  /** What the developer asked their coding agent, and which prompt wrote which change. Empty until askStatus is done. */
  ask: Attribution
  /** 'pending' while the session logs are read in the background. */
  askStatus: Review['askStatus']
  askReady: Promise<void>
  scopeStatus: Review['scopeStatus']
  scopeError?: string
  /** Settles when the background AI passes finish (used by the static export). */
  settled: Promise<unknown>
}

const states = new Map<string, State>()
const hash = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 16)
/** An error the API answers with this HTTP status. */
const httpError = (status: number, message: string) => Object.assign(new Error(message), { status })
const MAX_DIFF = 150_000

// JSON schemas for structured AI output: every listed field is required.
const STR = { type: 'string' }
const object = (properties: Record<string, object>) => ({ type: 'object', required: Object.keys(properties), properties })
const listOf = (name: string, item: object) => object({ [name]: { type: 'array', items: item } })
const BOOL = { type: 'boolean' }
const LIST = { type: 'array', items: STR }
const EXPLAINED = { title: STR, text: STR, evidence: STR, unsure: BOOL }
const OVERVIEW_SCHEMA = object({
  overall: STR, boringSummary: STR,
  files: { type: 'array', items: object({ path: STR, summary: STR, risky: BOOL, reason: STR, why: STR,
    points: { type: 'array', items: object(EXPLAINED) } }) },
})
const SCOPE_SCHEMA = listOf('files', object({ path: STR, asked: BOOL, reason: STR }))
const NOTES_SCHEMA = object({
  notes: { type: 'array', items: object({ file: STR, blocks: LIST, ...EXPLAINED }) },
  skipped: { type: 'array', items: object({ file: STR, blocks: LIST }) },
})

export async function openReview(ref: ReviewRef): Promise<Review> {
  const repo = resolve(ref.repo)
  if (!existsSync(resolve(repo, '.git')) && !existsSync(resolve(repo, 'HEAD'))) throw new Error(`not a git repo: ${repo}`)
  const headSha = await git.resolveSha(repo, ref.head)
  const baseSha = await git.mergeBase(repo, await git.resolveSha(repo, ref.base), headSha)
  const key = hash(`${repo}|${baseSha}|${headSha}`)
  const full = { ...ref, repo }
  db.saveRef(key, full)
  if (!states.has(key)) {
    let p = building.get(key)
    if (!p) building.set(key, (p = build(key, full, baseSha, headSha).finally(() => building.delete(key))))
    states.set(key, await p)
  }
  state(key).ref = full // a PR's title or description may have changed
  if (aiBackend() === 'chat') {
    // The task file carries the prompts, and the chat agent reads it as soon as the link is printed.
    await state(key).askReady
    writeChatTask(state(key))
  }
  return getReview(key)
}

const building = new Map<string, Promise<State>>()

/** Re-open a review from its saved ref when this process hasn't loaded it yet (e.g. after a restart). */
export async function ensureOpen(key: string) {
  if (states.has(key)) return
  const ref = db.getRef(key)
  if (!ref) return
  try {
    await openReview(ref)
  } catch (e) {
    throw httpError(410, `can't reopen this review: ${(e as Error).message}`)
  }
}

/** Wait for the background AI passes of a review (overview, notes). */
export async function settled(key: string) {
  await state(key).settled
}

async function build(key: string, ref: ReviewRef, baseSha: string, headSha: string): Promise<State> {
  const repo = ref.repo
  const [names, commits, cfgText, tree] = await Promise.all([
    git.changedFiles(repo, baseSha, headSha),
    git.commits(repo, baseSha, headSha),
    git.fileAt(repo, headSha, 'factory.yaml'),
    git.listTree(repo, headSha),
  ])
  // Generated files (bundles, build output) stay out of the AI's diff, the notes and the symbol index.
  const generated = await git.generatedPaths(repo, headSha, [...new Set([...tree, ...names.map((n) => n.path)])])
  const diffs = splitDiff(await git.unifiedDiff(repo, baseSha, headSha, names.filter((n) => generated.has(n.path)).map((n) => n.path)), names.map((n) => n.path))
  const index = new SymbolIndex()
  const codeFiles = tree.filter((p) => languageOf(p) !== 'text' && !p.includes('node_modules/') && !generated.has(p)).slice(0, 4000)
  for (const [p, c] of await git.readMany(repo, headSha, codeFiles)) index.add(p, c)

  const cfg = parseConfig(cfgText)
  const files: State['files'] = []
  const blocks = new Map<string, CodeBlock[]>()
  for (const n of names) {
    const gen = generated.has(n.path)
    const { addedLines, removed } = await git.lineChanges(repo, baseSha, headSha, n.path, n.oldPath, gen)
    const deletions = removed.reduce((s, b) => s + b.lines.length, 0)
    const rule = classify(n.path, cfg)
    files.push({ path: n.path, oldPath: n.oldPath, status: n.status, language: languageOf(n.path),
      additions: addedLines.length, deletions, ruleClass: gen ? 'boring' : rule.class, ...(gen ? { generated: true } : {}) })
    if (!gen && (n.status === 'modified' || n.status === 'renamed')) blocks.set(n.path, parseBlocks(diffs.get(n.path) ?? ''))
  }
  // Chat mode: 'waiting' until the chat agent's answer is loaded (see loadChatAnswer).
  const initial = hasCli() ? 'pending' : aiBackend() === 'chat' ? 'waiting' : 'off'
  const st: State = { key, ref, baseSha, headSha, commits, files, cfg, index, diffs, blocks,
    ask: { prompts: [], files: new Map() }, askStatus: sessionsOff() ? 'off' : 'pending', askReady: Promise.resolve(),
    aiStatus: initial, notesStatus: initial, scopeStatus: 'off', settled: Promise.resolve() }
  // The session logs can be large: read them in the background, so the page opens right away.
  st.askReady = findAsk(repo, baseSha, headSha, files, blocks, diffs).then((ask) => {
    st.ask = ask
    st.askStatus = 'done'
    st.scopeStatus = ask.prompts.length ? initial : 'off'
  })
  st.settled = hasCli() ? runPasses(st) : st.askReady
  if (initial === 'waiting' && db.cacheGet(notedKey(key))) st.notesStatus = 'done'
  return st
}

/** The agent sessions on this machine that wrote part of the change, matched line by line. Never fails the review. */
async function findAsk(repo: string, baseSha: string, headSha: string, files: State['files'], blocks: Map<string, CodeBlock[]>,
  diffs: Map<string, string>): Promise<Attribution> {
  const none: Attribution = { prompts: [], files: new Map() }
  if (sessionsOff()) return none
  try {
    const diffFiles = files.filter((f) => !f.generated).map((f) => ({
      path: f.path, status: f.status,
      // A new or deleted file is one change.
      blocks: blocks.get(f.path) ?? [parseBlocks(diffs.get(f.path) ?? '').reduce((all, b) => ({ ...all, added: [...all.added, ...b.added], removed: [...all.removed, ...b.removed] }),
        { id: 'B1', added: [] as string[], removed: [] as string[] })],
    }))
    if (!diffFiles.length) return none
    // Sessions from a day before the change's base commit on: older ones can't have written it.
    const since = (await git.commitTime(repo, baseSha)) - 24 * 3600_000
    const sessions = await readSessions({ repo, since, names: diffFiles.map((f) => f.path), check: repoCheck(repo, headSha) })
    return attribute(sessions, repo, diffFiles)
  } catch (e) {
    console.error('[sessions]', e)
    return none
  }
}

/** The diff of each file in `paths`. */
function splitDiff(diff: string, paths: string[]): Map<string, string> {
  const out = new Map<string, string>()
  for (const part of diff.split(/^(?=diff --git )/m)) {
    const head = part.slice(0, part.indexOf('\n'))
    // The longest match: "b/x.ts" also ends "diff --git a/lib b/x.ts b/lib b/x.ts".
    const path = paths.filter((p) => head.endsWith(` b/${p}`) || head.endsWith(` "b/${p}"`)).sort((a, b) => b.length - a.length)[0]
    if (path) out.set(path, part.trimEnd())
  }
  return out
}

/** The whole diff, as the AI gets it. */
const fullDiff = (st: State) => [...st.diffs.values()].join('\n')

function state(key: string): State {
  const st = states.get(key)
  if (!st) throw httpError(404, 'review not open (server restarted?) — open it again')
  return st
}

/** `st`: for the passes, which start before the review is registered. */
export function getReview(key: string, st = state(key)): Review {
  const ov = db.cacheGet<Overview>(`overview:${key}`)
  const fs = db.fileStates(key)
  const scope = db.cacheGet<ScopeAnswer>(scopeKey(st))
  const files: ChangedFile[] = st.files.map((f) => {
    const ai = ov?.files.find((x) => x.path === f.path)
    let cls = f.ruleClass
    let source: ChangedFile['classSource'] = f.generated ? 'generated' : classify(f.path, st.cfg).source
    if (ai?.risky && st.cfg.aiFlags && cls === 'boring' && !f.generated) {
      cls = 'important'
      source = 'ai'
    }
    const s = fs.get(f.path)
    if (s?.override && s.override !== cls) {
      cls = s.override
      source = 'human'
    }
    return { ...f, class: cls, classSource: source, aiReason: ai?.risky && !f.generated ? ai.reason : undefined,
      summary: ai?.summary, why: ai?.why || db.cacheGet<string>(whyKey(key, f.path)),
      notes: fileNotes(st, f.path), blockCount: st.blocks.get(f.path)?.length ?? 0, reviewed: s?.reviewed ?? false,
      ask: fileAsk(st, f.path, scope) }
  })
  return {
    key, ref: st.ref, baseSha: st.baseSha, headSha: st.headSha, commits: st.commits, files,
    overview: ov ? { overall: ov.overall, boringSummary: ov.boringSummary } : undefined,
    prompts: st.ask.prompts,
    askStatus: st.askStatus,
    scopeStatus: scope ? 'done' : st.scopeStatus,
    aiStatus: ov ? 'done' : st.aiStatus, aiError: st.aiError, notesStatus: st.notesStatus, notesError: st.notesError,
    ai: {
      backend: aiBackend(),
      enable: aiBackend() === 'none' ? ENABLE_AI : undefined,
      task: aiBackend() === 'chat' && (!ov || st.notesStatus !== 'done') ? chatFiles(key).task : undefined,
    },
  }
}

/** What the change is for, as its author says: commit messages, the PR's text, and what they asked their agent. */
function intent(st: State): string {
  const commits = st.commits.map((c) => `- ${c.subject}${c.body ? `\n  ${c.body.replace(/\n/g, '\n  ')}` : ''}`).join('\n') || '(no commit messages)'
  const { title, body } = st.ref
  return `Commit messages:\n${commits}${title ? `\n\nPR title: ${title}` : ''}${body ? `\n\nPR description:\n${body.replace(/^/gm, '> ')}` : ''}${promptList(st)}`
}

/** The prompts that wrote part of the change, for the AI. */
function promptList(st: State): string {
  const asked = st.ask.prompts.filter((p) => p.files > 0)
  if (!asked.length) return ''
  return `\n\nWhat the developer asked their coding agent, in order (from its session log; the strongest sign of intent):\n${
    asked.map((p) => `${p.id}: ${p.text.slice(0, 1500).replace(/\n/g, '\n    ')}`).join('\n')}`
}

interface ScopeAnswer { files: { path: string; asked: boolean; reason: string }[] }
/** Cache key of the scope check: changes with the prompts and the diff. */
const scopeKey = (st: State) => `scope:${st.key}:${hash(JSON.stringify(st.ask.prompts.map((p) => p.text)))}`

/** A file's link to the prompts, with the AI's scope check when it ran. */
function fileAsk(st: State, path: string, scope?: ScopeAnswer): FileAsk | undefined {
  const a = st.ask.files.get(path)
  if (!a) return undefined
  const s = scope?.files.find((x) => x.path === path)
  return s ? { ...a, scope: { asked: s.asked, reason: s.reason } } : a
}

/** One AI call: does each file's change do what the prompts asked, or something nobody asked for? */
async function runScope(st: State) {
  if (st.scopeStatus === 'off') return
  if (db.cacheGet(scopeKey(st))) return void (st.scopeStatus = 'done')
  const ov = db.cacheGet<Overview>(`overview:${st.key}`)
  let room = 80_000
  const files = st.files.filter((f) => !f.generated && st.ask.files.has(f.path)).map((f) => {
    const diff = (st.diffs.get(f.path) ?? '').slice(0, 6000)
    const fits = diff.length <= room && (room -= diff.length, true)
    return { path: f.path, status: f.status, by: st.ask.files.get(f.path)!.prompts,
      summary: ov?.files.find((x) => x.path === f.path)?.summary, diff: fits ? diff : undefined }
  })
  try {
    const { data } = await runAgent<ScopeAnswer>({
      priority: 'background', tier: 'fast', cwd: st.ref.repo, schema: SCOPE_SCHEMA,
      prompt: chat.scopePrompt({ prompts: promptList(st).trim(), files }),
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
async function runPasses(st: State) {
  // The prompts are part of the intent the overview and notes are written from.
  await st.askReady
  await runOverview(st)
  await runNotes(st)
  await runScope(st)
}

async function runOverview(st: State) {
  if (db.cacheGet(`overview:${st.key}`)) return
  try {
    const { data } = await runAgent<Overview>({
      priority: 'background',
      tier: 'fast',
      cwd: st.ref.repo,
      prompt: chat.overviewPrompt({ intent: intent(st), files: st.files, diff: fullDiff(st).slice(0, MAX_DIFF) }),
      schema: OVERVIEW_SCHEMA,
    })
    saveOverview(st, data)
    st.aiStatus = 'done'
  } catch (e) {
    st.aiStatus = 'error'
    st.aiError = (e as Error).message
    console.error('[overview]', e)
  }
}

/** Set once a review's notes pass ran, so what the AI left out isn't asked again on every start. */
const notedKey = (key: string) => `noted:${key}`

/** Cache key of a file's notes: changes when its edits do, so a new commit only re-explains files it touched. */
function notesKey(st: State, path: string): string {
  const blocks = st.blocks.get(path)
  return blocks ? `notes:${path}:${blocksHash(blocks)}` : `points:${path}:${hash(st.diffs.get(path) ?? '')}`
}

interface SavedNotes { notes: RawNote[]; skipped: string[] }

/** A file's notes (or, for a new file, its key behaviors), checked against the code. */
function fileNotes(st: State, path: string): FileNotes | undefined {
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
function saveNotes(st: State, answer: NotesAnswer, paths: string[]): number {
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

function saveOverview(st: State, ov: Overview) {
  db.cacheSet(`overview:${st.key}`, ov)
  for (const f of ov.files) {
    if (f.points?.length && st.files.some((x) => x.path === f.path && x.status === 'added' && !x.generated))
      db.cacheSet(notesKey(st, f.path), { notes: f.points, skipped: [] } satisfies SavedNotes)
  }
}

/** One AI call that explains the edits in the important files. */
async function runNotes(st: State) {
  if (db.cacheGet(notedKey(st.key))) return void (st.notesStatus = 'done')
  if (st.aiStatus === 'error') {
    st.notesStatus = 'error'
    st.notesError = st.aiError
    return
  }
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
        prompt: chat.notesPrompt({ intent: intent(st), diffs }),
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

function chatFiles(key: string) {
  const dir = join(handoffDir, key)
  return { dir, task: join(dir, 'task.md'), answer: join(dir, 'answer.json') }
}

/** The command that loads the chat agent's answer: this same build of pr-xray. */
function loadCommand(key: string) {
  return `node ${JSON.stringify(process.argv[1] ?? 'pr-xray.mjs')} load ${key}`
}

/** Chat mode: write the task for the chat agent (summaries, importance, notes), unless it's all done. */
function writeChatTask(st: State) {
  if (db.cacheGet(`overview:${st.key}`) && st.notesStatus === 'done') return
  const f = chatFiles(st.key)
  const diff = [...st.diffs].map(([path, d]) => (st.blocks.has(path) ? numberBlocks(d) : d)).join('\n')
  mkdirSync(f.dir, { recursive: true })
  writeFileSync(f.task, chat.taskMarkdown({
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
  if (!states.has(key)) throw httpError(404, `no review with key ${key}. Start the review first, then load the answer.`)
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
  let answer: ReturnType<typeof chat.validateAnswer>
  try {
    answer = chat.validateAnswer(text, { files: st.files.map((x) => x.path), edited, scope: scopeFiles(st).map((x) => x.path) })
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

export async function fileView(key: string, path: string): Promise<FileView> {
  const st = state(key)
  const f = st.files.find((x) => x.path === path) ??
    (st.index.files.has(path) ? { path, status: 'unchanged' as const, language: languageOf(path) } : undefined)
  if (!f) throw httpError(404, `file not found at head: ${path}`)
  if (f.status === 'deleted') {
    const old = (await git.fileAt(st.ref.repo, st.baseSha, path)) ?? ''
    return { path, language: f.language, content: '', addedLines: [], removed: [{ beforeLine: 1, lines: old.split('\n') }], blocks: [] }
  }
  const content = st.index.files.get(path) ?? (await git.fileAt(st.ref.repo, st.headSha, path)) ?? ''
  const { addedLines, removed } = f.status === 'unchanged'
    ? { addedLines: [], removed: [] }
    : await git.lineChanges(st.ref.repo, st.baseSha, st.headSha, path, 'oldPath' in f ? f.oldPath : undefined, 'generated' in f && !!f.generated)
  const blocks = (st.blocks.get(path) ?? []).map(({ id, startLine, endLine }) => ({ id, startLine, endLine }))
  return { path, language: f.language, content, addedLines, removed, blocks }
}

/** Worktrees this process created: removed again on exit. */
const created = new Map<string, string>() // dir → repo

/** Read-only checkout of the head commit (in the cache dir) so agents with file tools see the right code. */
function worktree(st: State): string {
  const dir = join(worktreesDir, `${hash(st.ref.repo).slice(0, 8)}-${st.headSha.slice(0, 12)}`)
  if (!existsSync(dir)) {
    mkdirSync(worktreesDir, { recursive: true })
    execFileSync('git', ['-C', st.ref.repo, 'worktree', 'add', '--detach', dir, st.headSha], { stdio: 'ignore' })
  }
  if (!created.has(dir)) created.set(dir, st.ref.repo)
  return dir
}

/** Remove the git worktrees this process created (on SIGINT/SIGTERM/exit). Synchronous on purpose. */
export function cleanupWorktrees() {
  for (const [dir, repo] of created) {
    try {
      execFileSync('git', ['-C', repo, 'worktree', 'remove', '--force', dir], { stdio: 'ignore' })
    } catch {
      rmSync(dir, { recursive: true, force: true })
      try { execFileSync('git', ['-C', repo, 'worktree', 'prune'], { stdio: 'ignore' }) } catch { /* repo gone */ }
    }
  }
  created.clear()
}

function requireAi() {
  if (!hasCli()) throw new AiOffError(ENABLE_AI)
}

function requireChat() {
  if (aiBackend() !== 'chat') throw httpError(400, 'prompts to paste are only for chat mode (no AI CLI)')
}

/** Chat mode: the answer the user pasted from their own AI chat. */
function pastedAnswer(answer: string): string {
  requireChat()
  const text = answer.trim()
  if (!text) throw httpError(400, 'paste the answer first')
  return text
}

/** The full checkout of the change for a chat to read, when one can be made. */
function checkoutFor(st: State): string | undefined {
  try { return worktree(st) } catch { return undefined }
}

const fileDiff = (st: State, path: string): string => st.diffs.get(path) ?? ''

export function listThreads(key: string): AskThread[] {
  state(key)
  return db.threads(key)
}

const bullets = (defs: Def[]) => defs.map((c) => `- ${c.file}:${c.startLine} ${c.name}`).join('\n') || '(none found)'

/** A function (or other definition) with who calls it and what it calls. */
function codeOf(st: State, d: Def): string {
  return `Code of ${d.name} (${d.file}:${d.startLine}-${d.endLine}):
\`\`\`
${st.index.body(d).slice(0, 12000)}
\`\`\`

Callers:
${bullets(st.index.callers(d.name))}

Callees:
${bullets(st.index.callees(d))}`
}

/** What a question is about, in words, and the code and explanations that go with it. */
function askAbout(st: State, t: AskTarget): { subject: string; context: string } {
  const parts = [`Intent of the change:\n${intent(st)}`]
  let subject = `the file ${t.file}`
  const blocks = (st.blocks.get(t.file) ?? []).filter((b) => t.blocks?.includes(b.id))
  if (blocks.length) {
    const at = blocks.map((b) => (b.endLine < b.startLine ? `before line ${b.startLine}` : `lines ${b.startLine}-${b.endLine}`)).join(', ')
    const note = fileNotes(st, t.file)?.notes.find((n) => n.blocks.some((id) => t.blocks!.includes(id)))
    subject = `one change in ${t.file} (${at})${note ? `: "${note.title}"` : ''}`
    parts.push(`The change:\n${blocks.map((b) => [...b.removed.map((l) => `-${l}`), ...b.added.map((l) => `+${l}`)].join('\n')).join('\n…\n').slice(0, 12000)}`)
    if (note) parts.push(`What the reviewer was told about it: ${note.text}`)
    // The smallest function around each block.
    const defs = [...st.index.byName.values()].flat().filter((d) => d.file === t.file)
    const around = blocks.map((b) => defs.filter((d) => d.startLine <= b.startLine && d.endLine >= b.startLine)
      .sort((x, y) => (x.endLine - x.startLine) - (y.endLine - y.startLine))[0])
    for (const d of [...new Set(around)].filter(Boolean).slice(0, 3)) parts.push(codeOf(st, d))
  } else if (t.symbol) {
    const d = st.index.find(t.symbol, t.file)
    subject = `\`${t.symbol}\` in ${t.file}`
    if (d) parts.push(codeOf(st, d))
  } else {
    const why = getReview(st.key).files.find((f) => f.path === t.file)?.why
    if (why) parts.push(`What the reviewer was told about it: ${why}`)
  }
  const diff = fileDiff(st, t.file).slice(0, 20000)
  parts.push(diff ? `Diff of this file:\n${diff}` : `This file isn't in the diff. Its code:\n${(st.index.files.get(t.file) ?? '(not text)').slice(0, 20000)}`)
  return { subject, context: parts.join('\n\n') }
}

interface Question extends AskTarget { threadId?: number; question: string }

/** Chat mode: the prompt to paste into the user's own AI chat for a question. */
export function askPrompt(key: string, input: Question): ChatPrompt {
  const st = state(key)
  requireChat()
  const t = input.threadId ? db.thread(input.threadId) : undefined
  return { prompt: chat.askPrompt({
    ...askAbout(st, input), question: input.question,
    forChat: { sha: st.headSha, checkout: checkoutFor(st), earlier: t?.messages ?? [] },
  }) }
}

export async function ask(key: string, input: Question & { answer?: string }): Promise<AskThread> {
  const st = state(key)
  // Chat mode: the user pasted the answer their own AI chat gave; keep the pair as a note.
  if (typeof input.answer === 'string') {
    const answer = pastedAnswer(input.answer)
    const id = input.threadId ?? db.createThread(key, input)
    const at = new Date().toISOString()
    db.saveThread(id, [...db.thread(id)!.messages, { role: 'user', text: input.question, at }, { role: 'assistant', text: answer, at }])
    return db.publicThreadById(id)
  }
  requireAi()
  const id = input.threadId ?? db.createThread(key, input)
  const t = db.thread(id)!
  const messages = [...t.messages, { role: 'user' as const, text: input.question, at: new Date().toISOString() }]
  db.saveThread(id, messages)

  // A follow-up resumes the session, which already has the context.
  const prompt = t.sessionId ? input.question
    : chat.askPrompt({ ...askAbout(st, input), question: input.question })
  try {
    const r = await runAgent({
      priority: 'interactive', tier: 'smart', cwd: worktree(st), readFiles: true, persist: true,
      resume: t.sessionId,
      systemPrompt: 'You answer a code reviewer. Be brief and concrete: plain words, short paragraphs or bullets, cite file:line. You can read the repo (it is checked out at the change). Never edit files.',
      prompt,
    })
    messages.push({ role: 'assistant', text: r.text, at: new Date().toISOString() })
    db.saveThread(id, messages, r.sessionId)
  } catch (e) {
    messages.push({ role: 'assistant', text: `⚠ ${(e as Error).message}`, at: new Date().toISOString() })
    db.saveThread(id, messages)
  }
  return db.publicThreadById(id)
}

const whyKey = (key: string, path: string) => `why:${key}:${path}`

function whyInput(st: State, path: string) {
  const f = st.files.find((x) => x.path === path)
  if (!f) throw httpError(404, `not a changed file: ${path}`)
  return { path, status: f.status, intent: intent(st), changedFiles: st.files.map((x) => x.path), fileDiff: fileDiff(st, path).slice(0, 30000) }
}

/** Why the change needed this file. From the overview pass when it has one; else asked now (AI CLI), or
 *  saved from the answer the user pasted (chat mode). */
export async function why(key: string, path: string, answer?: string): Promise<{ why: string }> {
  const st = state(key)
  const input = whyInput(st, path)
  if (typeof answer === 'string') {
    const text = pastedAnswer(answer)
    db.cacheSet(whyKey(key, path), text)
    return { why: text }
  }
  const known = getReview(key).files.find((f) => f.path === path)?.why
  if (known) return { why: known }
  requireAi()
  const r = await runAgent({ priority: 'interactive', tier: 'fast', cwd: st.ref.repo, prompt: chat.whyPrompt(input) })
  const text = r.text.trim()
  if (!text) throw new Error('the AI returned an empty answer. Try again.')
  db.cacheSet(whyKey(key, path), text)
  return { why: text }
}

/** Chat mode: the prompt to paste into the user's own AI chat to ask why a file changed. */
export function whyPrompt(key: string, path: string): ChatPrompt {
  const st = state(key)
  requireChat()
  return { prompt: chat.whyPrompt({ ...whyInput(st, path), forChat: { sha: st.headSha, checkout: checkoutFor(st) } }) }
}

function notesInput(st: State, path: string) {
  const f = st.files.find((x) => x.path === path)
  const isNew = f?.status === 'added'
  if (!f || f.generated || !(isNew || st.blocks.get(path)?.length)) throw httpError(404, `nothing to explain in ${path}`)
  const diff = fileDiff(st, path)
  return { intent: intent(st), isNew, diffs: [{ path, diff: (isNew ? diff : numberBlocks(diff)).slice(0, MAX_DIFF) }] }
}

/** Explain one file's edits (or a new file's key behaviors) on request: asked now (AI CLI), or saved from the
 *  answer the user pasted (chat mode). */
export async function explain(key: string, path: string, answer?: string): Promise<{ notes: FileNotes }> {
  const st = state(key)
  const input = notesInput(st, path)
  let found: NotesAnswer
  if (typeof answer === 'string') found = chat.parseNotesAnswer(pastedAnswer(answer))
  else {
    requireAi()
    found = (await runAgent<NotesAnswer>({
      priority: 'interactive', tier: 'fast', cwd: st.ref.repo, schema: NOTES_SCHEMA, prompt: chat.notesPrompt(input),
    })).data
  }
  // Only one file was asked about, so a path the AI misspelled can't mean another one.
  for (const x of [...found.notes, ...found.skipped]) x.file = path
  if (!saveNotes(st, found, [path]) && !input.isNew && !found.skipped.length) throw new Error('the AI returned no explanation. Try again.')
  if (input.isNew && !found.notes.length) db.cacheSet(notesKey(st, path), { notes: [], skipped: [] } satisfies SavedNotes)
  return { notes: fileNotes(st, path)! }
}

/** Chat mode: the prompt to paste into the user's own AI chat to explain a file's edits. */
export function explainPrompt(key: string, path: string): ChatPrompt {
  const st = state(key)
  requireChat()
  return { prompt: chat.notesPrompt({ ...notesInput(st, path), forChat: { sha: st.headSha, checkout: checkoutFor(st) } }) }
}

export function setFile(key: string, path: string, patch: { override?: 'important' | 'boring' | null; reviewed?: boolean }) {
  state(key)
  db.setFileState(key, path, patch)
  return getReview(key)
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
