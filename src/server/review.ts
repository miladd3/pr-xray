// M1 review: diff → classify → AI overview + labels → hover / ask / flow.
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { execFileSync } from 'node:child_process'
import * as git from './git.ts'
import * as db from './store.ts'
import { classify, parseConfig, type ImportanceConfig } from './classify.ts'
import { extractDefs, languageOf, sliceLines, mentions, SymbolIndex, type Def } from './symbols.ts'
import { runAgent, aiBackend, hasCli, AiOffError, ENABLE_AI } from './agent.ts'
import { handoffDir, worktreesDir } from './paths.ts'
import * as chat from './chat.ts'
import type { Overview } from './chat.ts'
import type {
  AskThread, ChatPrompt, ChangeKind, ChangedFile, FileView, Flow, FlowStep, HoverInfo, Review, ReviewRef, SymbolInfo, SymbolLabel,
} from '../shared/types.ts'

interface State {
  key: string
  ref: ReviewRef
  baseSha: string
  headSha: string
  commits: Review['commits']
  files: Omit<ChangedFile, 'class' | 'classSource' | 'reviewed' | 'summary' | 'aiReason'>[]
  cfg: ImportanceConfig
  index: SymbolIndex
  diff: string
  /** Changed symbols per file, with change kind. */
  changed: Map<string, SymbolInfo[]>
  aiStatus: Review['aiStatus']
  aiError?: string
  labelsStatus: Review['labelsStatus']
  /** Settles when the background AI passes finish (used by the static export). */
  settled: Promise<unknown>
}

const states = new Map<string, State>()
const hash = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 16)
const MAX_DIFF = 150_000

export async function openReview(ref: ReviewRef): Promise<Review> {
  const repo = resolve(ref.repo)
  if (!existsSync(resolve(repo, '.git')) && !existsSync(resolve(repo, 'HEAD'))) throw new Error(`not a git repo: ${repo}`)
  const base = ref.base || (await git.defaultBranch(repo))
  const headSha = await git.resolveSha(repo, ref.head)
  const baseSha = await git.mergeBase(repo, await git.resolveSha(repo, base), headSha)
  const key = hash(`${repo}|${baseSha}|${headSha}`)
  db.touchRecent(repo, base, ref.head)
  const full = { ...ref, repo, base }
  db.saveRef(key, full)
  if (!states.has(key)) {
    let p = building.get(key)
    if (!p) building.set(key, (p = build(key, full, baseSha, headSha).finally(() => building.delete(key))))
    states.set(key, await p)
  }
  if (aiBackend() === 'chat') writeChatTask(state(key))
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
    throw Object.assign(new Error(`can't reopen this review: ${(e as Error).message}`), { status: 410 })
  }
}

/** Wait for the background AI passes of a review (overview, labels). */
export async function settled(key: string) {
  await state(key).settled
}

async function build(key: string, ref: ReviewRef, baseSha: string, headSha: string): Promise<State> {
  const repo = ref.repo
  const [names, commits, diff, cfgText, tree] = await Promise.all([
    git.changedFiles(repo, baseSha, headSha),
    git.commits(repo, baseSha, headSha),
    git.unifiedDiff(repo, baseSha, headSha),
    git.fileAt(repo, headSha, 'factory.yaml'),
    git.listTree(repo, headSha),
  ])
  const index = new SymbolIndex()
  const codeFiles = tree.filter((p) => languageOf(p) !== 'text' && !p.includes('node_modules/')).slice(0, 4000)
  for (const [p, c] of await git.readMany(repo, headSha, codeFiles)) index.add(p, c)

  const cfg = parseConfig(cfgText)
  const files: State['files'] = []
  const changed = new Map<string, SymbolInfo[]>()
  for (const n of names) {
    const { addedLines, removed } = await git.lineChanges(repo, baseSha, headSha, n.path, n.oldPath)
    const deletions = removed.reduce((s, b) => s + b.lines.length, 0)
    const rule = classify(n.path, cfg)
    files.push({ path: n.path, oldPath: n.oldPath, status: n.status, language: languageOf(n.path),
      additions: addedLines.length, deletions, ruleClass: rule.class })
    if (n.status !== 'deleted') {
      const content = index.files.get(n.path) ?? (await git.fileAt(repo, headSha, n.path)) ?? ''
      const baseContent = n.status === 'added' ? '' : ((await git.fileAt(repo, baseSha, n.oldPath ?? n.path)) ?? '')
      changed.set(n.path, symbolChanges(n.path, content, baseContent, addedLines, removed).filter((s) => s.change !== 'used'))
    }
  }
  // Chat mode: 'waiting' until the chat agent's answer is loaded (see loadChatAnswer).
  const initial = hasCli() ? 'pending' : aiBackend() === 'chat' ? 'waiting' : 'off'
  const st: State = { key, ref, baseSha, headSha, commits, files, cfg, index, diff, changed,
    aiStatus: initial, labelsStatus: initial, settled: Promise.resolve() }
  if (hasCli()) st.settled = Promise.all([runOverview(st), runLabels(st)])
  if (initial === 'waiting' && labelTodo(st).length === 0) st.labelsStatus = 'done'
  return st
}

