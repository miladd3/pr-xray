// pr-xray CLI: resolve what to review, start (or reuse) the local server, print the URL, open the browser.
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { resolveTarget, resolveUncommitted, UserError } from './target.ts'
import { cacheDir, logFile, NAME, serverFile } from './server/paths.ts'
import type { ReviewRef } from './shared/types.ts'

declare const __VERSION__: string
const VERSION = typeof __VERSION__ === 'string' ? __VERSION__ : '0.0.0-dev'
const HERE = dirname(fileURLToPath(import.meta.url))
const DIST = resolve(HERE, process.env.PR_XRAY_WEB ?? 'web')
/** How to run this same build again: `node <absolute path of this file>`. */
const SELF = `node ${JSON.stringify(fileURLToPath(import.meta.url))}`
const DEFAULT_PORT = 4317
const HOST = '127.0.0.1'

const HELP = `${NAME} ${VERSION} — review a pull request or branch locally, with AI help from your own logged-in CLI.

Usage (inside a git repo):
  ${NAME} <github-pr-url>      e.g. https://github.com/owner/repo/pull/12
  ${NAME} <base>..<head>       e.g. main..feature/login
  ${NAME} <head>               compare a branch with the default branch
  ${NAME}                      compare the current branch with the default branch
  ${NAME} --uncommitted        review uncommitted changes (staged, unstaged, new files) against the last commit
  ${NAME} --uncommitted <base> review the current branch plus uncommitted changes against <base>, e.g. main
  ${NAME} stop                 stop a server started with --detach

Options:
  --repo <path>      repository to use (default: current folder)
  --uncommitted      include uncommitted changes (see above); your files, index and branch are not changed
  --port <n>         port to listen on (default: ${DEFAULT_PORT}, or the next free one)
  --no-open          don't open the browser
  --detach           run the server in the background and exit once it's ready
  --static <file>    write one self-contained HTML file instead of starting a server
  -v, --version      print the version
  -h, --help         print this help

AI: uses \`claude\` if logged in, else \`codex\` if logged in, else runs without AI.
Data and worktrees live in ${cacheDir}. The server listens on ${HOST} only.`

const say = (msg: string) => console.log(`${NAME}: ${msg}`)

interface ServerFile { pid: number; port: number; url: string; version: string }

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

