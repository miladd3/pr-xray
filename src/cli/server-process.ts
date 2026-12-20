// The background server as the CLI sees it: find the one that runs, start one, stop it.
import { readFileSync, rmSync, mkdirSync, writeFileSync } from 'node:fs'
import { UserError } from './target.ts'
import { cacheDir, NAME, serverFile } from '../store/paths.ts'
import { DEFAULT_PORT, DIST, HOST, IDLE_MINUTES, VERSION } from './config.ts'
import type { Review, ReviewRef } from '../shared/types.ts'

export interface ServerFile { pid: number; port: number; url: string; version: string; build?: string }

function readServerFile(): ServerFile | undefined {
  try {
    return JSON.parse(readFileSync(serverFile, 'utf8')) as ServerFile
  } catch {
    return undefined
  }
}

function alive(pid: number) {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

export async function api<T>(base: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(base + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(body === undefined ? 2000 : 120000),
  })
  const data = (await res.json()) as any
  if (!res.ok) throw new UserError(data?.error ?? `server returned ${res.status}`)
  return data as T
}

/** A pr-xray server already running from this cache dir, if it answers. */
export async function runningServer(): Promise<ServerFile | undefined> {
  const s = readServerFile()
  if (!s || !alive(s.pid)) return undefined
  try {
    const h = await api<{ name: string; pid: number }>(s.url, '/api/health')
    return h.name === NAME && h.pid === s.pid ? s : undefined
  } catch {
    return undefined
  }
}

export async function stopServer(s: ServerFile) {
  try { process.kill(s.pid, 'SIGTERM') } catch { /* already gone */ }
  for (let i = 0; i < 50 && alive(s.pid); i++) await new Promise((r) => setTimeout(r, 100))
}

/** The server-side modules, loaded only when needed so --help and stop stay fast. */
export async function serverModules() {
  const [agent, review, worktree, store] = await Promise.all([
    import('../ai/runner.ts'), import('../review/state.ts'), import('../review/worktree.ts'), import('../store/store.ts'),
  ])
  /** Remove this process's worktrees and write the store, before exiting. */
  const tidy = () => {
    worktree.cleanupWorktrees()
    store.flush()
  }
  return { detectBackend: agent.detectBackend, review, store, tidy }
}

/** Run the server in this process until SIGINT/SIGTERM. Resolves once it listens and the review is open.
 *  `build`: identifies this build of the CLI, so a later run can tell the server runs older code. */
export async function serve(ref: ReviewRef, opts: { port?: number; detached: boolean; build: string }): Promise<{ review: Review; base: string }> {
  const { detectBackend, review, tidy } = await serverModules()
  const { idleMs, listen } = await import('../server/http.ts')
  const { defineRoutes } = await import('../server/routes.ts')

  let cleaned = false
  const cleanup = () => {
    if (cleaned) return
    cleaned = true
    tidy()
    if (readServerFile()?.pid === process.pid) rmSync(serverFile, { force: true })
  }
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(sig, () => { cleanup(); process.exit(0) })
  process.on('exit', cleanup)
  if (opts.detached && IDLE_MINUTES > 0) {
    // Nobody stops a background server by hand reliably: stop once the page has been quiet for a while.
    // Links keep working: the next pr-xray run reopens any saved review.
    setInterval(() => {
      if (idleMs() < IDLE_MINUTES * 60_000) return
      console.log(`[${new Date().toISOString()}] stopping after ${IDLE_MINUTES} idle minutes`)
      cleanup()
      process.exit(0)
    }, 60_000).unref()
  }
  if (!opts.detached) {
    // A wrapper (npx, an agent's shell) may not forward SIGTERM to us. If our parent goes away, we were orphaned: clean up and stop too.
    const parent = process.ppid
    setInterval(() => {
      if (process.ppid !== parent) { cleanup(); process.exit(0) }
    }, 1000).unref()
  }

  await detectBackend()
  defineRoutes({ name: NAME, version: VERSION, pid: process.pid })
  let bound: { port: number } | undefined
  const first = opts.port ?? DEFAULT_PORT
  for (let p = first; p < first + (opts.port ? 1 : 20); p++) {
    try {
      bound = await listen({ host: HOST, port: p, dist: DIST })
      break
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw e
    }
  }
  if (!bound) throw new UserError(opts.port ? `port ${opts.port} is in use. Pick another with --port.` : `no free port from ${first} to ${first + 19}.`)
  const base = `http://${HOST}:${bound.port}`
  mkdirSync(cacheDir, { recursive: true })
  writeFileSync(serverFile, JSON.stringify({ pid: process.pid, port: bound.port, url: base, version: VERSION, build: opts.build } satisfies ServerFile))

  return { review: await review.openReview(ref), base }
}