function symbolChanges(file: string, content: string, baseContent: string, added: number[], removed: { beforeLine: number }[]): SymbolInfo[] {
  const addedSet = new Set(added)
  const baseNames = new Set(extractDefs(file, baseContent).map((d) => d.name))
  return extractDefs(file, content).map((d) => {
    let change: ChangeKind = 'used'
    if (!baseNames.has(d.name)) change = 'added'
    else {
      for (let l = d.startLine; l <= d.endLine; l++) if (addedSet.has(l)) change = 'changed'
      if (removed.some((b) => b.beforeLine > d.startLine && b.beforeLine <= d.endLine)) change = 'changed'
    }
    return { name: d.name, kind: d.kind, file, startLine: d.startLine, endLine: d.endLine, change }
  })
}

function state(key: string): State {
  const st = states.get(key)
  if (!st) throw Object.assign(new Error('review not open (server restarted?) — open it again'), { status: 404 })
  return st
}

export function getReview(key: string): Review {
  const st = state(key)
  const ov = db.cacheGet<Overview>(`overview:${key}`)
  const fs = db.fileStates(key)
  const files: ChangedFile[] = st.files.map((f) => {
    const ai = ov?.files.find((x) => x.path === f.path)
    let cls = f.ruleClass
    let source: ChangedFile['classSource'] = classify(f.path, st.cfg).source
    let aiReason: string | undefined
    if (ai?.risky && st.cfg.aiFlags && cls === 'boring') {
      cls = 'important'
      source = 'ai'
      aiReason = ai.reason
    }
    const s = fs.get(f.path)
    if (s?.override && s.override !== cls) {
      cls = s.override
      source = 'human'
    }
    return { ...f, class: cls, classSource: source, aiReason: aiReason ?? (ai?.risky ? ai.reason : undefined),
      summary: ai?.summary, why: ai?.why || db.cacheGet<string>(whyKey(key, f.path)), reviewed: s?.reviewed ?? false }
  })
  return {
    key, ref: st.ref, baseSha: st.baseSha, headSha: st.headSha, commits: st.commits, files,
    overview: ov ? { overall: ov.overall, boringSummary: ov.boringSummary } : undefined,
    aiStatus: ov ? 'done' : st.aiStatus, aiError: st.aiError, labelsStatus: st.labelsStatus,
    approval: db.lastApproval(key),
    ai: {
      backend: aiBackend(),
      enable: aiBackend() === 'none' ? ENABLE_AI : undefined,
      task: aiBackend() === 'chat' && (!ov || st.labelsStatus !== 'done') ? chatFiles(key).task : undefined,
    },
  }
}

function intent(st: State): string {
  return st.commits.map((c) => `- ${c.subject}${c.body ? `\n  ${c.body.replace(/\n/g, '\n  ')}` : ''}`).join('\n') || '(no commit messages)'
}

async function runOverview(st: State) {
  if (db.cacheGet(`overview:${st.key}`)) return
  try {
    const { data } = await runAgent<Overview>({
      priority: 'background',
      tier: 'fast',
      cwd: st.ref.repo,
      prompt: `You are helping a human review a code change. Be short and concrete, plain words.

Intent (commit messages):
${intent(st)}

Changed files and the class given by the repo's rules:
${st.files.map((f) => `- ${f.path} (${f.status}, +${f.additions} -${f.deletions}, rule: ${f.ruleClass})`).join('\n')}

Diff:
${st.diff.slice(0, MAX_DIFF)}

Return:
${chat.OVERVIEW_RULES}`,
      schema: {
        type: 'object', required: ['overall', 'boringSummary', 'files'],
        properties: {
          overall: { type: 'string' }, boringSummary: { type: 'string' },
          files: { type: 'array', items: { type: 'object', required: ['path', 'summary', 'risky', 'reason', 'why'],
            properties: { path: { type: 'string' }, summary: { type: 'string' }, risky: { type: 'boolean' }, reason: { type: 'string' }, why: { type: 'string' } } } },
        },
      },
    })
    db.cacheSet(`overview:${st.key}`, data)
    st.aiStatus = 'done'
  } catch (e) {
    st.aiStatus = 'error'
    st.aiError = (e as Error).message
    console.error('[overview]', e)
  }
}

