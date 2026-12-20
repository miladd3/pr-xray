// pr-xray CLI: resolve what to review, start (or reuse) the local server, print the URL, open the browser.
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, openSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { repoRoot, resolveTarget, resolveUncommitted, UserError } from './target.ts'
import { cacheDir, logFile, NAME } from '../store/paths.ts'
import { CLEAN_DAYS, DEFAULT_PORT, DIST, HOST, IDLE_MINUTES, VERSION } from './config.ts'
import { plural, say } from './output.ts'
import { api, runningServer, serve, serverModules, stopServer } from './server-process.ts'
import { chatTaskLine, loadAnswer } from '../legacy-handoff/load-command.ts'
import type { Review, ReviewRef } from '../shared/types.ts'

/** How to run this same build again: `node <absolute path of this file>`. */
const SELF = `node ${JSON.stringify(fileURLToPath(import.meta.url))}`

/** Changes with every rebuild of this file, even without a version bump, so a server running older code is replaced. */
const BUILD = createHash('sha256').update(readFileSync(fileURLToPath(import.meta.url))).digest('hex').slice(0, 12)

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
page's Ask and Explain give you prompts to paste into your chat. PR_XRAY_AI=claude|codex|chat|none forces one.
Data and worktrees live in ${cacheDir}. The server listens on ${HOST} only.`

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

function aiLine(r: Review) {
  const b = r.ai.backend
  if (b === 'none') return 'AI: off (PR_XRAY_AI=none). The diff and code view work.'
  if (b === 'chat') return 'AI: your AI chat (no logged-in claude or codex CLI found). Ask and Explain in the page give you prompts to paste into it.'
  return `AI: ${b} (your own logged-in CLI)`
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
      const s = await serve(ref, { port, detached: true, build: BUILD })
      process.send?.({ ok: true, ...ready(s.review, s.base) })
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
    const { writeStatic } = await import('./static-export.ts')
    const backend = await detectBackend()
    if (backend === 'none') say('AI: off, so the file has no summaries or notes.')
    if (backend === 'chat') say('AI: your AI chat. The file has the summaries and notes only if your chat already wrote them (see the chat task of a live review).')
    try {
      const { bytes, review: r } = await writeStatic(ref, DIST, out, say)
      if (r.aiStatus === 'error') say(`AI summary failed: ${r.aiError}`)
      say(`wrote ${out} (${Math.round(bytes / 1024)} KB). Open it in any browser; Ask is disabled in it.`)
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

  const s = await serve(ref, { port, detached: false, build: BUILD })
  announce(ready(s.review, s.base), 'serving only on this machine. Press Ctrl+C to stop.', open, ref)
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
