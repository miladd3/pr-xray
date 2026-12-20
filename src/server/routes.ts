// The HTTP API: one line per route.
import * as review from '../review/state.ts'
import { retryAi } from '../review/passes.ts'
import { fileView } from '../review/file-view.ts'
import { ask } from '../review/ask.ts'
import { explain, why } from '../review/explain.ts'
import { route } from './http.ts'
import { defineLegacyRoutes } from '../legacy-handoff/routes.ts'
import * as paste from '../legacy-handoff/paste.ts'

export interface ServerInfo { name: string; version: string; pid: number }

export function defineRoutes(info: ServerInfo) {
  route('GET', '/api/health', () => info)
  route('POST', '/api/reviews', (_, __, b) => review.openReview(b))
  route('GET', '/api/reviews/:key', (p) => review.getReview(p.key))
  route('GET', '/api/reviews/:key/file', (p, q) => fileView(p.key, q.get('path') ?? ''))
  route('PATCH', '/api/reviews/:key/files', (p, _, b) => review.setFile(p.key, b.path, b))
  route('POST', '/api/reviews/:key/retry', (p) => retryAi(p.key))
  route('GET', '/api/reviews/:key/threads', (p) => review.listThreads(p.key))
  // With `answer`: the user pasted what their own AI chat said (legacy handoff). Without: ask the AI CLI.
  route('POST', '/api/reviews/:key/ask', (p, _, b) => (typeof b.answer === 'string' ? paste.saveAsk(p.key, b) : ask(p.key, b)))
  route('POST', '/api/reviews/:key/why', (p, _, b) => (typeof b.answer === 'string' ? paste.saveWhy(p.key, String(b.path ?? ''), b.answer) : why(p.key, String(b.path ?? ''))))
  route('POST', '/api/reviews/:key/notes', (p, _, b) => (typeof b.answer === 'string' ? paste.saveNotes(p.key, String(b.path ?? ''), b.answer) : explain(p.key, String(b.path ?? ''))))
  defineLegacyRoutes()
}