function labelKey(st: State, d: { file: string; startLine: number; endLine: number; name: string }) {
  const body = sliceLines(st.index.files.get(d.file) ?? '', d.startLine, d.endLine)
  return `label:${d.file}:${d.name}:${hash(body)}`
}

const LABEL_SCHEMA = {
  type: 'object', required: ['labels'],
  properties: { labels: { type: 'array', items: { type: 'object', required: ['file', 'symbol', 'word', 'sentence'],
    properties: { file: { type: 'string' }, symbol: { type: 'string' }, word: { type: 'string' }, sentence: { type: 'string' } } } } },
}
const LABEL_RULES = chat.LABEL_RULES
/** Most symbols one labels pass (or one chat task) covers. */
const LABEL_CAP = 80

/** Changed symbols that have no label yet. */
function labelTodo(st: State) {
  return [...st.changed.values()].flat().filter((s) => !db.cacheGet(labelKey(st, s)))
}

function chatFiles(key: string) {
  const dir = join(handoffDir, key)
  return { dir, task: join(dir, 'task.md'), answer: join(dir, 'answer.json') }
}

/** The command that loads the chat agent's answer: this same build of pr-xray. */
function loadCommand(key: string) {
  return `node ${JSON.stringify(process.argv[1] ?? 'pr-xray.mjs')} load ${key}`
}

/** Chat mode: write the task for the chat agent (summaries, importance, labels), unless it's all done. */
function writeChatTask(st: State) {
  const todo = labelTodo(st)
  if (db.cacheGet(`overview:${st.key}`) && todo.length === 0) return
  const f = chatFiles(st.key)
  const symbols = todo.slice(0, LABEL_CAP).map((s) => ({
    file: s.file, name: s.name, kind: s.kind, change: s.change, startLine: s.startLine, endLine: s.endLine,
    code: sliceLines(st.index.files.get(s.file) ?? '', s.startLine, Math.min(s.endLine, s.startLine + 60)),
  }))
  mkdirSync(f.dir, { recursive: true })
  writeFileSync(f.task, chat.taskMarkdown({
    title: `${st.ref.headLabel ?? st.ref.head} against ${st.ref.baseLabel ?? st.ref.base} in ${st.ref.repo}`,
    answerFile: f.answer, rerun: loadCommand(st.key), intent: intent(st), files: st.files, symbols,
    moreSymbols: Math.max(0, todo.length - LABEL_CAP), diff: st.diff.slice(0, MAX_DIFF), diffCut: st.diff.length > MAX_DIFF,
  }))
}

/** Chat mode: load the chat agent's answer file into the review. Throws (status 400) with what to fix. */
export function loadChatAnswer(key: string, given?: { text: string; from: string }): { files: number; labels: number; important: number } {
  if (!states.has(key)) throw Object.assign(new Error(`no review with key ${key}. Start the review first, then load the answer.`), { status: 404 })
  const st = state(key)
  const f = chatFiles(key)
  let text: string
  if (given) text = given.text
  else try {
    text = readFileSync(f.answer, 'utf8')
  } catch {
    throw Object.assign(new Error(`no answer file yet. Write it to ${f.answer} as ${f.task} says.`), { status: 400 })
  }
  const from = given?.from ?? f.answer
  const symbols = labelTodo(st).slice(0, LABEL_CAP)
  let answer: ReturnType<typeof chat.validateAnswer>
  try {
    answer = chat.validateAnswer(text, { files: st.files.map((x) => x.path), symbols })
  } catch (e) {
    throw Object.assign(new Error(`${from}: ${(e as Error).message}. Fix the file and run the command again.`), { status: 400 })
  }
  db.cacheSet(`overview:${key}`, answer.overview)
  let labels = 0
  for (const l of answer.labels) {
    const s = [...st.changed.values()].flat().find((t) => t.file === l.file && t.name === l.symbol)
    if (!s) continue
    db.cacheSet(labelKey(st, s), { ...l, change: s.change, source: 'pass' } satisfies SymbolLabel)
    labels++
  }
  st.aiStatus = 'done'
  st.labelsStatus = 'done'
  const r = getReview(key)
  return { files: answer.overview.files.length, labels, important: r.files.filter((x) => x.class === 'important').length }
}

