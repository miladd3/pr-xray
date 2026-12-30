// Thin wrapper around the git CLI. The only module that runs `git` (and, through tryRun, the GitHub CLI).
import { execFile, execFileSync, spawn } from 'node:child_process'
import type { FileStatus, RemovedBlock } from '../shared/types.ts'

function git(repo: string, args: string[], input?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const proc = execFile('git', ['-C', repo, ...args], { maxBuffer: 256 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(new Error(`git ${args[0]} failed: ${stderr || err.message}`))
      else resolve(stdout)
    })
    if (input !== undefined) proc.stdin?.end(input)
  })
}

/** Run `fn` on every item, a few at a time: one git process per file adds up on a large change. Results keep the order. */
export async function mapFew<T, R>(items: T[], fn: (item: T) => Promise<R>, atOnce = 8): Promise<R[]> {
  const out: R[] = new Array(items.length)
  let next = 0
  await Promise.all(Array.from({ length: Math.min(atOnce, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i]) }
  }))
  return out
}

/** A command that may fail: exit code and output. `missing`: the program isn't installed. */
export interface RunResult { code: number; out: string; err: string; missing?: boolean }

/** Run a command (git, or the GitHub CLI) without throwing when it fails, and without git prompts (a fetch never
 *  waits for a password). */
export function tryRun(bin: string, args: string[], env?: Record<string, string>): Promise<RunResult> {
  return new Promise((resolve) => {
    execFile(bin, args, { maxBuffer: 64 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...env } }, (err, out, stderr) => {
      const e = err as (NodeJS.ErrnoException & { code?: number | string }) | null
      if (e && e.code === 'ENOENT') return resolve({ code: -1, out: '', err: '', missing: true })
      resolve({ code: e ? (typeof e.code === 'number' ? e.code : 1) : 0, out: String(out), err: String(stderr) })
    })
  })
}

/** Run git without throwing when it fails. `repo` undefined: outside a repository (e.g. clone). */
export const tryGit = (repo: string | undefined, args: string[], env?: Record<string, string>) =>
  tryRun('git', repo === undefined ? args : ['-C', repo, ...args], env)

/** Run git and wait for it: for exit handlers, which can't wait for a promise, and `pr-xray clean`. Throws when it fails. */
export function gitSync(repo: string, args: string[]): string {
  return execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
}

export async function resolveSha(repo: string, ref: string): Promise<string> {
  return (await git(repo, ['rev-parse', '--verify', `${ref}^{commit}`])).trim()
}

export async function mergeBase(repo: string, a: string, b: string): Promise<string> {
  return (await git(repo, ['merge-base', a, b])).trim()
}

/** When a commit was made, in ms. */
export async function commitTime(repo: string, sha: string): Promise<number> {
  return Number((await git(repo, ['show', '-s', '--format=%ct', sha])).trim()) * 1000
}

/** The top folder of the git repository `dir` is in, or undefined when it isn't in one. */
export async function toplevel(dir: string): Promise<string | undefined> {
  try { return (await git(dir, ['rev-parse', '--show-toplevel'])).trim() || undefined } catch { return undefined }
}

/** The commits with no parent that `rev` grows from: the same in every clone of a repository. */
export async function rootCommits(repo: string, rev = 'HEAD'): Promise<string[]> {
  try { return (await git(repo, ['rev-list', '--max-parents=0', rev])).split('\n').map((l) => l.trim()).filter(Boolean) } catch { return [] }
}

/** The URL of the `origin` remote, or '' when there is none. */
export async function originUrl(repo: string): Promise<string> {
  try { return (await git(repo, ['config', '--get', 'remote.origin.url'])).trim() } catch { return '' }
}

export async function commits(repo: string, from: string, to: string) {
  const out = await git(repo, ['log', '--format=%H%x1f%s%x1f%b%x1e', `${from}..${to}`])
  return out
    .split('\x1e')
    .map((r) => r.trim())
    .filter(Boolean)
    .map((r) => {
      const [sha, subject, body] = r.split('\x1f')
      return { sha, subject, body: (body ?? '').trim() }
    })
}

export interface NameStatus {
  path: string
  oldPath?: string
  status: FileStatus
}

export async function changedFiles(repo: string, from: string, to: string): Promise<NameStatus[]> {
  const parts = (await git(repo, ['diff', '--name-status', '-M', '-z', from, to])).split('\0')
  const files: NameStatus[] = []
  for (let i = 0; i < parts.length - 1; ) {
    const code = parts[i++]
    if (code.startsWith('R')) {
      const oldPath = parts[i++]
      files.push({ path: parts[i++], oldPath, status: 'renamed' })
    } else {
      const status: FileStatus = code === 'A' ? 'added' : code === 'D' ? 'deleted' : 'modified'
      files.push({ path: parts[i++], status })
    }
  }
  return files
}

