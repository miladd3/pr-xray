// Chat mode: no AI CLI on this machine, so the user's own AI chat (e.g. GitHub Copilot in VS Code) does the AI work.
// - Summaries, importance and labels: pr-xray writes a task file; the chat agent that started pr-xray writes the
//   answer as JSON; running the same pr-xray command again loads it.
// - Ask and Flow: the page builds a prompt for the user to paste into their chat, and takes the answer back.
// The prompts and rules here are shared with the AI CLI path, so both modes ask the same thing.
// Everything here is pure text in, text out; review.ts does the state and file I/O.

export interface Overview {
  overall: string
  boringSummary: string
  files: { path: string; summary: string; risky: boolean; reason: string; why: string }[]
}

export interface Label { file: string; symbol: string; word: string; sentence: string }

export interface TaskSymbol { file: string; name: string; kind: string; change: string; startLine: number; endLine: number; code: string }

/** Why a file is part of the change, for someone who doesn't know the code. */
export const WHY_RULES = `- 2-4 short sentences in simple words that a non-expert can follow. No jargon; if a code name is needed, say what it is.
- Tie it to the goal of the change (the intent): what this file does for that goal, and what would be missing or broken without it.
- If the file seems unrelated to the intent, say so plainly.`

export const OVERVIEW_RULES = `- overall: 1-2 sentences on what this change does.
- boringSummary: one line summarizing all files classed boring, e.g. "added 3 DTOs, updated 2 tests".
- files: for EVERY changed file:
  - summary: max 12 words.
  - risky: true only if a reviewer must look: security/auth, money, data loss, public API change, behaviour change not described in the intent.
  - reason: short, empty if not risky.
  - why: why this change needed this file, i.e. why it was changed, created or deleted.
${WHY_RULES.replace(/^/gm, '    ')}`

export const LABEL_RULES = `For each symbol give:
- word: ONE lowercase verb or noun saying what it does (e.g. pays, validates, retries, config, dto).
- sentence: one plain sentence (max 20 words) on what it does. No filler, no "This function".`

const FLOW_RULES = `Answer as a short numbered path through the code (max 10 steps), in the order things run.
Rules:
- Every step cites file (repo-relative path) and symbol (the function/method/class name exactly as defined, no parentheses).
- Each step must be called by an earlier step's symbol, or be a return to an earlier step.
- text: one plain line, max 15 words, say what happens. No filler.
- Prefer the code as changed by this change.`