/** Separate pass over the diff that labels every added/changed symbol (SPEC §6.3 MVP note). */
async function runLabels(st: State) {
  const todo = labelTodo(st)
  if (todo.length === 0) return void (st.labelsStatus = 'done')
  try {
    const code = todo.slice(0, LABEL_CAP).map((s) =>
      `### ${s.file} :: ${s.name} (${s.kind}, ${s.change})\n${sliceLines(st.index.files.get(s.file) ?? '', s.startLine, Math.min(s.endLine, s.startLine + 60))}`).join('\n\n')
    const { data } = await runAgent<{ labels: { file: string; symbol: string; word: string; sentence: string }[] }>({
      priority: 'background', tier: 'fast', cwd: st.ref.repo, schema: LABEL_SCHEMA,
      prompt: `Label symbols touched by a code change so a reviewer can skim it.\n\nIntent:\n${intent(st)}\n\n${LABEL_RULES}\n\nSymbols:\n\n${code}`,
    })
    for (const l of data.labels) {
      const s = todo.find((t) => t.file === l.file && t.name === l.symbol)
      if (s) db.cacheSet(labelKey(st, s), { ...l, change: s.change, source: 'pass' } satisfies SymbolLabel)
    }
    st.labelsStatus = 'done'
  } catch (e) {
    st.labelsStatus = 'error'
    console.error('[labels]', e)
  }
}

export async function fileView(key: string, path: string): Promise<FileView> {
  const st = state(key)
  const f = st.files.find((x) => x.path === path) ??
    (st.index.files.has(path) ? { path, status: 'unchanged' as const, language: languageOf(path) } : undefined)
  if (!f) throw Object.assign(new Error(`file not found at head: ${path}`), { status: 404 })
  if (f.status === 'deleted') {
    const old = (await git.fileAt(st.ref.repo, st.baseSha, path)) ?? ''
    return { path, language: f.language, content: '', addedLines: [], removed: [{ beforeLine: 1, lines: old.split('\n') }], symbols: [], knownSymbols: [] }
  }
  const content = st.index.files.get(path) ?? (await git.fileAt(st.ref.repo, st.headSha, path)) ?? ''
  const { addedLines, removed } = f.status === 'unchanged'
    ? { addedLines: [], removed: [] }
    : await git.lineChanges(st.ref.repo, st.baseSha, st.headSha, path, 'oldPath' in f ? f.oldPath : undefined)
  const changed = st.changed.get(path) ?? []
  const symbols: SymbolInfo[] = extractDefs(path, content).map((d) => ({
    name: d.name, kind: d.kind, file: path, startLine: d.startLine, endLine: d.endLine,
    change: changed.find((c) => c.name === d.name)?.change ?? 'used',
  }))
  const words = new Set(content.match(/[A-Za-z_$][\w$]{2,}/g) ?? [])
  const knownSymbols = [...words].filter((w) => st.index.byName.has(w))
  return { path, language: f.language, content, addedLines, removed, symbols, knownSymbols }
}

function changeOf(st: State, d: Def): ChangeKind {
  return st.changed.get(d.file)?.find((s) => s.name === d.name)?.change ?? 'used'
}

export async function hover(key: string, file: string, name: string, generate: boolean): Promise<HoverInfo | null> {
  const st = state(key)
  const d = st.index.find(name, file)
  if (!d) return null
  const change = changeOf(st, d)
  const lk = labelKey(st, d)
  let label = db.cacheGet<SymbolLabel>(lk)
  if (!label && generate && hasCli()) {
    const { data } = await runAgent<{ labels: { word: string; sentence: string }[] }>({
      priority: 'interactive', tier: 'fast', cwd: st.ref.repo, schema: LABEL_SCHEMA,
      prompt: `${LABEL_RULES}\n\nLabel this one symbol (${d.kind} ${d.name} in ${d.file}):\n\n${st.index.body(d).slice(0, 8000)}`,
    })
    const l = data.labels[0]
    if (l) {
      label = { file: d.file, symbol: d.name, word: l.word, sentence: l.sentence, change, source: 'on_demand' }
      db.cacheSet(lk, label)
    }
  }
  return { symbol: name, definedIn: { file: d.file, line: d.startLine }, change, label: label ? { ...label, change } : undefined }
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
  if (aiBackend() !== 'chat') throw Object.assign(new Error('prompts to paste are only for chat mode (no AI CLI)'), { status: 400 })
}

