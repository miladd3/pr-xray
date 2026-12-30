// A review: diff → classify → AI overview → notes on the important edits → ask / explain.
// This file opens and builds a review and puts together what the page shows (getReview).
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import * as git from '../git/git.ts'
import * as db from '../store/store.ts'
import { classify, parseConfig, type ImportanceConfig } from '../diff/classify.ts'
import { parseBlocks, type CodeBlock } from '../diff/blocks.ts'
import { languageOf, SymbolIndex } from '../diff/symbols.ts'
import { isBinaryDiff, isLockFile, LEFT_OUT, type FileGroup } from '../diff/triage.ts'
import { aiBackend, hasCli, AiOffError, ENABLE_AI } from '../ai/runner.ts'
import type { Overview } from '../ai/schemas.ts'
import { attribute, readSessions, repoCheck, sessionsOff, type Attribution } from '../sessions/index.ts'
import { fileAsk, fileNotes, notedKey, scopeKey, whyKey, type ScopeAnswer } from './cache.ts'
import { runPasses } from './passes.ts'
import { leftOut, looks, reading } from './reading.ts'
import { chatFiles, writeChatTask } from '../legacy-handoff/task.ts'
import type { AskThread, ChangedFile, LeftOut, Review, ReviewRef } from '../shared/types.ts'

export interface State {
  key: string
  ref: ReviewRef
  baseSha: string
  headSha: string
  commits: Review['commits']
  files: Omit<ChangedFile, 'class' | 'classSource' | 'reviewed' | 'summary' | 'aiReason' | 'blockCount' | 'look'>[]
  cfg: ImportanceConfig
  index: SymbolIndex
  /** Each file's part of the diff, without generated files. */
  diffs: Map<string, string>
  /** The change blocks of each edited (modified or renamed) file. */
  blocks: Map<string, CodeBlock[]>
  /** Alike files the AI may skip together (reading.ts fills it when first needed). */
  groups?: FileGroup[]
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
/** This process has the review loaded. */
export const isOpen = (key: string) => states.has(key)

export const hash = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 16)

/** An error the API answers with this HTTP status. */
export const httpError = (status: number, message: string) => Object.assign(new Error(message), { status })

/** Most of a diff one prompt gets. A larger change is read in steps (reading.ts). */
export const MAX_DIFF = 150_000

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
  const binary = await binaryPaths(repo, headSha, names, diffs)
  const files: State['files'] = []
  const blocks = new Map<string, CodeBlock[]>()
  const changes = await git.mapFew(names, async (n) => (binary.has(n.path) ? { addedLines: [], removed: [] }
    : git.lineChanges(repo, baseSha, headSha, n.path, n.oldPath, generated.has(n.path))))
  for (const [i, n] of names.entries()) {
    const gen = generated.has(n.path)
    const { addedLines, removed } = changes[i]
    const deletions = removed.reduce((s, b) => s + b.lines.length, 0)
    const rule = classify(n.path, cfg)
    // A lock file stays readable when the repo's rules call it important.
    const kind = gen ? 'generated' : binary.has(n.path) ? 'binary' : isLockFile(n.path) && rule.class !== 'important' ? 'lock' : undefined
    const out: LeftOut | undefined = kind && LEFT_OUT[kind](n.path)
    files.push({ path: n.path, oldPath: n.oldPath, status: n.status, language: languageOf(n.path),
      additions: addedLines.length, deletions, ruleClass: gen ? 'boring' : rule.class, ...(gen ? { generated: true } : {}), ...(out ? { leftOut: out } : {}) })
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

/** Changed files git has no text for. Text that `.gitattributes` only hides from diffs (`-diff`) isn't one. */
async function binaryPaths(repo: string, headSha: string, names: git.NameStatus[], diffs: Map<string, string>): Promise<Set<string>> {
  const found = new Set(names.filter((n) => isBinaryDiff(diffs.get(n.path) ?? '')).map((n) => n.path))
  for (const p of await git.hiddenFromDiff(repo, headSha, [...found])) {
    const text = await git.fileAt(repo, headSha, p)
    if (text !== null && !text.slice(0, 8000).includes('\0')) found.delete(p)
  }
  return found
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

/** The whole diff, as the AI gets it: without the files left out. */
export const fullDiff = (st: State) => reading(st).files.map((f) => st.diffs.get(f.path)).filter(Boolean).join('\n')

export const fileDiff = (st: State, path: string): string => st.diffs.get(path) ?? ''

export function state(key: string): State {
  const st = states.get(key)
  if (!st) throw httpError(404, 'review not open (server restarted?) — open it again')
  return st
}

/** `st`: for the passes, which start before the review is registered. */
export function getReview(key: string, st = state(key)): Review {
  const ov = db.cacheGet<Overview>(`overview:${key}`)
  const fs = db.fileStates(key)
  const scope = db.cacheGet<ScopeAnswer>(scopeKey(st))
  const out = leftOut(st)
  const look = looks(st)
  const files: ChangedFile[] = st.files.map((f) => {
    const skip = out.get(f.path)
    const ai = ov?.files.find((x) => x.path === f.path)
    let cls = f.ruleClass
    let source: ChangedFile['classSource'] = f.generated ? 'generated' : skip ? 'leftOut' : classify(f.path, st.cfg).source
    if (ai?.risky && st.cfg.aiFlags && cls === 'boring' && !skip) {
      cls = 'important'
      source = 'ai'
    }
    const s = fs.get(f.path)
    if (s?.override && s.override !== cls) {
      cls = s.override
      source = 'human'
    }
    return { ...f, class: cls, classSource: source, leftOut: skip, look: look(f.path),
      aiReason: ai?.risky && !skip ? ai.reason : undefined,
      summary: ai?.summary, why: ai?.why || db.cacheGet<string>(whyKey(key, f.path)) || skip?.note,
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
export function intent(st: State): string {
  const commits = st.commits.map((c) => `- ${c.subject}${c.body ? `\n  ${c.body.replace(/\n/g, '\n  ')}` : ''}`).join('\n') || '(no commit messages)'
  const { title, body } = st.ref
  return `Commit messages:\n${commits}${title ? `\n\nPR title: ${title}` : ''}${body ? `\n\nPR description:\n${body.replace(/^/gm, '> ')}` : ''}${promptList(st)}`
}

/** The prompts that wrote part of the change, for the AI. */
export function promptList(st: State): string {
  const asked = st.ask.prompts.filter((p) => p.files > 0)
  if (!asked.length) return ''
  return `\n\nWhat the developer asked their coding agent, in order (from its session log; the strongest sign of intent):\n${
    asked.map((p) => `${p.id}: ${p.text.slice(0, 1500).replace(/\n/g, '\n    ')}`).join('\n')}`
}

export function requireAi() {
  if (!hasCli()) throw new AiOffError(ENABLE_AI)
}

export function listThreads(key: string): AskThread[] {
  state(key)
  return db.threads(key)
}

export function setFile(key: string, path: string, patch: { override?: 'important' | 'boring' | null; reviewed?: boolean }) {
  state(key)
  db.setFileState(key, path, patch)
  return getReview(key)
}
