// Runs the user's own logged-in AI CLI: `claude -p` or `codex exec`. No tokens are read or stored here;
// login is checked with each CLI's own status command.
// A small queue keeps interactive requests (hover, ask, flow) ahead of background passes.
import { spawn } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { cacheDir } from './paths.ts'
import type { AiBackend } from '../shared/types.ts'

export type Priority = 'interactive' | 'background'

export interface AgentCall {
  prompt: string
  cwd: string
  /** 'fast' for summaries and notes, 'smart' for ask and flow. */
  tier: 'fast' | 'smart'
  /** Let the agent read files in `cwd`. Without it, all context is in the prompt. */
  readFiles?: boolean
  schema?: object
  resume?: string
  systemPrompt?: string
  priority: Priority
  /** Keep the session so a follow-up can resume it. */
  persist?: boolean
}

export interface AgentResult<T = unknown> {
  text: string
  data: T
  sessionId: string
  tokens: number
}

export class AiOffError extends Error {
  status = 503
}

export const ENABLE_AI =
  'AI is off (PR_XRAY_AI=none). Unset it to use your logged-in `claude` or `codex` CLI, or your own AI chat.'

const CLAUDE_BIN = process.env.PR_XRAY_CLAUDE_BIN ?? 'claude'
const CODEX_BIN = process.env.PR_XRAY_CODEX_BIN ?? 'codex'
const CLAUDE_MODELS = { fast: process.env.PR_XRAY_MODEL_FAST ?? 'haiku', smart: process.env.PR_XRAY_MODEL_SMART ?? 'sonnet' }
const CODEX_MODEL = process.env.PR_XRAY_CODEX_MODEL

let backend: AiBackend = 'none'
export const aiBackend = () => backend

function childEnv() {
  const env = { ...process.env }
  delete env.CLAUDECODE // allow nested `claude -p` when pr-xray itself was started by Claude Code
  return env
}

/** Exit code of a short status command, or -1 if the binary is missing. */
function exitCode(bin: string, args: string[], timeoutMs = 15000): Promise<number> {
  return new Promise((resolve) => {
    const p = spawn(bin, args, { stdio: 'ignore', env: childEnv() })
    const t = setTimeout(() => p.kill(), timeoutMs)
    p.on('error', () => { clearTimeout(t); resolve(-1) })
    p.on('close', (code) => { clearTimeout(t); resolve(code ?? -1) })
  })
}

/** Pick the backend: PR_XRAY_AI if set, else claude (if logged in), else codex (if logged in),
 *  else chat (the user's own AI chat fills in summaries and answers pasted prompts). */
export async function detectBackend(): Promise<AiBackend> {
  const forced = process.env.PR_XRAY_AI
  if (forced === 'claude' || forced === 'codex' || forced === 'chat' || forced === 'none') return (backend = forced)
  if ((await exitCode(CLAUDE_BIN, ['auth', 'status'])) === 0) return (backend = 'claude')
  if ((await exitCode(CODEX_BIN, ['login', 'status'])) === 0) return (backend = 'codex')
  return (backend = 'chat')
}

/** True when pr-xray runs an AI CLI itself. */
export const hasCli = () => backend === 'claude' || backend === 'codex'

const MAX_PARALLEL = Number(process.env.PR_XRAY_MAX_PARALLEL ?? 3)
let running = 0
const waiting: { priority: Priority; start: () => void }[] = []

function pump() {
  while (running < MAX_PARALLEL && waiting.length) {
    const i = waiting.findIndex((w) => w.priority === 'interactive')
    const [next] = waiting.splice(i >= 0 ? i : 0, 1)
    running++
    next.start()
  }
}

export function runAgent<T = unknown>(call: AgentCall): Promise<AgentResult<T>> {
  if (!hasCli()) return Promise.reject(new AiOffError(ENABLE_AI))
  return new Promise((resolve, reject) => {
    waiting.push({
      priority: call.priority,
      start: () =>
        (backend === 'codex' ? execCodex<T>(call) : execClaude<T>(call))
          .then(resolve, reject)
          .finally(() => {
            running--
            pump()
          }),
    })
    pump()
  })
}

function run(bin: string, args: string[], cwd: string, input: string): Promise<{ code: number | null; out: string; err: string }> {
  return new Promise((resolve, reject) => {
    const proc = spawn(bin, args, { cwd, env: childEnv() })
    let out = ''
    let err = ''
    proc.stdout.on('data', (c) => (out += c))
    proc.stderr.on('data', (c) => (err += c))
    proc.on('error', (e) => reject(new Error(`could not start ${bin}: ${e.message}`)))
    proc.on('close', (code) => resolve({ code, out, err }))
    proc.stdin.end(input)
  })
}

function parseStructured<T>(text: string, bin: string): T {
  try {
    return JSON.parse(text.replace(/^```(?:json)?\s*|\s*```$/g, '')) as T
  } catch {
    throw new Error(`${bin} did not return structured output`)
  }
}

/** OpenAI structured output wants every object closed. */
function strictSchema(s: any): any {
  if (Array.isArray(s)) return s.map(strictSchema)
  if (!s || typeof s !== 'object') return s
  const out: any = {}
  for (const [k, v] of Object.entries(s)) out[k] = strictSchema(v)
  if (out.type === 'object') out.additionalProperties = false
  return out
}