/** The full checkout of the change for a chat to read, when one can be made. */
function checkoutFor(st: State): string | undefined {
  try { return worktree(st) } catch { return undefined }
}

function fileDiff(st: State, path: string): string {
  const parts = st.diff.split(/^(?=diff --git )/m)
  return parts.find((p) => p.startsWith(`diff --git a/`) && p.includes(` b/${path}\n`)) ?? ''
}

export function listThreads(key: string): AskThread[] {
  state(key)
  return db.threads(key)
}

function askContext(st: State, file: string, symbol: string): string {
  const d = st.index.find(symbol, file)
  const body = d ? st.index.body(d) : '(symbol not found by code intel)'
  const callers = d ? st.index.callers(d.name).map((c) => `- ${c.file}:${c.startLine} ${c.name}`).join('\n') : ''
  const callees = d ? st.index.callees(d).map((c) => `- ${c.file}:${c.startLine} ${c.name}`).join('\n') : ''
  return `Intent of the change (commit messages):
${intent(st)}

Code of ${symbol}${d ? ` (${d.file}:${d.startLine}-${d.endLine})` : ''}:
\`\`\`
${body.slice(0, 12000)}
\`\`\`

Callers:
${callers || '(none found)'}

Callees:
${callees || '(none found)'}

Diff of this file:
${fileDiff(st, file).slice(0, 20000) || '(file unchanged)'}`
}

/** Chat mode: the prompt to paste into the user's own AI chat for a question about a symbol. */
export function askPrompt(key: string, input: { threadId?: number; file: string; symbol: string; question: string }): ChatPrompt {
  const st = state(key)
  requireChat()
  const t = input.threadId ? db.thread(input.threadId) : undefined
  return { prompt: chat.askPrompt({
    symbol: input.symbol, file: input.file, sha: st.headSha, checkout: checkoutFor(st),
    context: askContext(st, input.file, input.symbol), earlier: t?.messages ?? [], question: input.question,
  }) }
}

export async function ask(key: string, input: { threadId?: number; file: string; symbol: string; question: string; answer?: string }): Promise<AskThread> {
  const st = state(key)
  // Chat mode: the user pasted the answer their own AI chat gave; keep the pair as a note.
  if (typeof input.answer === 'string') {
    requireChat()
    if (!input.answer.trim()) throw Object.assign(new Error('paste the answer first'), { status: 400 })
    const id = input.threadId ?? db.createThread(key, input.file, input.symbol)
    const at = new Date().toISOString()
    db.saveThread(id, [...db.thread(id)!.messages, { role: 'user', text: input.question, at }, { role: 'assistant', text: input.answer.trim(), at }])
    return db.publicThreadById(id)
  }
  requireAi()
  const id = input.threadId ?? db.createThread(key, input.file, input.symbol)
  const t = db.thread(id)!
  const messages = [...t.messages, { role: 'user' as const, text: input.question, at: new Date().toISOString() }]
  db.saveThread(id, messages)

  let prompt = input.question
  if (!t.sessionId) {
    prompt = `I'm reviewing a code change and have a question about \`${input.symbol}\` in ${input.file}.

${askContext(st, input.file, input.symbol)}

Question: ${input.question}`
  }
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
  if (!f) throw Object.assign(new Error(`not a changed file: ${path}`), { status: 404 })
  return { path, status: f.status, intent: intent(st), changedFiles: st.files.map((x) => x.path), fileDiff: fileDiff(st, path).slice(0, 30000) }
}

/** Why the change needed this file. From the overview pass when it has one; else asked now (AI CLI), or
 *  saved from the answer the user pasted (chat mode). */
