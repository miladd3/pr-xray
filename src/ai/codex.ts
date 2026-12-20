// One call to the Codex CLI: `codex exec`.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { cacheDir } from '../store/paths.ts'
import { aiError, log, parseStructured, run, type AgentCall, type AgentResult } from './runner.ts'

export const CODEX_BIN = process.env.PR_XRAY_CODEX_BIN ?? 'codex'

const CODEX_MODEL = process.env.PR_XRAY_CODEX_MODEL

/** OpenAI structured output wants every object closed. */
function strictSchema(s: any): any {
  if (Array.isArray(s)) return s.map(strictSchema)
  if (!s || typeof s !== 'object') return s
  const out: any = {}
  for (const [k, v] of Object.entries(s)) out[k] = strictSchema(v)
  if (out.type === 'object') out.additionalProperties = false
  return out
}

export async function execCodex<T>(call: AgentCall): Promise<AgentResult<T>> {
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