/** The error for a failed AI call, worded for the case users hit most: their plan's limit. */
function aiError(bin: string, msg: string) {
  return new Error(/usage limit|rate limit|quota|limit reached|too many requests/i.test(msg) ? `Plan limit reached: ${msg}` : `${bin} error: ${msg}`)
}

async function execClaude<T>(call: AgentCall): Promise<AgentResult<T>> {
  const tools = call.readFiles ? ['Read', 'Grep', 'Glob'] : []
  const model = CLAUDE_MODELS[call.tier]
  const args = [
    '-p',
    '--output-format', 'json',
    '--model', model,
    // Summaries and notes don't need long thinking, which would cost several times the answer itself.
    ...(call.tier === 'fast' ? ['--effort', 'low'] : []),
    '--setting-sources', '',
    '--strict-mcp-config',
    '--tools', tools.join(','),
  ]
  if (tools.length) args.push('--allowedTools', ...tools)
  if (call.schema) args.push('--json-schema', JSON.stringify(call.schema))
  if (call.resume) args.push('--resume', call.resume)
  if (call.systemPrompt) args.push('--append-system-prompt', call.systemPrompt)
  if (!call.persist && !call.resume) args.push('--no-session-persistence')

  const started = Date.now()
  const { code, out, err } = await run(CLAUDE_BIN, args, call.cwd, call.prompt)
  let parsed: Record<string, any>
  try {
    parsed = JSON.parse(out)
  } catch {
    throw new Error(`claude exited ${code}: ${(err || out).trim().slice(0, 300)}`)
  }
  const text: string = parsed.result ?? ''
  if (parsed.is_error) {
    const msg = text || parsed.subtype || 'unknown error'
    throw aiError('claude', msg)
  }
  const u = parsed.usage ?? {}
  const tokens = (u.input_tokens ?? 0) + (u.output_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0)
  log(`claude ${model} ${call.priority} ${Date.now() - started}ms ${tokens} tok (${u.output_tokens ?? 0} out, ${u.cache_read_input_tokens ?? 0} cached)`)
  let data = parsed.structured_output
  if (call.schema && data === undefined) data = parseStructured(text, 'claude')
  return { text, data: data as T, sessionId: parsed.session_id, tokens }
}

async function execCodex<T>(call: AgentCall): Promise<AgentResult<T>> {
  const tmp = join(cacheDir, 'tmp', `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`)
  mkdirSync(tmp, { recursive: true })
  const lastFile = join(tmp, 'last.txt')
  const args = ['exec']
  if (call.resume) args.push('resume', call.resume)
  args.push(
    '--json',
    '--skip-git-repo-check',
    '-c', 'sandbox_mode="read-only"',
    '-c', `model_reasoning_effort="${call.tier === 'fast' ? 'low' : 'medium'}"`,
    '-o', lastFile,
  )
  if (!call.resume) args.push('-C', call.cwd)
  if (CODEX_MODEL) args.push('-m', CODEX_MODEL)
  if (!call.persist && !call.resume) args.push('--ephemeral')
  if (call.schema) {
    const schemaFile = join(tmp, 'schema.json')
    writeFileSync(schemaFile, JSON.stringify(strictSchema(call.schema)))
    args.push('--output-schema', schemaFile)
  }
  args.push('-')
  const instructions = call.readFiles
    ? 'You may read files in the working directory. Never edit files or run commands that change anything.'
    : 'All context you need is below. Do not run commands or read files; answer directly.'
  const prompt = `${call.systemPrompt ? `${call.systemPrompt}\n\n` : ''}${instructions}\n\n${call.prompt}`

  const started = Date.now()
  try {
    const { code, out, err } = await run(CODEX_BIN, args, call.cwd, prompt)
    let sessionId = call.resume ?? ''
    let text = ''
    let tokens = 0
    let failure = ''
    for (const line of out.split('\n')) {
      if (!line.startsWith('{')) continue
      let ev: Record<string, any>
      try { ev = JSON.parse(line) } catch { continue }
      if (ev.type === 'thread.started') sessionId = ev.thread_id
      else if (ev.type === 'item.completed' && ev.item?.type === 'agent_message') text = ev.item.text ?? text
      else if (ev.type === 'turn.completed') tokens = (ev.usage?.input_tokens ?? 0) + (ev.usage?.output_tokens ?? 0)
      else if (ev.type === 'turn.failed') failure = ev.error?.message ?? 'turn failed'
      else if (ev.type === 'error') failure = ev.message ?? failure
    }
    try { text = readFileSync(lastFile, 'utf8') || text } catch { /* no last message */ }
    if (failure || (code !== 0 && !text)) {
      const msg = failure || (err || out).trim().split('\n').pop() || `exited ${code}`
      if (/model.*not supported|model.*not found/i.test(msg))
        throw new Error(`codex error: ${msg} Set PR_XRAY_CODEX_MODEL to a model your plan supports.`)
      throw aiError('codex', msg)
    }
    log(`codex ${CODEX_MODEL ?? 'default'} ${call.priority} ${Date.now() - started}ms ${tokens} tok`)
    const data = call.schema ? parseStructured<T>(text, 'codex') : (undefined as T)
    return { text, data, sessionId, tokens }
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}

export function log(msg: string) {
  if (process.env.PR_XRAY_QUIET !== '1') console.log(`[ai] ${msg}`)
}
