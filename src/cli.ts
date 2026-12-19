// pr-xray CLI: resolve what to review, start (or reuse) the local server, print the URL, open the browser.
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { repoRoot, resolveTarget, resolveUncommitted, UserError } from './target.ts'
import { cacheDir, logFile, NAME, serverFile } from './server/paths.ts'
import type { Review, ReviewRef } from './shared/types.ts'

declare const __VERSION__: string
const VERSION = typeof __VERSION__ === 'string' ? __VERSION__ : '0.0.0-dev'
const HERE = dirname(fileURLToPath(import.meta.url))
const DIST = resolve(HERE, process.env.PR_XRAY_WEB ?? 'web')
/** How to run this same build again: `node <absolute path of this file>`. */
const SELF = `node ${JSON.stringify(fileURLToPath(import.meta.url))}`
/** Changes with every rebuild of this file, even without a version bump, so a server running older code is replaced. */
const BUILD = createHash('sha256').update(readFileSync(fileURLToPath(import.meta.url))).digest('hex').slice(0, 12)
const DEFAULT_PORT = 4317
/** A background server stops after this long without a request from the page (PR_XRAY_IDLE_MINUTES, 0 = never). */
const IDLE_MINUTES = Number(process.env.PR_XRAY_IDLE_MINUTES ?? 120)
const CLEAN_DAYS = 30
const HOST = '127.0.0.1'

const HELP = `${NAME} ${VERSION} — review a pull request or branch locally, with AI help from your own logged-in CLI.

Usage (inside a git repo):
  ${NAME} <github-pr-url>      e.g. https://github.com/owner/repo/pull/12
  ${NAME} <base>..<head>       e.g. main..feature/login
  ${NAME} <head>               compare a branch with the default branch
  ${NAME}                      compare the current branch with the default branch
  ${NAME} --uncommitted        review uncommitted changes (staged, unstaged, new files) against the last commit
  ${NAME} --uncommitted <base> review the current branch plus uncommitted changes against <base>, e.g. main
  ${NAME} stop                 stop a server started with --detach (it also stops by itself after ${IDLE_MINUTES} idle minutes)
  ${NAME} clean                stop the server, drop reviews and AI answers unused for ${CLEAN_DAYS} days (--days <n>),
                               PR clones, and pr-xray's git refs in the repos it reviewed. --all removes everything
  ${NAME} load <key> [<file>]  load the summaries and notes your AI chat wrote for a review (chat mode, see below);
                               reads <file> if given, else the answer file the chat task names

Options:
  --repo <path>      repository to use (default: current folder)
  --uncommitted      include uncommitted changes (see above); your files, index and branch are not changed
  --port <n>         port to listen on (default: ${DEFAULT_PORT}, or the next free one)
  --no-open          don't open the browser
  --detach           run the server in the background and exit once it's ready
  --static <file>    write one self-contained HTML file instead of starting a server
  -v, --version      print the version
  -h, --help         print this help

AI: uses \`claude\` if logged in, else \`codex\` if logged in, else your own AI chat (chat mode, e.g. GitHub
Copilot in VS Code): pr-xray prints a task file for the chat agent to fill with summaries and notes, and the
page's Ask and Flow give you prompts to paste into your chat. PR_XRAY_AI=claude|codex|chat|none forces one.
Data and worktrees live in ${cacheDir}. The server listens on ${HOST} only.`