/** A file's size in bytes at a commit, without reading it. */
export async function sizeAt(repo: string, sha: string, path: string): Promise<number | undefined> {
  try { return Number((await git(repo, ['cat-file', '-s', `${sha}:${path}`])).trim()) } catch { return undefined }
}

export async function fileAt(repo: string, sha: string, path: string): Promise<string | null> {
  try {
    return await git(repo, ['show', `${sha}:${path}`])
  } catch {
    return null
  }
}

/** The diff of the whole change, leaving out `exclude` (e.g. generated files). */
export async function unifiedDiff(repo: string, from: string, to: string, exclude: string[] = [], context = 3): Promise<string> {
  const pathspec = exclude.length ? ['--', '.', ...exclude.map((p) => `:(exclude,literal)${p}`)] : []
  return git(repo, ['-c', 'core.quotepath=false', 'diff', '-M', `-U${context}`, from, to, ...pathspec])
}

/** Paths that `.gitattributes` at commit `sha` marks `linguist-generated` (build output, bundles, lockfiles). */
export const generatedPaths = (repo: string, sha: string, paths: string[]) => withAttr(repo, sha, paths, 'linguist-generated', ['set', 'true'])

/** Paths that `.gitattributes` marks `-diff` or `binary`, so git shows no text for them even if they have some. */
export const hiddenFromDiff = (repo: string, sha: string, paths: string[]) => withAttr(repo, sha, paths, 'diff', ['unset'])

async function withAttr(repo: string, sha: string, paths: string[], attr: string, values: string[]): Promise<Set<string>> {
  if (!paths.length) return new Set()
  const input = paths.join('\0') + '\0'
  const args = ['-z', '--stdin', attr]
  // --source reads .gitattributes from the commit (git 2.40+); older git falls back to the working tree.
  const out = await git(repo, ['check-attr', `--source=${sha}`, ...args], input)
    .catch(() => git(repo, ['check-attr', ...args], input))
    .catch(() => '')
  const parts = out.split('\0')
  const found = new Set<string>()
  for (let i = 0; i + 2 < parts.length; i += 3) if (values.includes(parts[i + 2])) found.add(parts[i])
  return found
}

/** Added line numbers (in the new file) and removed blocks, from a zero-context diff.
 *  `text`: diff it as text even if `.gitattributes` says `-diff` (generated files often do). */
export async function lineChanges(repo: string, from: string, to: string, path: string, oldPath?: string, text = false) {
  const paths = oldPath ? [oldPath, path] : [path]
  const out = await git(repo, ['diff', '-M', '-U0', ...(text ? ['--text'] : []), from, to, '--', ...paths])
  const addedLines: number[] = []
  const removed: RemovedBlock[] = []
  let newLine = 0
  let block: RemovedBlock | null = null
  for (const line of out.split('\n')) {
    const h = line.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/)
    if (h) {
      const start = Number(h[1])
      const count = h[2] === undefined ? 1 : Number(h[2])
      newLine = start
      block = { beforeLine: count === 0 ? start + 1 : start, lines: [] }
      removed.push(block)
      continue
    }
    if (!block) continue
    if (line.startsWith('-') && !line.startsWith('---')) block.lines.push(line.slice(1))
    else if (line.startsWith('+') && !line.startsWith('+++')) addedLines.push(newLine++)
  }
  return { addedLines, removed: removed.filter((b) => b.lines.length > 0) }
}

export async function listTree(repo: string, sha: string): Promise<string[]> {
  return (await git(repo, ['ls-tree', '-r', '--name-only', sha])).split('\n').filter(Boolean)
}

/** Read many files at one commit with a single `git cat-file --batch`. */
export function readMany(repo: string, sha: string, paths: string[]): Promise<Map<string, string>> {
  return new Promise((resolve, reject) => {
    const proc = spawn('git', ['-C', repo, 'cat-file', '--batch'])
    const chunks: Buffer[] = []
    proc.stdout.on('data', (c: Buffer) => chunks.push(c))
    proc.on('error', reject)
    proc.on('close', () => {
      const buf = Buffer.concat(chunks)
      const result = new Map<string, string>()
      let pos = 0
      for (const p of paths) {
        const nl = buf.indexOf(10, pos)
        if (nl < 0) break
        const header = buf.subarray(pos, nl).toString()
        pos = nl + 1
        const m = header.match(/^\S+ (\w+) (\d+)$/)
        if (!m) continue // "missing"
        const size = Number(m[2])
        if (m[1] === 'blob') result.set(p, buf.subarray(pos, pos + size).toString('utf8'))
        pos += size + 1
      }
      resolve(result)
    })
    proc.stdin.end(paths.map((p) => `${sha}:${p}`).join('\n') + '\n')
  })
}