async function api<T>(base: string, path: string, body?: unknown): Promise<T> {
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
async function runningServer(): Promise<ServerFile | undefined> {
  const s = readServerFile()
  if (!s || !alive(s.pid)) return undefined
  try {
    const h = await api<{ name: string; pid: number }>(s.url, '/api/health')
    return h.name === NAME && h.pid === s.pid ? s : undefined
  } catch {
    return undefined
  }
}

async function stopServer(s: ServerFile) {
  try { process.kill(s.pid, 'SIGTERM') } catch { /* already gone */ }
  for (let i = 0; i < 50 && alive(s.pid); i++) await new Promise((r) => setTimeout(r, 100))
}

function openBrowser(url: string) {
  const custom = process.env.BROWSER
  const [cmd, args] = custom
    ? [custom, [url]]
    : process.platform === 'darwin' ? ['open', [url]]
    : process.platform === 'win32' ? ['cmd', ['/c', 'start', '""', url]]
    : ['xdg-open', [url]]
  try {
    const p = spawn(cmd, args, { detached: true, stdio: 'ignore' })
    p.on('error', () => say('could not open a browser; open the URL above yourself.'))
    p.unref()
  } catch { /* print-only */ }
}

/** Agents that may kill background processes when their command ends (Codex's sandbox does). */
function sandboxNote(ref: ReviewRef): string | undefined {
  const env = process.env
  if (!env.CODEX_TOOL_CALL_ID && !env.CODEX_SANDBOX && !env.CODEX_SANDBOX_NETWORK_DISABLED) return undefined
  const args = process.argv.slice(2).filter((a) => a !== '--detach' && a !== '--no-open').map((a) => (/^[\w@%+=:,./-]+$/.test(a) ? a : `'${a.replace(/'/g, `'\\''`)}'`))
  return `started from an agent sandbox, which may stop the server when the agent's command ends. If the link doesn't open, run this yourself in a terminal: cd ${JSON.stringify(ref.repo)} && ${SELF} ${args.join(' ')}`
}

function describe(ref: ReviewRef) {
  return `${ref.headLabel ?? ref.head} against ${ref.baseLabel ?? ref.base}`
}

function printReady(url: string, files: number, extra?: string) {
  say(`review ready (${files} changed file${files === 1 ? '' : 's'})`)
  console.log(`\n  ${url}\n`)
  if (extra) say(extra)
}

/** Run the server in this process until SIGINT/SIGTERM. Returns the review URL once listening. */
async function serve(ref: ReviewRef, opts: { port?: number; open: boolean; detached: boolean }) {
  const { detectBackend } = await import('./server/agent.ts')
  const { defineRoutes, listen } = await import('./server/http.ts')
  const review = await import('./server/review.ts')
  const store = await import('./server/store.ts')

  let cleaned = false
  const cleanup = () => {
    if (cleaned) return
    cleaned = true
    review.cleanupWorktrees()
    store.flush()
    if (readServerFile()?.pid === process.pid) rmSync(serverFile, { force: true })
  }
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(sig, () => { cleanup(); process.exit(0) })
  process.on('exit', cleanup)
  if (!opts.detached) {
    // A wrapper (npx, an agent's shell) may not forward SIGTERM to us. If our parent goes away, we were orphaned: clean up and stop too.
    const parent = process.ppid
    setInterval(() => {
      if (process.ppid !== parent) { cleanup(); process.exit(0) }
    }, 1000).unref()
  }

  const backend = await detectBackend()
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
  writeFileSync(serverFile, JSON.stringify({ pid: process.pid, port: bound.port, url: base, version: VERSION } satisfies ServerFile))

  const r = await review.openReview(ref)
  const url = `${base}/review/${r.key}`
  const ai = backend === 'none'
    ? 'AI: off (no logged-in claude or codex CLI found). The diff and code view work; AI features show how to turn it on.'
    : `AI: ${backend} (your own logged-in CLI)`
  return { url, files: r.files.length, ai, base }
}

async function main() {
  const major = Number(process.versions.node.split('.')[0])
  if (major < 20) throw new UserError(`needs Node.js 20 or newer (you have ${process.version}). Get it from https://nodejs.org`)

  let parsed
  try {
    parsed = parseArgs({
      allowPositionals: true,
      options: {
        repo: { type: 'string' },
        port: { type: 'string' },
        'no-open': { type: 'boolean' },
        detach: { type: 'boolean' },
        uncommitted: { type: 'boolean', short: 'u' },
        static: { type: 'string' },
        version: { type: 'boolean', short: 'v' },
        help: { type: 'boolean', short: 'h' },
        __serve: { type: 'string' }, // internal: the detached child
      },
    })
  } catch (e) {
    const msg = (e as Error).message.split('\n')[0]
    const opt = msg.match(/Unknown option '([^']+)'/)
    throw new UserError(`${opt ? `unknown option ${opt[1]}` : msg.replace(/\.$/, '')}. See: ${NAME} --help`)
  }
  const { values: v, positionals } = parsed
  if (v.help) return console.log(HELP)
  if (v.version) return console.log(VERSION)
  if (!existsSync(join(DIST, 'index.html'))) throw new UserError(`the web UI is missing from this install (${DIST}). Reinstall ${NAME}.`)

  // Internal: detached child started by --detach. Reports back over IPC.
  if (v.__serve) {
    const { ref, port } = JSON.parse(v.__serve) as { ref: ReviewRef; port?: number }
    try {
      const s = await serve(ref, { port, open: false, detached: true })
      process.send?.({ ok: true, ...s })
    } catch (e) {
      process.send?.({ ok: false, error: (e as Error).message })
      process.exit(1)
    }
    process.disconnect?.()
    return
  }

  if (positionals[0] === 'stop' && positionals.length === 1) {
    const s = await runningServer()
    if (!s) return say('no server running.')
    await stopServer(s)
    return say(`stopped the server on ${s.url}.`)
  }
  if (positionals.length > 1) throw new UserError(`expected one target, got ${positionals.length}: ${positionals.join(' ')}. See: ${NAME} --help`)

  let port: number | undefined
  if (v.port !== undefined) {
    port = Number(v.port)
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new UserError(`--port must be a number from 1 to 65535, got "${v.port}"`)
  }
  const open = !v['no-open']

  if (v.uncommitted && positionals[0] && /^https?:\/\//.test(positionals[0]))
    throw new UserError(`--uncommitted reviews your local changes, not a PR link. Drop one of them.`)
  const ref = v.uncommitted ? await resolveUncommitted(positionals[0], v.repo) : await resolveTarget(positionals[0], v.repo)
  say(`reviewing ${describe(ref)} in ${ref.repo}`)

  if (v.static) {
    const out = resolve(v.static)
    process.env.PR_XRAY_QUIET = '1'
    const { detectBackend } = await import('./server/agent.ts')
    const { writeStatic } = await import('./static.ts')
    const review = await import('./server/review.ts')
    const store = await import('./server/store.ts')
    const backend = await detectBackend()
    if (backend === 'none') say('AI: off, so the file has no summaries or labels.')
    try {
      const { bytes, review: r } = await writeStatic(ref, DIST, out, say)
      if (r.aiStatus === 'error') say(`AI summary failed: ${r.aiError}`)
      say(`wrote ${out} (${Math.round(bytes / 1024)} KB). Open it in any browser; Ask and Flow are disabled in it.`)
    } finally {
      review.cleanupWorktrees()
      store.flush()
    }
    return
  }

  // Reuse a running server of the same version (one server, many reviews).
  const existing = await runningServer()
  if (existing && existing.version !== VERSION) {
    say(`stopping the running ${NAME} ${existing.version} server to start ${VERSION}.`)
    await stopServer(existing)
  } else if (existing && (port === undefined || port === existing.port)) {
    const r = await api<{ key: string; files: unknown[] }>(existing.url, '/api/reviews', ref)
    const url = `${existing.url}/review/${r.key}`
    printReady(url, r.files.length, `opened in the server already running (pid ${existing.pid}). Stop it with: ${SELF} stop`)
    if (open) openBrowser(url)
    return
  }

  if (v.detach) {
    mkdirSync(cacheDir, { recursive: true })
    const log = openSync(logFile, 'a')
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), '--__serve', JSON.stringify({ ref, port })], {
      detached: true,
      stdio: ['ignore', log, log, 'ipc'],
      env: process.env,
    })
    const msg = await new Promise<any>((res) => {
      child.once('message', res)
      child.once('exit', (code) => res({ ok: false, error: `server exited (${code}). See ${logFile}` }))
    })
    if (!msg.ok) throw new UserError(msg.error)
    child.unref()
    child.disconnect?.()
    say(msg.ai)
    printReady(msg.url, msg.files, `running in the background (pid ${child.pid}), only on this machine. Stop it with: ${SELF} stop`)
    const note = sandboxNote(ref)
    if (note) say(note)
    if (open) openBrowser(msg.url)
    process.exit(0)
  }

  const s = await serve(ref, { port, open, detached: false })
  say(s.ai)
  printReady(s.url, s.files, 'serving only on this machine. Press Ctrl+C to stop.')
  const note = sandboxNote(ref)
  if (note) say(note)
  if (open) openBrowser(s.url)
}

main().catch((e) => {
  if (e instanceof UserError) console.error(`${NAME}: error: ${e.message}`)
  else {
    console.error(`${NAME}: error: ${(e as Error).message?.split('\n')[0] ?? e}`)
    if (process.env.DEBUG) console.error(e)
    else console.error(`${NAME}: (set DEBUG=1 for details)`)
  }
  process.exit(1)
})
