// Runs the user's own logged-in AI CLI: `claude -p` (claude.ts) or `codex exec` (codex.ts). No tokens are read or
// stored here; login is checked with each CLI's own status command.
// A small queue keeps interactive requests (ask, explain) ahead of background passes.
import { spawn } from 'node:child_process'
import { CLAUDE_BIN, execClaude } from './claude.ts'
import { CODEX_BIN, execCodex } from './codex.ts'
import type { AiBackend } from '../shared/types.ts'

export type Priority = 'interactive' | 'background'

export interface AgentCall {
  prompt: string
  cwd: string
  /** 'fast' for summaries and notes, 'smart' for ask. */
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

let backend: AiBackend = 'none'

export const aiBackend = () => backend

export function childEnv() {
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

export function run(bin: string, args: string[], cwd: string, input: string): Promise<{ code: number | null; out: string; err: string }> {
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

export function parseStructured<T>(text: string, bin: string): T {
  try {
    return JSON.parse(text.replace(/^```(?:json)?\s*|\s*```$/g, '')) as T
  } catch {
    throw new Error(`${bin} did not return structured output`)
  }
}

/** The error for a failed AI call, worded for the case users hit most: their plan's limit. */
export function aiError(bin: string, msg: string) {
  return new Error(/usage limit|rate limit|quota|limit reached|too many requests/i.test(msg) ? `Plan limit reached: ${msg}` : `${bin} error: ${msg}`)
}

export function log(msg: string) {
  if (process.env.PR_XRAY_QUIET !== '1') console.log(`[ai] ${msg}`)
}