const say = (msg: string) => console.log(`${NAME}: ${msg}`)
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`

interface ServerFile { pid: number; port: number; url: string; version: string; build?: string }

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

/** What to tell the user about an opened review. */
interface Ready { url: string; files: number; ai: string; task?: string }

function ready(r: Review, server: string): Ready {
  return { url: `${server}/review/${r.key}`, files: r.files.length, ai: aiLine(r), task: chatTaskLine(r) }
}

/** Print where the review is and how the server runs, then open the browser. `ref` when this command started the server. */
function announce(r: Ready, how: string, open: boolean, ref?: ReviewRef) {
  say(r.ai)
  say(`review ready (${plural(r.files, 'changed file')})`)
  console.log(`\n  ${r.url}\n`)
  say(how)
  if (r.task) say(r.task)
  const note = ref && sandboxNote(ref)
  if (note) say(note)
  if (open) openBrowser(r.url)
}

/** The server-side modules, loaded only when needed so --help and stop stay fast. */
async function serverModules() {
  const [agent, review, store] = await Promise.all([import('./server/agent.ts'), import('./server/review.ts'), import('./server/store.ts')])
  /** Remove this process's worktrees and write the store, before exiting. */
  const tidy = () => {
    review.cleanupWorktrees()
    store.flush()
  }
  return { detectBackend: agent.detectBackend, review, store, tidy }
}

/** Run the server in this process until SIGINT/SIGTERM. Resolves once it listens and the review is open. */
async function serve(ref: ReviewRef, opts: { port?: number; detached: boolean }): Promise<Ready> {
  const { detectBackend, review, tidy } = await serverModules()
  const { defineRoutes, idleMs, listen } = await import('./server/http.ts')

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
  writeFileSync(serverFile, JSON.stringify({ pid: process.pid, port: bound.port, url: base, version: VERSION, build: BUILD } satisfies ServerFile))

  return ready(await review.openReview(ref), base)
}

function aiLine(r: Review) {
  const b = r.ai.backend
  if (b === 'none') return 'AI: off (PR_XRAY_AI=none). The diff and code view work.'
  if (b === 'chat') return 'AI: your AI chat (no logged-in claude or codex CLI found). Ask and Flow in the page give you prompts to paste into it.'
  return `AI: ${b} (your own logged-in CLI)`
}

/** Chat mode: where the chat agent's task is, while the summaries and notes are missing. */
function chatTaskLine(r: Review) {
  return r.ai.task ? `chat task: ${r.ai.task} (AI chat agent: read it, write the answer file it names, then run the command it gives)` : undefined
}

/** Load the chat agent's answer: into the running server, or straight into the store when none runs. */
async function loadAnswer(key: string, file?: string) {
  let given: { text: string; from: string } | undefined
  if (file) {
    const from = resolve(file)
    try { given = { text: readFileSync(from, 'utf8'), from } } catch { throw new UserError(`can't read ${from}`) }
  }
  const s = await runningServer()
  let out: { files: number; notes: number; important: number }
  if (s) out = await api(s.url, `/api/reviews/${encodeURIComponent(key)}/chat-answer`, given ?? {})
  else {
    process.env.PR_XRAY_QUIET = '1'
    const { detectBackend, review, store, tidy } = await serverModules()
    if (!store.getRef(key)) throw new UserError(`no review with key ${key}. Start the review first, then load the answer.`)
    if (!process.env.PR_XRAY_AI) process.env.PR_XRAY_AI = 'chat'
    await detectBackend()
    try {
      await review.ensureOpen(key)
      out = review.loadChatAnswer(key, given)
    } catch (e) {
      throw new UserError((e as Error).message)
    } finally {
      tidy()
    }
  }
  say(`loaded summaries for ${plural(out.files, 'file')} and ${plural(out.notes, 'note')} on the changes; ${plural(out.important, 'file')} ${out.important === 1 ? 'is' : 'are'} important.`)
  say(s ? 'the open page updates by itself.' : 'no server is running; start the review again to see them.')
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
        all: { type: 'boolean' },
        days: { type: 'string' },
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
      const s = await serve(ref, { port, detached: true })
      process.send?.({ ok: true, ...s })
    } catch (e) {
      process.send?.({ ok: false, error: (e as Error).message })
      process.exit(1)
    }
    process.disconnect?.()
    return
  }

  if (positionals[0] === 'load') {
    if (positionals.length < 2 || positionals.length > 3) throw new UserError(`usage: ${NAME} load <review-key> [<answer-file>]`)
    return loadAnswer(positionals[1], positionals[2])
  }
  if (positionals[0] === 'stop' && positionals.length === 1) {
    const s = await runningServer()
    if (!s) return say('no server running.')
    await stopServer(s)
    return say(`stopped the server on ${s.url}.`)
  }
  if (positionals[0] === 'clean' && positionals.length === 1) {
    const days = v.days === undefined ? CLEAN_DAYS : Number(v.days)
    if (!Number.isFinite(days) || days < 0) throw new UserError(`--days must be a number of days, got "${v.days}"`)
    const s = await runningServer()
    if (s) {
      await stopServer(s)
      say(`stopped the server on ${s.url}.`)
    }
    const { clean } = await import('./clean.ts')
    // The repo here (or --repo) too, in case the store no longer lists it.
    const extraRepo = await repoRoot(resolve(v.repo ?? process.cwd())).catch(() => undefined)
    for (const line of await clean({ all: !!v.all, days, extraRepo })) say(line)
    return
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
    const { detectBackend, tidy } = await serverModules()
    const { writeStatic } = await import('./static.ts')
    const backend = await detectBackend()
    if (backend === 'none') say('AI: off, so the file has no summaries or notes.')
    if (backend === 'chat') say('AI: your AI chat. The file has the summaries and notes only if your chat already wrote them (see the chat task of a live review).')
    try {
      const { bytes, review: r } = await writeStatic(ref, DIST, out, say)
      if (r.aiStatus === 'error') say(`AI summary failed: ${r.aiError}`)
      say(`wrote ${out} (${Math.round(bytes / 1024)} KB). Open it in any browser; Ask and Flow are disabled in it.`)
    } finally {
      tidy()
    }
    return
  }

  // Reuse a running server of the same version (one server, many reviews).
  const existing = await runningServer()
  if (existing && (existing.version !== VERSION || existing.build !== BUILD)) {
    say(existing.version !== VERSION
      ? `stopping the running ${NAME} ${existing.version} server to start ${VERSION}.`
      : `restarting the running server: ${NAME} was rebuilt since it started.`)
    await stopServer(existing)
  } else if (existing && (port === undefined || port === existing.port)) {
    const r = ready(await api<Review>(existing.url, '/api/reviews', ref), existing.url)
    return announce(r, `opened in the server already running (pid ${existing.pid}). Stop it with: ${SELF} stop`, open)
  }

  if (v.detach) {
    mkdirSync(cacheDir, { recursive: true })
    const log = openSync(logFile, 'a')
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), '--__serve', JSON.stringify({ ref, port })], {
      detached: true,
      stdio: ['ignore', log, log, 'ipc'],
      env: process.env,
    })
    const msg = await new Promise<({ ok: true } & Ready) | { ok: false; error: string }>((res) => {
      child.once('message', res)
      child.once('exit', (code) => res({ ok: false, error: `server exited (${code}). See ${logFile}` }))
    })
    if (!msg.ok) throw new UserError(msg.error)
    child.unref()
    child.disconnect?.()
    announce(msg, `running in the background (pid ${child.pid}), only on this machine. Stop it with: ${SELF} stop`, open, ref)
    process.exit(0)
  }

  announce(await serve(ref, { port, detached: false }), 'serving only on this machine. Press Ctrl+C to stop.', open, ref)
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
