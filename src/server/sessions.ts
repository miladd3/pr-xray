// What the developer asked their coding agent, read from the agent's own session logs on this machine, and which
// prompt wrote which change. No AI here: an edit the agent made is matched to the diff by its lines.
//
// - Claude Code: ~/.claude/projects/<project>/<session>.jsonl (CLAUDE_CONFIG_DIR), with subagents' edits in
//   <session>/subagents/*.jsonl. Edits are Edit, MultiEdit and Write tool calls.
// - Codex: ~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl (CODEX_HOME). Edits are apply_patch calls.
// - GitHub Copilot in VS Code: <VS Code User folder>/workspaceStorage/<hash>/chatSessions/<id>.json (one JSON object,
//   VS Code before 1.109) or .jsonl (a log of changes to that object, 1.109 on), and empty-window chats in
//   globalStorage/emptyWindowChatSessions. Edits are textEditGroup response parts (new text only) and agent tool calls
//   (replace_string_in_file, create_file, apply_patch, …). Newer Copilot versions may also keep
//   workspaceStorage/<hash>/GitHub.copilot-chat/transcripts/<id>.jsonl, an event log like the Copilot CLI's
//   (~/.copilot/session-state). The format isn't documented, so every field is read leniently.
//
// Changes the agent made with a shell command (sed, a script, a formatter) aren't in the log as edits, so they show
// as "not from an agent session", like changes written by hand.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { open, readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, delimiter, dirname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as git from './git.ts'
import type { AgentName, AgentPrompt, FileAsk } from '../shared/types.ts'

export interface SessionEdit {
  /** As the agent wrote it: absolute, or relative to the session's folder. */
  file: string
  added: string[]
  removed: string[]
  /** The agent deleted the whole file. */
  deleted?: boolean
  /** The log has only the new text, not what it replaced (Copilot's edit parts): removed lines can't be matched. */
  noRemoved?: boolean
  /** Made in another clone of the repository under review (readSessions checked that with git). */
  clone?: boolean
  /** Index into the session's prompts, or -1 before the first one. */
  prompt: number
  at?: string
}

export interface Session {
  agent: AgentName
  id: string
  cwd: string
  prompts: { text: string; at: string }[]
  edits: SessionEdit[]
}

/** One changed file of the review, as the matcher needs it. */
export interface DiffFile {
  path: string
  status: 'added' | 'modified' | 'deleted' | 'renamed'
  /** Change blocks: an edited file's B1, B2, …, or one block with all of a new or deleted file. */
  blocks: { id: string; added: string[]; removed: string[] }[]
}

export interface Attribution {
  prompts: AgentPrompt[]
  files: Map<string, FileAsk>
}

const MAX_FILE = 64 * 1024 * 1024
const MAX_FILES = 2000
const MAX_PROMPT = 4000
/** A change counts as the agent's when at least this share of its lines came from one of its edits. */
const MATCH = 0.5

/** A line that says something: blank lines and lone brackets match anything, so they don't count. */
const significant = (line: string) => /[\p{L}\p{N}]/u.test(line)
const norm = (line: string) => line.trim()
const lines = (s: string) => s.split('\n').map(norm)

/** Lines of `next` that aren't in `prev`, and the other way round. */
function lineDiff(prev: string, next: string): { added: string[]; removed: string[] } {
  const a = lines(prev)
  const b = lines(next)
  const inA = new Set(a)
  const inB = new Set(b)
  return { added: b.filter((l) => !inA.has(l) && significant(l)), removed: a.filter((l) => !inB.has(l) && significant(l)) }
}

/** The user's own words in a Claude Code user message, or undefined for tool results and messages the CLI added. */
function claudePromptText(content: unknown): string | undefined {
  let text: string
  if (typeof content === 'string') text = content
  else if (Array.isArray(content)) {
    if (content.some((c) => c?.type === 'tool_result')) return undefined
    text = content.filter((c) => c?.type === 'text' && typeof c.text === 'string').map((c) => c.text).join('\n')
  } else return undefined
  text = text.trim()
  // A slash command: keep what the user typed, e.g. "/pr-xray review PR 42".
  const cmd = text.match(/<command-name>([^<]*)<\/command-name>/)
  if (cmd) {
    const args = text.match(/<command-args>([\s\S]*?)<\/command-args>/)?.[1]?.trim()
    return `${cmd[1].trim()}${args ? ` ${args}` : ''}`
  }
  if (!text || text.startsWith('<') || text.startsWith('Caveat:') || text.startsWith('[Request interrupted')) return undefined
  return text
}