const fence = (code: string) => {
  const ticks = code.match(/`{3,}/g)?.reduce((m, t) => Math.max(m, t.length + 1), 3) ?? 3
  return `${'`'.repeat(ticks)}\n${code}\n${'`'.repeat(ticks)}`
}

interface FileLine { path: string; status: string; additions: number; deletions: number; ruleClass: string; generated?: boolean }

/** One line per changed file, with the class the repo's rules gave it. */
export const fileList = (files: FileLine[]) =>
  files.map((f) => `- ${f.path} (${f.status}, +${f.additions} -${f.deletions}, ${f.generated
    ? 'generated build output, not in the diff: summarize it as rebuilt output, never risky'
    : `rule: ${f.ruleClass}`})`).join('\n')

export function taskMarkdown(t: {
  title: string
  answerFile: string
  rerun: string
  intent: string
  files: FileLine[]
  symbols: TaskSymbol[]
  moreSymbols: number
  diff: string
  diffCut: boolean
}): string {
  // Placeholders, not this change's names, so the example can't be copied as an answer.
  const example = {
    overall: '<what the change does, 1-2 sentences>',
    boringSummary: '<one line about the boring files>',
    files: [{ path: '<changed file path>', summary: '<max 12 words>', risky: false, reason: '', why: '<2-4 simple sentences>' }],
    labels: [{ file: '<file as listed>', symbol: '<symbol as listed>', word: '<one word>', sentence: '<one sentence>' }],
  }
  return `# pr-xray task: summarize and label ${t.title}

pr-xray shows a review page for this change. Nothing on this machine can run AI for it, so you (the AI chat agent) write
the summaries and labels. Read everything below, then write ONE JSON file to:

    ${t.answerFile}

Then run this command, so the page loads your answer (the page updates by itself):

    ${t.rerun}

If that command prints \`pr-xray: error:\`, fix the JSON file as it says and run the command again.
If you can't write to that path (e.g. your editor limits you to the workspace), write the JSON anywhere you can and
add its path to the command: \`... load <key> <your-file>\`. Delete that file afterwards if it's inside the repo.

## What to write

A JSON object, nothing else in the file:

${fence(JSON.stringify(example, null, 2))}

${OVERVIEW_RULES}
- labels: one entry for EVERY symbol listed under "Symbols to label", with file and symbol exactly as listed.
${LABEL_RULES.replace(/^For each symbol give:\n/, '')}

Be short and concrete, plain words. Judge from the code and the diff below; you may also read the repository.
Don't edit any file except the answer file.

## Intent (commit messages)

${t.intent}

## Changed files (${t.files.length})

${fileList(t.files)}

## Symbols to label (${t.symbols.length})

${t.symbols.length ? t.symbols.map((s) => `### ${s.file} :: ${s.name} (${s.kind}, ${s.change}, lines ${s.startLine}-${s.endLine})\n${fence(s.code)}`).join('\n\n') : '(none: write "labels": [])'}
${t.moreSymbols ? `\n${t.moreSymbols} more changed symbols stay unlabeled; don't label them.\n` : ''}
## Diff${t.diffCut ? ' (cut short: read the changed files for the rest)' : ''}

${fence(t.diff)}
`
}

export class AnswerError extends Error {
  status = 400
}

const isStr = (v: unknown) => typeof v === 'string'
const sample = (xs: string[]) => (xs.length > 8 ? `${xs.slice(0, 8).join(', ')} and ${xs.length - 8} more` : xs.join(', '))

/** Check the chat agent's answer against what the task asked for. Throws AnswerError with what to fix. */
export function validateAnswer(text: string, expect: { files: string[]; symbols: { file: string; name: string }[] }): { overview: Overview; labels: Label[] } {
  let raw: any
  try {
    raw = JSON.parse(text.replace(/^﻿/, '').trim().replace(/^```(?:json)?\s*|\s*```$/g, ''))
  } catch (e) {
    throw new AnswerError(`it is not valid JSON (${(e as Error).message})`)
  }
  const problems: string[] = []
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new AnswerError('it must be one JSON object with overall, boringSummary, files and labels')
  if (!isStr(raw.overall) || !raw.overall.trim()) problems.push('"overall" must be a non-empty string')
  if (!isStr(raw.boringSummary)) problems.push('"boringSummary" must be a string')

  const files: Overview['files'] = []
  if (!Array.isArray(raw.files)) problems.push('"files" must be an array')
  else {
    const bad: string[] = []
    for (const [i, f] of raw.files.entries()) {
      if (!f || !isStr(f.path) || !isStr(f.summary) || typeof f.risky !== 'boolean' || (f.reason !== undefined && !isStr(f.reason)) || !isStr(f.why) || !f.why.trim()) {
        bad.push(`files[${i}]`)
        continue
      }
      if (expect.files.includes(f.path)) files.push({ path: f.path, summary: f.summary.trim(), risky: f.risky, reason: (f.reason ?? '').trim(), why: f.why.trim() })
    }
    if (bad.length) problems.push(`${sample(bad)} must each have path (string), summary (string), risky (true or false), reason (string) and why (non-empty string)`)
    const missing = expect.files.filter((p) => !files.some((f) => f.path === p))
    if (missing.length && !bad.length) problems.push(`"files" has no entry for: ${sample(missing)}`)
  }

  const labels: Label[] = []
  if (!Array.isArray(raw.labels)) problems.push('"labels" must be an array')
  else {
    const bad: string[] = []
    for (const [i, l] of raw.labels.entries()) {
      if (!l || !isStr(l.file) || !isStr(l.symbol) || !isStr(l.word) || !isStr(l.sentence) || !l.word.trim()) {
        bad.push(`labels[${i}]`)
        continue
      }
      const word = l.word.trim().split(/\s+/)[0].toLowerCase()
      labels.push({ file: l.file.replace(/^\.?\//, ''), symbol: l.symbol.trim(), word, sentence: l.sentence.trim() })
    }
    if (bad.length) problems.push(`${sample(bad)} must each have file, symbol, word and sentence (all strings)`)
    const missing = expect.symbols.filter((s) => !labels.some((l) => l.file === s.file && l.symbol === s.name))
    if (missing.length && !bad.length) problems.push(`"labels" has no entry for: ${sample(missing.map((s) => `${s.file} :: ${s.name}`))}`)
  }
  if (problems.length) throw new AnswerError(problems.join('; '))
  return { overview: { overall: raw.overall.trim(), boringSummary: raw.boringSummary.trim(), files }, labels }
}

/** What every pasted prompt says about where the code is. */
function whereCode(sha: string, checkout?: string) {
  return `The code is the version in the change being reviewed (commit ${sha.slice(0, 12)}); the files open in your editor may be a different version.${
    checkout ? ` The whole repository at that commit is checked out read-only at ${checkout} if you need to read more.` : ''} Don't edit any file.`
}

/** A question about a symbol: the first message to an AI CLI, or a prompt to paste into a chat (`forChat`). */
export function askPrompt(a: {
  symbol: string; file: string; context: string; question: string
  forChat?: { sha: string; checkout?: string; earlier: { role: 'user' | 'assistant'; text: string }[] }
}): string {
  const c = a.forChat
  const earlier = c?.earlier.length
    ? `\n\nEarlier in this conversation about \`${a.symbol}\`:\n${c.earlier.map((m) => `${m.role === 'user' ? 'Q' : 'A'}: ${m.text}`).join('\n\n')}`
    : ''
  return `I'm reviewing a code change and have a question about \`${a.symbol}\` in ${a.file}.
${c ? `Answer briefly and concretely: plain words, short paragraphs or bullets, cite file:line.\n${whereCode(c.sha, c.checkout)}\n` : ''}
${a.context}${earlier}

Question: ${a.question}`
}

/** Why one file is part of the change. Used for an on-demand answer, by an AI CLI or pasted into a chat. */
export function whyPrompt(a: { path: string; status: string; intent: string; changedFiles: string[]; fileDiff: string; forChat?: { sha: string; checkout?: string } }): string {
  const verb = a.status === 'added' ? 'created' : a.status === 'deleted' ? 'deleted' : 'changed'
  return `I'm reviewing a code change. Explain in simple words why ${a.path} was ${verb} by it.
${a.forChat ? `${whereCode(a.forChat.sha, a.forChat.checkout)}\n` : ''}
${WHY_RULES}
Reply with only the explanation, no heading.

Intent of the change (commit messages):
${a.intent}

All changed files: ${a.changedFiles.join(', ')}

Diff of ${a.path}:
${fence(a.fileDiff || '(no diff text)')}`
}

/** A flow question: for an AI CLI (answers in structured output), or a prompt to paste into a chat (`forChat`). */
export function flowPrompt(a: { question: string; intent: string; changedFiles: string[]; forChat?: { sha: string; checkout?: string } }): string {
  const c = a.forChat
  return `${c ? `Trace the runtime flow through this code for a reviewer. Read the code to be sure.
${whereCode(c.sha, c.checkout)}

` : ''}Question: ${a.question}

${FLOW_RULES}
${c ? `
Reply with only one JSON code block in this shape, nothing else:

\`\`\`json
{"steps": [{"text": "Checkout form posts the cart", "file": "src/checkout.ts", "symbol": "submitOrder"}]}
\`\`\`
` : ''}
Intent of the change:
${a.intent}

Changed files: ${a.changedFiles.join(', ')}`
}

/** Steps out of a pasted flow answer: a JSON block, a bare JSON object or array, with or without chat text around it. */
export function parseFlowAnswer(text: string): { text: string; file: string; symbol: string }[] {
  const candidates: string[] = []
  for (const m of text.matchAll(/```(?:json)?\s*([\s\S]*?)```/g)) candidates.push(m[1])
  const obj = text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)
  const arr = text.slice(text.indexOf('['), text.lastIndexOf(']') + 1)
  candidates.push(text, obj, arr)
  for (const c of candidates) {
    let v: any
    try { v = JSON.parse(c.trim()) } catch { continue }
    const steps = Array.isArray(v) ? v : v?.steps
    if (!Array.isArray(steps)) continue
    const ok = steps.filter((s: any) => s && isStr(s.file) && isStr(s.symbol)).map((s: any) => ({ text: isStr(s.text) ? s.text : '', file: s.file, symbol: s.symbol }))
    if (ok.length) return ok.slice(0, 20)
  }
  throw new AnswerError('no steps found in the answer. Paste the JSON block the chat replied with: {"steps": [{"text", "file", "symbol"}, …]}')
}
