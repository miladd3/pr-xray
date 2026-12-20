// One call to the Claude Code CLI: `claude -p`.
import { aiError, log, parseStructured, run, type AgentCall, type AgentResult } from './runner.ts'

export const CLAUDE_BIN = process.env.PR_XRAY_CLAUDE_BIN ?? 'claude'

const CLAUDE_MODELS = { fast: process.env.PR_XRAY_MODEL_FAST ?? 'haiku', smart: process.env.PR_XRAY_MODEL_SMART ?? 'sonnet' }

export async function execClaude<T>(call: AgentCall): Promise<AgentResult<T>> {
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