function parseJsonl(text: string): any[] {
  const out: any[] = []
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    try { out.push(JSON.parse(line)) } catch { /* a line cut off while the agent was writing it */ }
  }
  return out
}

/** Edits in one Claude Code tool call. */
function claudeEdits(name: string, input: any): Omit<SessionEdit, 'prompt' | 'at'>[] {
  const file = typeof input?.file_path === 'string' ? input.file_path : undefined
  if (!file) return []
  if (name === 'Write' && typeof input.content === 'string') return [{ file, ...lineDiff('', input.content) }]
  if (name === 'Edit' && typeof input.new_string === 'string') return [{ file, ...lineDiff(String(input.old_string ?? ''), input.new_string) }]
  if (name === 'MultiEdit' && Array.isArray(input.edits))
    return input.edits.filter((e: any) => typeof e?.new_string === 'string').map((e: any) => ({ file, ...lineDiff(String(e.old_string ?? ''), e.new_string) }))
  return []
}

/** A Claude Code session log. `prompts: false` for a subagent's log, whose "prompt" is its task, not the user's. */
export function parseClaude(text: string, id = '', prompts = true): Session {
  const s: Session = { agent: 'claude', id, cwd: '', prompts: [], edits: [] }
  const pending = new Map<string, SessionEdit[]>()
  for (const o of parseJsonl(text)) {
    if (!s.cwd && typeof o.cwd === 'string') s.cwd = o.cwd
    if (!s.id && typeof o.sessionId === 'string') s.id = o.sessionId
    const content = o.message?.content
    if (o.type === 'user') {
      if (Array.isArray(content)) for (const c of content) {
        // The user turned an edit down, or it failed: it didn't happen.
        if (c?.type === 'tool_result' && c.is_error && pending.has(c.tool_use_id)) {
          const gone = pending.get(c.tool_use_id)!
          s.edits = s.edits.filter((e) => !gone.includes(e))
        }
      }
      if (prompts && !o.isMeta && !o.isSidechain && !o.isCompactSummary) {
        const t = claudePromptText(content)
        if (t) s.prompts.push({ text: t.slice(0, MAX_PROMPT), at: String(o.timestamp ?? '') })
      }
    } else if (o.type === 'assistant' && Array.isArray(content)) {
      for (const c of content) {
        if (c?.type !== 'tool_use') continue
        const edits = claudeEdits(c.name, c.input).map((e) => ({ ...e, prompt: s.prompts.length - 1, at: String(o.timestamp ?? '') }))
        if (!edits.length) continue
        s.edits.push(...edits)
        if (c.id) pending.set(c.id, edits)
      }
    }
  }
  return s
}

