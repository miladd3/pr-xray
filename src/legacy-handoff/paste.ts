// Legacy handoff for Ask and Explain: the page shows a prompt to paste into the user's own AI chat, and keeps the
// answer the user pastes back.
import * as db from '../store/store.ts'
import { aiBackend } from '../ai/runner.ts'
import * as prompts from '../ai/prompts.ts'
import { httpError, state } from '../review/state.ts'
import { askAbout, type Question } from '../review/ask.ts'
import { keepNotes, notesInput, whyInput } from '../review/explain.ts'
import { whyKey } from '../review/cache.ts'
import { parseNotesAnswer } from './answers.ts'
import { checkoutFor } from '../review/worktree.ts'
import type { AskThread, ChatPrompt, FileNotes } from '../shared/types.ts'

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

/** Chat mode: the prompt to paste into the user's own AI chat for a question. */
export function askPrompt(key: string, input: Question): ChatPrompt {
  const st = state(key)
  requireChat()
  const t = input.threadId ? db.thread(input.threadId) : undefined
  return { prompt: prompts.askPrompt({
    ...askAbout(st, input), question: input.question,
    forChat: { sha: st.headSha, checkout: checkoutFor(st), earlier: t?.messages ?? [] },
  }) }
}

/** Chat mode: the prompt to paste into the user's own AI chat to ask why a file changed. */
export function whyPrompt(key: string, path: string): ChatPrompt {
  const st = state(key)
  requireChat()
  return { prompt: prompts.whyPrompt({ ...whyInput(st, path), forChat: { sha: st.headSha, checkout: checkoutFor(st) } }) }
}

/** Chat mode: the prompt to paste into the user's own AI chat to explain a file's edits. */
export function explainPrompt(key: string, path: string): ChatPrompt {
  const st = state(key)
  requireChat()
  return { prompt: prompts.notesPrompt({ ...notesInput(st, path), forChat: { sha: st.headSha, checkout: checkoutFor(st) } }) }
}

/** Keep a question and the answer the user's own chat gave as a note. */
export function saveAsk(key: string, input: Question & { answer: string }): AskThread {
  state(key)
  const answer = pastedAnswer(input.answer)
  const id = input.threadId ?? db.createThread(key, input)
  const at = new Date().toISOString()
  db.saveThread(id, [...db.thread(id)!.messages, { role: 'user', text: input.question, at }, { role: 'assistant', text: answer, at }])
  return db.publicThreadById(id)
}

/** Keep the pasted answer to why the change needed a file. */
export function saveWhy(key: string, path: string, answer: string): { why: string } {
  whyInput(state(key), path)
  const text = pastedAnswer(answer)
  db.cacheSet(whyKey(key, path), text)
  return { why: text }
}

/** Keep the pasted notes on one file's edits (or a new file's key behaviors). */
export function saveNotes(key: string, path: string, answer: string): { notes: FileNotes } {
  const st = state(key)
  const input = notesInput(st, path)
  return { notes: keepNotes(st, path, input, parseNotesAnswer(pastedAnswer(answer))) }
}
