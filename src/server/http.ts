// HTTP API + static UI. node:http only.
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { readFile } from 'node:fs/promises'
import { existsSync, statSync } from 'node:fs'
import { extname, join, sep } from 'node:path'
import * as review from './review.ts'
import * as db from './store.ts'
import { AiOffError, queueStats } from './agent.ts'

type Handler = (p: Record<string, string>, q: URLSearchParams, body: any) => unknown
const routes: [string, RegExp, Handler][] = []
function route(method: string, path: string, h: Handler) {
  routes.push([method, new RegExp('^' + path.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'), h])
}

export interface ServerInfo { name: string; version: string; pid: number }

export function defineRoutes(info: ServerInfo) {
  route('GET', '/api/health', () => info)
  route('GET', '/api/recent', () => db.recent())
  route('GET', '/api/queue', () => queueStats())
  route('GET', '/api/branches', (_, q) => review.branches(q.get('repo') ?? ''))
  route('POST', '/api/reviews', (_, __, b) => review.openReview(b))
  route('GET', '/api/reviews/:key', (p) => review.getReview(p.key))
  route('GET', '/api/reviews/:key/file', (p, q) => review.fileView(p.key, q.get('path') ?? ''))
  route('GET', '/api/reviews/:key/hover', (p, q) =>
    review.hover(p.key, q.get('file') ?? '', q.get('symbol') ?? '', q.get('generate') === '1'))
  route('PATCH', '/api/reviews/:key/files', (p, _, b) => review.setFile(p.key, b.path, b))
  route('POST', '/api/reviews/:key/decision', (p, _, b) => review.decide(p.key, b.decision))
  route('POST', '/api/reviews/:key/retry', (p) => review.retryAi(p.key))
  route('GET', '/api/reviews/:key/threads', (p) => review.listThreads(p.key))
  route('POST', '/api/reviews/:key/ask', (p, _, b) => review.ask(p.key, b))
  route('POST', '/api/reviews/:key/ask-prompt', (p, _, b) => review.askPrompt(p.key, b))
  route('GET', '/api/reviews/:key/flows', (p) => review.listFlows(p.key))
  route('POST', '/api/reviews/:key/flows', (p, _, b) => review.flow(p.key, b.question, b.answer))
  route('POST', '/api/reviews/:key/flow-prompt', (p, _, b) => review.flowPrompt(p.key, b.question))
  route('POST', '/api/reviews/:key/why', (p, _, b) => review.why(p.key, String(b.path ?? ''), b.answer))
  route('POST', '/api/reviews/:key/why-prompt', (p, _, b) => review.whyPrompt(p.key, String(b.path ?? '')))
  route('POST', '/api/reviews/:key/chat-answer', (p, _, b) => review.loadChatAnswer(p.key, typeof b.text === 'string' ? { text: b.text, from: String(b.from ?? 'answer') } : undefined))
}

async function readBody(req: IncomingMessage): Promise<any> {
  let s = ''
  for await (const c of req) s += c
  return s ? JSON.parse(s) : {}
}

function send(res: ServerResponse, status: number, data: unknown) {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
  res.end(JSON.stringify(data ?? null))
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.woff': 'font/woff',
}

async function serveStatic(dist: string, path: string, res: ServerResponse) {
  let file = join(dist, decodeURIComponent(path))
  if (!file.startsWith(dist + sep) || !existsSync(file) || !statSync(file).isFile()) file = join(dist, 'index.html')
  if (!existsSync(file)) {
    res.writeHead(404).end('UI not built. Run `npm run build`.')
    return
  }
  // Asset names carry no content hash, so never cache long: an upgrade must load the new UI.
  res.writeHead(200, {
    'content-type': MIME[extname(file)] ?? 'application/octet-stream',
    'cache-control': 'no-cache',
  })
  res.end(await readFile(file))
}

/** Start the server. Resolves with the bound port, or rejects (e.g. EADDRINUSE). */
export function listen(opts: { host: string; port: number; dist: string }): Promise<{ port: number; close: () => void }> {
  const server = createServer(async (req, res) => {
    // Only answer requests addressed to this machine by name/IP (blocks DNS rebinding from websites).
    const host = (req.headers.host ?? '').replace(/:\d+$/, '')
    if (!['127.0.0.1', 'localhost', '[::1]', opts.host].includes(host)) {
      res.writeHead(403).end('forbidden host')
      return
    }
    const url = new URL(req.url ?? '/', 'http://x')
    if (!url.pathname.startsWith('/api/')) return serveStatic(opts.dist, url.pathname, res)
    // Writes must be JSON: browsers can't send that cross-site without a CORS preflight, which we never allow.
    if (req.method !== 'GET' && !(req.headers['content-type'] ?? '').startsWith('application/json')) {
      return send(res, 415, { error: 'expected application/json' })
    }
    for (const [method, re, h] of routes) {
      const m = req.method === method && url.pathname.match(re)
      if (!m) continue
      try {
        if (m.groups?.key) await review.ensureOpen(m.groups.key)
        return send(res, 200, await h(m.groups ?? {}, url.searchParams, await readBody(req)))
      } catch (e) {
        const err = e as Error & { status?: number }
        if ((!err.status || err.status >= 500) && !(e instanceof AiOffError)) console.error(`[api] ${req.method} ${url.pathname}: ${err.message}`)
        return send(res, err.status ?? 500, { error: err.message })
      }
    }
    send(res, 404, { error: 'not found' })
  })
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(opts.port, opts.host, () => {
      const addr = server.address()
      resolve({ port: typeof addr === 'object' && addr ? addr.port : opts.port, close: () => server.close() })
    })
  })
}