/** Every string inside a JSON value. */
function strings(v: unknown, out: string[] = []): string[] {
  if (typeof v === 'string') {
    out.push(v)
    // Function call arguments are JSON inside a string.
    if (/^\s*[[{]/.test(v)) try { strings(JSON.parse(v), out) } catch { /* not JSON */ }
  } else if (Array.isArray(v)) for (const x of v) strings(x, out)
  else if (v && typeof v === 'object') for (const x of Object.values(v)) strings(x, out)
  return out
}

/** The files an apply_patch patch adds, changes or deletes. */
export function parsePatch(patch: string): Omit<SessionEdit, 'prompt' | 'at'>[] {
  const out: Omit<SessionEdit, 'prompt' | 'at'>[] = []
  let cur: Omit<SessionEdit, 'prompt' | 'at'> | undefined
  for (const line of patch.split('\n')) {
    const h = line.match(/^\*\*\* (Add|Update|Delete) File: (.+)$/)
    if (h) {
      cur = { file: h[2].trim(), added: [], removed: [], ...(h[1] === 'Delete' ? { deleted: true } : {}) }
      out.push(cur)
      continue
    }
    const mv = line.match(/^\*\*\* Move to: (.+)$/)
    if (mv && cur) { cur.file = mv[1].trim(); continue }
    if (!cur || line.startsWith('***') || line.startsWith('@@')) continue
    const l = norm(line.slice(1))
    if (!significant(l)) continue
    if (line[0] === '+') cur.added.push(l)
    else if (line[0] === '-') cur.removed.push(l)
  }
  return out
}

/** A Codex session log (rollout file). */
export function parseCodex(text: string, id = ''): Session {
  const s: Session = { agent: 'codex', id, cwd: '', prompts: [], edits: [] }
  const items = parseJsonl(text)
  // Newer logs have the user's words as `user_message` events; the `message` items also hold context Codex adds.
  const hasEvents = items.some((o) => o.type === 'event_msg' && o.payload?.type === 'user_message')
  const seen = new Set<string>()
  for (const o of items) {
    const p = o.payload ?? {}
    if (o.type === 'session_meta') {
      s.cwd ||= String(p.cwd ?? '')
      s.id ||= String(p.id ?? '')
      continue
    }
    if (o.type === 'turn_context' && typeof p.cwd === 'string') s.cwd ||= p.cwd
    let prompt: string | undefined
    if (hasEvents && o.type === 'event_msg' && p.type === 'user_message') prompt = String(p.message ?? '')
    if (!hasEvents && o.type === 'response_item' && p.type === 'message' && p.role === 'user')
      prompt = (p.content ?? []).filter((c: any) => c?.type === 'input_text').map((c: any) => c.text).join('\n')
    if (prompt !== undefined) {
      const t = prompt.trim()
      if (t && !t.startsWith('<')) s.prompts.push({ text: t.slice(0, MAX_PROMPT), at: String(o.timestamp ?? '') })
      continue
    }
    if (o.type !== 'response_item' || !/call$/.test(String(p.type ?? '')) || /output$/.test(String(p.type))) continue
    for (const str of strings(p)) {
      for (const m of str.matchAll(/\*\*\* Begin Patch[\s\S]*?\*\*\* End Patch/g)) {
        if (seen.has(m[0] + o.timestamp)) continue // the same patch, inside the JSON and as a parsed string
        seen.add(m[0] + o.timestamp)
        for (const e of parsePatch(m[0])) s.edits.push({ ...e, prompt: s.prompts.length - 1, at: String(o.timestamp ?? '') })
      }
    }
  }
  return s
}

/** A path from a VS Code URI: a string ("file:///…") or a URI object ({ fsPath, path, scheme }). */
function uriPath(u: unknown): string | undefined {
  if (typeof u === 'string') {
    if (u.startsWith('file:')) try { return fileURLToPath(u) } catch { return undefined }
    const m = u.match(/^[a-z][\w+.-]*:\/\/[^/]*(\/.*)$/i) // vscode-remote://ssh-remote+box/home/me/x → /home/me/x
    return m ? decodeURIComponent(m[1]) : u
  }
  if (u && typeof u === 'object') {
    const o = u as { fsPath?: unknown; path?: unknown; external?: unknown }
    if (typeof o.fsPath === 'string') return o.fsPath
    if (typeof o.path === 'string') return decodeURIComponent(o.path)
    if (typeof o.external === 'string') return uriPath(o.external)
  }
  return undefined
}

/** The folder a VS Code workspace storage folder belongs to, from its workspace.json. */
function workspaceFolder(dir: string): string {
  try {
    const w = JSON.parse(readFileSync(join(dir, 'workspace.json'), 'utf8'))
    return uriPath(w.folder) ?? ''
  } catch { return '' }
}

/** The VS Code User folders on this machine: VS Code, Insiders, VSCodium, and VS Code servers (remote SSH, WSL). */
function vscodeUserDirs(): string[] {
  const set = process.env.PR_XRAY_VSCODE_USER
  if (set) return set.split(delimiter).filter(Boolean)
  const home = homedir()
  const roots = process.platform === 'darwin' ? [join(home, 'Library', 'Application Support')]
    : process.platform === 'win32' ? [process.env.APPDATA ?? join(home, 'AppData', 'Roaming')]
    : [process.env.XDG_CONFIG_HOME ?? join(home, '.config')]
  const apps = ['Code', 'Code - Insiders', 'VSCodium']
  return [
    ...roots.flatMap((r) => apps.map((a) => join(r, a, 'User'))),
    join(home, '.vscode-server', 'data', 'User'), join(home, '.vscode-server-insiders', 'data', 'User'),
  ].filter((d) => existsSync(d))
}

/** Replays a VS Code chat session's change log (kind 0 set all, 1 set at k, 2 push v at k from index i, 3 delete k). */
export function replayChatLog(text: string): any {
  let root: any = {}
  const at = (k: unknown[], make: boolean) => {
    let o = root
    for (const key of k.slice(0, -1)) {
      if (o[key as any] == null) { if (!make) return undefined; o[key as any] = {} }
      o = o[key as any]
    }
    return o
  }
  for (const op of parseJsonl(text)) {
    const k: unknown[] = Array.isArray(op.k) ? op.k : []
    if (op.kind === 0) root = op.v ?? {}
    else if (op.kind === 1 && k.length) { const o = at(k, true); o[k[k.length - 1] as any] = op.v }
    else if (op.kind === 2) {
      const o = k.length ? at(k, true) : undefined
      const last = k[k.length - 1] as any
      const arr = k.length ? (Array.isArray(o[last]) ? o[last] : (o[last] = [])) : undefined
      if (!arr) continue
      if (typeof op.i === 'number') arr.length = Math.min(arr.length, op.i)
      if (Array.isArray(op.v)) arr.push(...op.v)
    } else if (op.kind === 3 && k.length) {
      const o = at(k, false)
      if (o) Array.isArray(o) ? o.splice(Number(k[k.length - 1]), 1) : delete o[k[k.length - 1] as any]
    }
  }
  return root
}

/** Edits in one Copilot agent tool call, by its name and arguments. Absolute paths, or relative to `cwd`. */
function copilotToolEdits(name: string, args: any): Omit<SessionEdit, 'prompt' | 'at'>[] {
  if (typeof args === 'string') try { args = JSON.parse(args) } catch { return /Begin Patch/.test(args) ? copilotToolEdits('apply_patch', { input: args }) : [] }
  if (!args || typeof args !== 'object') return []
  const file = uriPath(args.filePath ?? args.path ?? args.uri)
  switch (name) {
    case 'replace_string_in_file':
    case 'edit_file_replace':
      return file && typeof args.newString === 'string' ? [{ file, ...lineDiff(String(args.oldString ?? ''), args.newString) }] : []
    case 'multi_replace_string_in_file':
      return (Array.isArray(args.replacements) ? args.replacements : []).flatMap((r: any) => copilotToolEdits('replace_string_in_file', r))
    case 'create_file':
      return file && typeof args.content === 'string' ? [{ file, ...lineDiff('', args.content) }] : []
    case 'insert_edit_into_file':
    case 'edit_file':
      // The new code, with "...existing code..." standing for what didn't change.
      return file && typeof (args.code ?? args.content) === 'string'
        ? [{ file, added: lines(args.code ?? args.content).filter((l) => significant(l) && !/existing code/i.test(l)), removed: [], noRemoved: true }] : []
    case 'apply_patch':
      return typeof (args.input ?? args.patch) === 'string' ? parsePatch(args.input ?? args.patch) : []
    default:
      return []
  }
}

/** The tool call failed: its result says so. */
const failed = (result: unknown) => strings(result).slice(0, 3).some((s) => /^\s*(ERROR|Error:|Applying patch failed)/.test(s))

/** A Copilot chat from VS Code's chatSessions folder: one JSON object, or the .jsonl change log of one. */
export function parseCopilotChat(text: string, id = '', cwd = ''): Session {
  let root: any
  try { root = JSON.parse(text) } catch { root = undefined }
  if (!root || typeof root.kind === 'number') root = replayChatLog(text)
  const s: Session = { agent: 'copilot', id: String(root.sessionId ?? id), cwd, prompts: [], edits: [] }
  for (const req of Array.isArray(root.requests) ? root.requests : []) {
    if (!req || req.isCanceled === true && !req.response?.length) continue
    const msg = typeof req.message === 'string' ? req.message : req.message?.text
    const at = typeof req.timestamp === 'number' ? new Date(req.timestamp).toISOString() : String(req.timestamp ?? '')
    if (typeof msg === 'string' && msg.trim()) s.prompts.push({ text: msg.trim().slice(0, MAX_PROMPT), at })
    const prompt = s.prompts.length - 1
    // Edit parts: new text only, with the range it replaced.
    for (const part of Array.isArray(req.response) ? req.response : []) {
      if (part?.kind !== 'textEditGroup') continue
      const file = uriPath(part.uri)
      const added = (Array.isArray(part.edits) ? part.edits.flat(2) : [])
        .flatMap((e: any) => (typeof e?.text === 'string' ? lines(e.text).filter(significant) : []))
      if (file && added.length) s.edits.push({ file, added, removed: [], noRemoved: true, prompt, at })
    }
    // Agent mode's tool calls: they carry what was replaced too.
    const meta = req.result?.metadata ?? {}
    const results = meta.toolCallResults ?? {}
    for (const round of Array.isArray(meta.toolCallRounds) ? meta.toolCallRounds : []) {
      for (const call of Array.isArray(round?.toolCalls) ? round.toolCalls : []) {
        if (!call?.name || failed(results[call.id])) continue
        for (const e of copilotToolEdits(call.name, call.arguments)) s.edits.push({ ...e, prompt, at })
      }
    }
  }
  return s
}

/** A Copilot event log: GitHub.copilot-chat/transcripts in VS Code, or the Copilot CLI's session-state. */
export function parseCopilotEvents(text: string, id = '', cwd = ''): Session {
  const s: Session = { agent: 'copilot', id, cwd, prompts: [], edits: [] }
  const pending = new Map<string, SessionEdit[]>()
  for (const o of parseJsonl(text)) {
    const d = o.data ?? {}
    const at = String(o.timestamp ?? '')
    if (o.type === 'session.start') {
      s.id ||= String(d.sessionId ?? '')
      s.cwd ||= String(d.context?.cwd ?? d.cwd ?? '')
    } else if (o.type === 'user.message') {
      const t = [d.content, d.text, d.message, d.prompt].find((x) => typeof x === 'string')?.trim()
      if (t && !t.startsWith('<')) s.prompts.push({ text: t.slice(0, MAX_PROMPT), at })
    } else if (o.type === 'tool.execution_start') {
      const name = String(d.toolName ?? d.name ?? d.tool ?? '')
      const edits = copilotToolEdits(name, d.arguments ?? d.args ?? d.input ?? d.parameters)
        .map((e) => ({ ...e, prompt: s.prompts.length - 1, at }))
      s.edits.push(...edits)
      const callId = d.toolCallId ?? d.callId ?? d.id
      if (callId && edits.length) pending.set(String(callId), edits)
    } else if (o.type === 'tool.execution_complete' && d.success === false) {
      const gone = pending.get(String(d.toolCallId ?? d.callId ?? d.id))
      if (gone) s.edits = s.edits.filter((e) => !gone.includes(e))
    }
  }
  return s
}

/** Log files (.jsonl, or `exts`) under `dir`, `depth` folders deep at most, changed since `since` (ms). */
function logFiles(dir: string, depth: number, since: number, out: string[] = [], exts = ['.jsonl']): string[] {
  if (out.length >= MAX_FILES || !existsSync(dir)) return out
  let entries: import('node:fs').Dirent[]
  try { entries = readdirSync(dir, { withFileTypes: true }) } catch { return out }
  for (const e of entries) {
    const p = join(dir, e.name)
    if (e.isDirectory() && depth > 0) logFiles(p, depth - 1, since, out, exts)
    else if (e.isFile() && exts.some((x) => e.name.endsWith(x))) {
      try {
        const st = statSync(p)
        if (st.mtimeMs >= since && st.size <= MAX_FILE) out.push(p)
      } catch { /* gone */ }
    }
  }
  return out
}

export interface ReadOptions {
  /** The repository under review. Only edits made in it, or in another clone of it, are kept. */
  repo: string
  /** Only logs changed since this time (ms). */
  since: number
  /** Only logs that mention one of these file names: a fast way to skip unrelated sessions. */
  names: string[]
  claudeDir?: string
  codexDir?: string
  /** VS Code User folders (…/Code/User) to read Copilot chats from. */
  vscodeDirs?: string[]
  copilotCliDir?: string
  /** Which repository a folder belongs to. Default: asks git (see repoCheck). */
  check?: RepoCheck
}

export const sessionsOff = () => /^(0|off|false|no)$/i.test(process.env.PR_XRAY_SESSIONS ?? '')

/** 'same': the repository under review, or another clone of it. 'other': a different repository. 'none': not in a
 *  git repository, or the folder is gone. */
export type RepoMatch = 'same' | 'other' | 'none'
export type RepoCheck = (dir: string) => Promise<RepoMatch>

const slash = (p: string) => p.replace(/\\/g, '/').replace(/\/$/, '')
const inside = (p: string, root: string) => { const a = slash(p); const r = slash(root); return a === r || a.startsWith(`${r}/`) }
/** A remote URL without what differs between clones: protocol, user, ".git", case. */
const normUrl = (u: string) => u.trim().toLowerCase().replace(/^[a-z+]+:\/\//, '').replace(/^[^@/]+@/, '').replace(':', '/').replace(/\.git$/, '').replace(/\/$/, '')

/** Tells which repository a folder belongs to, by asking git: the same one as `repo` when it shares a root commit or
 *  the origin URL. Results are kept per folder, so each folder costs a few git calls once. */
export function repoCheck(repo: string, rev = 'HEAD'): RepoCheck {
  const ours = (async () => ({ roots: new Set(await git.rootCommits(repo, rev)), url: normUrl(await git.originUrl(repo)) }))()
  const byTop = new Map<string, Promise<RepoMatch>>()
  const byDir = new Map<string, Promise<RepoMatch>>()
  const judge = async (top: string): Promise<RepoMatch> => {
    if (inside(top, repo)) return 'same'
    const o = await ours
    const [roots, url] = await Promise.all([git.rootCommits(top), git.originUrl(top)])
    return roots.some((r) => o.roots.has(r)) || (!!url && normUrl(url) === o.url) ? 'same' : 'other'
  }
  return (dir) => {
    if (inside(dir, repo)) return Promise.resolve('same')
    let p = byDir.get(dir)
    if (!p) {
      p = (async () => {
        let d = dir
        while (!existsSync(d)) { const up = dirname(d); if (up === d) return 'none'; d = up }
        const top = await git.toplevel(d)
        if (!top) return 'none'
        let t = byTop.get(top)
        if (!t) byTop.set(top, (t = judge(top)))
        return t
      })()
      byDir.set(dir, p)
    }
    return p
  }
}

/** The folder the session worked in, from the first part of its log, without reading the whole file. */
async function cwdHint(file: string): Promise<string> {
  let fh: import('node:fs/promises').FileHandle | undefined
  try {
    fh = await open(file, 'r')
    const buf = Buffer.alloc(64 * 1024)
    const { bytesRead } = await fh.read(buf, 0, buf.length, 0)
    const m = buf.subarray(0, bytesRead).toString('utf8').match(/"cwd"\s*:\s*"((?:[^"\\]|\\.)*)"/)
    return m ? JSON.parse(`"${m[1]}"`) : ''
  } catch { return '' } finally { await fh?.close() }
}

type Parse = (text: string) => Session
interface CachedLog { mtimeMs: number; size: number; session: Session }
/** Parsed logs, by path: a log is parsed again only when it changed. */
const parsed = new Map<string, CachedLog>()

/** Let the server answer requests between two big logs. */
const breathe = () => new Promise<void>((r) => setImmediate(r))

/** The sessions on this machine that edited these files in this repository (or another clone of it). Reads in the
 *  background: logs of other repositories are skipped from their first lines, and parsed logs are kept until they change. */
export async function readSessions(o: ReadOptions): Promise<Session[]> {
  const claudeDir = o.claudeDir ?? join(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude'), 'projects')
  const codexDir = o.codexDir ?? join(process.env.CODEX_HOME ?? join(homedir(), '.codex'), 'sessions')
  const check = o.check ?? repoCheck(o.repo)
  const names = [...new Set(o.names.map((n) => basename(n)))]

  // Every log that may matter, with how to parse it and the folder it was made in when that's known up front.
  const logs: { file: string; parse: Parse; cwd?: string; parent?: string }[] = []
  for (const file of logFiles(claudeDir, 3, o.since)) {
    const sub = file.match(/[\\/]([^\\/]+)[\\/]subagents[\\/][^\\/]+\.jsonl$/)
    logs.push(sub ? { file, parent: sub[1], parse: (t) => parseClaude(t, '', false) } : { file, parse: (t) => parseClaude(t, basename(file, '.jsonl')) })
  }
  for (const file of logFiles(codexDir, 4, o.since)) logs.push({ file, parse: (t) => parseCodex(t, basename(file, '.jsonl')) })
  for (const user of o.vscodeDirs ?? vscodeUserDirs()) {
    const ws = join(user, 'workspaceStorage')
    let hashes: string[] = []
    try { hashes = readdirSync(ws) } catch { /* no VS Code here */ }
    const folders = [...hashes.map((h) => ({ dir: join(ws, h), cwd: workspaceFolder(join(ws, h)) })),
      { dir: join(user, 'globalStorage'), cwd: '' }]
    for (const { dir, cwd } of folders) {
      for (const file of [...logFiles(join(dir, 'chatSessions'), 0, o.since, [], ['.json', '.jsonl']),
        ...logFiles(join(dir, 'emptyWindowChatSessions'), 0, o.since, [], ['.json', '.jsonl'])])
        logs.push({ file, cwd, parse: (t) => parseCopilotChat(t, basename(file).replace(/\.jsonl?$/, ''), cwd) })
      for (const file of logFiles(join(dir, 'GitHub.copilot-chat', 'transcripts'), 0, o.since))
        logs.push({ file, cwd, parse: (t) => parseCopilotEvents(t, basename(file, '.jsonl'), cwd) })
    }
  }
  const cli = o.copilotCliDir ?? join(process.env.COPILOT_HOME ?? join(homedir(), '.copilot'), 'session-state')
  for (const file of logFiles(cli, 2, o.since))
    logs.push({ file, parse: (t) => parseCopilotEvents(t, basename(file) === 'events.jsonl' ? basename(dirname(file)) : basename(file, '.jsonl'), '') })

  const read = async (l: typeof logs[number]): Promise<Session | undefined> => {
    let st: import('node:fs').Stats
    try { st = await stat(l.file) } catch { return undefined }
    const hit = parsed.get(l.file)
    if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit.session
    // Made in another repository: skip it without reading the rest. (Not when the folder isn't a repository, e.g.
    // the home folder: the agent may still have edited this repository by its full path.)
    const cwd = l.cwd ?? await cwdHint(l.file)
    if (cwd && await check(cwd) === 'other') return undefined
    let text: string
    try { text = await readFile(l.file, 'utf8') } catch { return undefined }
    if (!names.some((n) => text.includes(n))) return undefined
    const session = l.parse(text)
    parsed.set(l.file, { mtimeMs: st.mtimeMs, size: st.size, session })
    await breathe()
    return session
  }

  /** A copy with only the edits made in this repository or a clone of it. A clone's edits are marked: they match by
   *  the end of their path. An edit whose folder isn't known can't be placed, so it's left out. */
  const ownEdits = async (s: Session): Promise<Session> => {
    const edits: SessionEdit[] = []
    for (const e of s.edits) {
      if (!isAbsolute(e.file) && !s.cwd) continue
      const abs = isAbsolute(e.file) ? e.file : resolve(s.cwd, e.file)
      if (inside(abs, o.repo)) edits.push(e)
      else if (await check(dirname(abs)) === 'same') edits.push({ ...e, clone: true })
    }
    return { ...s, prompts: [...s.prompts], edits }
  }

  const out: Session[] = []
  const subagents: { parent: string; s: Session }[] = []
  for (const l of logs) {
    const s = await read(l)
    if (!s) continue
    const own = await ownEdits(s)
    if (l.parent) subagents.push({ parent: l.parent, s: own })
    else out.push(own)
  }
  // A subagent's edits belong to the prompt its parent session was working on at the time.
  for (const { parent, s } of subagents) {
    const p = out.find((x) => x.agent === 'claude' && x.id === parent)
    if (!p) continue
    for (const e of s.edits) {
      const before = e.at ? p.prompts.filter((x) => x.at && x.at <= e.at!).length - 1 : p.prompts.length - 1
      p.edits.push({ ...e, prompt: before })
    }
  }
  // Copilot can log one edit twice (a tool call and its edit part): drop exact repeats.
  for (const s of out) {
    const seen = new Set<string>()
    s.edits = s.edits.filter((e) => {
      const k = JSON.stringify([e.file, e.prompt, e.added, e.removed])
      return !seen.has(k) && (seen.add(k), true)
    })
  }
  return out.filter((s) => s.edits.length)
}

/** The changed file an edit was made to, if any. */
function targetOf(e: SessionEdit, cwd: string, repo: string, paths: string[]): string | undefined {
  if (!isAbsolute(e.file) && !cwd) return undefined
  const abs = slash(isAbsolute(e.file) ? e.file : resolve(cwd, e.file))
  const root = slash(repo)
  const exact = paths.find((p) => abs === `${root}/${p}`)
  if (exact || !e.clone) return exact
  // Made in another clone of this repository (checked by readSessions): the longest changed path it ends with.
  return paths.filter((p) => abs.endsWith(`/${p}`)).sort((a, b) => b.length - a.length)[0]
}

/** Which prompt wrote each change, and which changes no agent session wrote. Pure: sessions and diff in. */
export function attribute(sessions: Session[], repo: string, files: DiffFile[]): Attribution {
  const paths = files.map((f) => f.path)
  const ordered = [...sessions].sort((a, b) => (a.prompts[0]?.at ?? '').localeCompare(b.prompts[0]?.at ?? ''))
  // Every edit to a changed file, oldest first, with the prompt that asked for it.
  const byFile = new Map<string, { added: Set<string>; removed: Set<string>; deleted?: boolean; noRemoved?: boolean; key: string }[]>()
  ordered.forEach((s, si) => {
    for (const e of s.edits) {
      const path = targetOf(e, s.cwd, repo, paths)
      if (!path) continue
      const list = byFile.get(path) ?? []
      list.push({ added: new Set(e.added), removed: new Set(e.removed), deleted: e.deleted, noRemoved: e.noRemoved, key: `${si}:${Math.max(e.prompt, 0)}` })
      byFile.set(path, list)
    }
  })

  const used = new Map<string, number>() // prompt key → how many files it changed
  const results = new Map<string, { blocks: Record<string, string | null>; extra: Record<string, string[]>; matched: number; total: number; keys: Set<string> }>()
  let anyMatch = false
  for (const f of files) {
    const edits = byFile.get(f.path) ?? []
    const r = { blocks: {} as Record<string, string | null>, extra: {} as Record<string, string[]>, matched: 0, total: 0, keys: new Set<string>() }
    for (const b of f.blocks) {
      const votes = new Map<string, number>()
      let total = 0
      const unmatched: string[] = []
      // An edit logged without what it replaced can't vouch for removed lines, nor count them against the agent.
      const blindRemoved = edits.some((e) => e.noRemoved)
      const vote = (line: string, side: 'added' | 'removed') => {
        const l = norm(line)
        if (!significant(l)) return
        if (side === 'removed' && blindRemoved && !edits.some((e) => e.removed.has(l) || e.deleted)) return
        total++
        if (side === 'added') unmatched.push(l)
        // The latest edit that wrote (or removed) this line made the change.
        for (let i = edits.length - 1; i >= 0; i--) {
          if (edits[i][side].has(l) || (side === 'removed' && edits[i].deleted)) {
            votes.set(edits[i].key, (votes.get(edits[i].key) ?? 0) + 1)
            if (side === 'added') unmatched.pop()
            return
          }
        }
      }
      for (const l of b.added) vote(l, 'added')
      for (const l of b.removed) vote(l, 'removed')
      const best = [...votes].sort((x, y) => y[1] - x[1])[0]?.[0]
      const matched = [...votes.values()].reduce((s, v) => s + v, 0)
      const own = best !== undefined && total > 0 && matched / total >= MATCH
      r.blocks[b.id] = own ? best : null
      // Lines in the agent's change that it didn't write: easy to miss, since the rest of the change is the agent's.
      if (own && unmatched.length) r.extra[b.id] = unmatched.slice(0, 5)
      // Every prompt that wrote a line of the file counts for it, even where another wrote most of the change.
      for (const k of votes.keys()) r.keys.add(k)
      if (own) anyMatch = true
      r.matched += matched
      r.total += total
    }
    for (const k of r.keys) used.set(k, (used.get(k) ?? 0) + 1)
    results.set(f.path, r)
  }
  if (!anyMatch) return { prompts: [], files: new Map() }

  // Every prompt of the sessions that wrote part of this change, in the order they were asked.
  const involved = new Set([...used.keys()].map((k) => Number(k.split(':')[0])))
  const ids = new Map<string, string>()
  const prompts: AgentPrompt[] = []
  ordered.forEach((s, si) => {
    if (!involved.has(si)) return
    s.prompts.forEach((p, pi) => {
      const id = `P${prompts.length + 1}`
      ids.set(`${si}:${pi}`, id)
      prompts.push({ id, agent: s.agent, text: p.text, at: p.at, session: s.id, files: used.get(`${si}:${pi}`) ?? 0 })
    })
  })
  const out = new Map<string, FileAsk>()
  for (const [path, r] of results) {
    const blocks: Record<string, string | null> = {}
    for (const [b, k] of Object.entries(r.blocks)) blocks[b] = k ? ids.get(k) ?? null : null
    const promptIds = prompts.filter((p) => [...r.keys].some((k) => ids.get(k) === p.id)).map((p) => p.id)
    out.set(path, { prompts: promptIds, blocks, fromAgent: r.total ? Math.min(1, r.matched / r.total) : 0,
      ...(Object.keys(r.extra).length ? { extra: r.extra } : {}) })
  }
  return { prompts, files: out }
}