export async function why(key: string, path: string, answer?: string): Promise<{ why: string }> {
  const st = state(key)
  const input = whyInput(st, path)
  if (typeof answer === 'string') {
    requireChat()
    if (!answer.trim()) throw Object.assign(new Error('paste the answer first'), { status: 400 })
    db.cacheSet(whyKey(key, path), answer.trim())
    return { why: answer.trim() }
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

export function listFlows(key: string): Flow[] {
  state(key)
  return db.flows(key)
}

/** Chat mode: the prompt to paste into the user's own AI chat to trace a flow. */
export function flowPrompt(key: string, question: string): ChatPrompt {
  const st = state(key)
  requireChat()
  return { prompt: chat.flowPrompt({ question, sha: st.headSha, checkout: checkoutFor(st), intent: intent(st), changedFiles: st.files.map((f) => f.path) }) }
}

export async function flow(key: string, question: string, answer?: string): Promise<Flow> {
  const st = state(key)
  if (typeof answer === 'string') {
    requireChat()
    return checkFlow(st, question, chat.parseFlowAnswer(answer))
  }
  requireAi()
  const { data } = await runAgent<{ steps: { text: string; file: string; symbol: string }[] }>({
    priority: 'interactive', tier: 'smart', cwd: worktree(st), readFiles: true,
    systemPrompt: 'You trace runtime flow through code for a reviewer. Read the code to be sure. Never edit files.',
    schema: {
      type: 'object', required: ['steps'],
      properties: { steps: { type: 'array', items: { type: 'object', required: ['text', 'file', 'symbol'],
        properties: { text: { type: 'string' }, file: { type: 'string' }, symbol: { type: 'string' } } } } },
    },
    prompt: `Question: ${question}

${chat.FLOW_RULES}

Intent of the change:
${intent(st)}

Changed files: ${st.files.map((f) => f.path).join(', ')}`,
  })
  return checkFlow(st, question, data.steps)
}

/** Check each step against the code: the symbol exists in that file, and an earlier step calls it. */
function checkFlow(st: State, question: string, answer: { text: string; file: string; symbol: string }[]): Flow {
  const steps: FlowStep[] = []
  const path: Def[] = [] // earlier steps that exist in the code: what a later step may be called by
  for (const [i, s] of answer.entries()) {
    const name = s.symbol.replace(/\(.*$/, '').split(/\.|::/).pop()!.trim()
    const file = s.file.replace(/^\.?\//, '')
    const here = st.index.byName.get(name)?.find((d) => d.file === file)
    const elsewhere = here ? undefined : st.index.find(name)
    const exists = !!here
    // Reachable: first step, a return to an earlier step, or called by an earlier step.
    const reachable = i === 0 || (!!here && path.some((d) => d === here || mentions(st.index.body(d), name)))
    let note: string | undefined
    if (!exists) note = elsewhere ? `\`${name}\` is defined in ${elsewhere.file}, not ${file}` : `\`${name}\` not found in ${file}`
    else if (!reachable) note = `no earlier step calls \`${name}\``
    steps.push({ n: i + 1, text: s.text, file, symbol: name, exists, reachable, verified: exists && reachable, line: here?.startLine, note })
    // One unreachable step shouldn't make every later step look unreachable: it still exists, so it can call later ones.
    if (here) path.push(here)
  }
  return db.saveFlow(st.key, question, steps)
}

export function setFile(key: string, path: string, patch: { override?: 'important' | 'boring' | null; reviewed?: boolean }) {
  state(key)
  db.setFileState(key, path, patch)
  return getReview(key)
}

export function decide(key: string, decision: 'approved' | 'changes_requested') {
  const r = getReview(key)
  const pending = r.files.filter((f) => f.class === 'important' && !f.reviewed)
  if (decision === 'approved' && pending.length)
    throw Object.assign(new Error(`review these important files first: ${pending.map((f) => f.path).join(', ')}`), { status: 400 })
  db.addApproval(key, decision)
  return getReview(key)
}

export function retryAi(key: string) {
  const st = state(key)
  if (st.aiStatus === 'error') { st.aiStatus = 'pending'; st.settled = Promise.all([st.settled, runOverview(st)]) }
  if (st.labelsStatus === 'error') { st.labelsStatus = 'pending'; st.settled = Promise.all([st.settled, runLabels(st)]) }
  return getReview(key)
}

export async function branches(repo: string) {
  const r = resolve(repo)
  return { branches: await git.listBranches(r), default: await git.defaultBranch(r) }
}
