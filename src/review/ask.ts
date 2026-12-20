// Ask: questions about a change, a file or a name, answered by the AI CLI with the code around it.
import * as db from '../store/store.ts'
import type { Def } from '../diff/symbols.ts'
import { runAgent } from '../ai/runner.ts'
import * as prompts from '../ai/prompts.ts'
import { fileDiff, getReview, intent, requireAi, state, type State } from './state.ts'
import { fileNotes } from './cache.ts'
import { worktree } from './worktree.ts'
import type { AskTarget, AskThread } from '../shared/types.ts'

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
export function askAbout(st: State, t: AskTarget): { subject: string; context: string } {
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

export interface Question extends AskTarget { threadId?: number; question: string }

/** Ask the AI CLI. (Without one, legacy-handoff/paste.ts keeps the answer the user pasted from their own chat.) */
export async function ask(key: string, input: Question): Promise<AskThread> {
  const st = state(key)
  requireAi()
  const id = input.threadId ?? db.createThread(key, input)
  const t = db.thread(id)!
  const messages = [...t.messages, { role: 'user' as const, text: input.question, at: new Date().toISOString() }]
  db.saveThread(id, messages)

  // A follow-up resumes the session, which already has the context.
  const prompt = t.sessionId ? input.question
    : prompts.askPrompt({ ...askAbout(st, input), question: input.question })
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
