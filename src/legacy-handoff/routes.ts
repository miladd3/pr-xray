// The API routes of the legacy handoff: prompts to paste into the user's own AI chat, the answers pasted back, and
// the task answer the chat agent wrote.
import { route } from '../server/http.ts'
import { loadChatAnswer } from './task.ts'
import * as paste from './paste.ts'

export function defineLegacyRoutes() {
  route('POST', '/api/reviews/:key/ask-prompt', (p, _, b) => paste.askPrompt(p.key, b))
  route('POST', '/api/reviews/:key/why-prompt', (p, _, b) => paste.whyPrompt(p.key, String(b.path ?? '')))
  route('POST', '/api/reviews/:key/notes-prompt', (p, _, b) => paste.explainPrompt(p.key, String(b.path ?? '')))
  route('POST', '/api/reviews/:key/chat-answer', (p, _, b) => loadChatAnswer(p.key, typeof b.text === 'string' ? { text: b.text, from: String(b.from ?? 'answer') } : undefined))
}
