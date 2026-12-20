// Turns the CLI argument (PR link, base..head, or a branch) into a ReviewRef on a local repo.
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { cacheDir, reposDir } from '../store/paths.ts'
import type { ReviewRef } from '../shared/types.ts'

/** An error caused by input or environment: printed as one line, no stack trace. */
export class UserError extends Error {}

interface Run { code: number; out: string; err: string; missing?: boolean }

function run(bin: string, args: string[], cwd?: string, env?: Record<string, string>): Promise<Run> {
  return new Promise((resolve) => {
    execFile(bin, args, { cwd, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...env } }, (err, out, stderr) => {
      const e = err as (NodeJS.ErrnoException & { code?: number | string }) | null
      if (e && e.code === 'ENOENT') return resolve({ code: -1, out: '', err: '', missing: true })
      resolve({ code: e ? (typeof e.code === 'number' ? e.code : 1) : 0, out: String(out), err: String(stderr) })
    })
  })
}

const lastLine = (s: string) => s.trim().split('\n').filter(Boolean).pop()?.replace(/^(fatal|error): /, '') ?? ''

async function git(repo: string, args: string[], env?: Record<string, string>): Promise<Run> {
  const r = await run('git', ['-C', repo, ...args], undefined, env)
  if (r.missing) throw new UserError('git is not installed. Install it from https://git-scm.com and try again.')
  return r
}

export async function repoRoot(dir: string): Promise<string> {
  if (!existsSync(dir)) throw new UserError(`folder not found: ${dir}`)
  const r = await git(dir, ['rev-parse', '--show-toplevel'])
  if (r.code !== 0) throw new UserError(`not a git repository: ${dir}. Run pr-xray inside a git repo, or pass --repo <path>.`)
  return r.out.trim()
}

async function refExists(repo: string, ref: string): Promise<boolean> {
  return (await git(repo, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])).code === 0
}

/** A branch name as given, or its origin/ copy when only the remote has it. */
async function resolveRef(repo: string, name: string): Promise<string> {
  if (await refExists(repo, name)) return name
  if (await refExists(repo, `origin/${name}`)) return `origin/${name}`
  throw new UserError(`unknown branch or ref "${name}" in ${repo}. List branches with: git branch -a`)
}

async function defaultBase(repo: string): Promise<string> {
  const head = await git(repo, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'])
  const candidates = [head.code === 0 ? head.out.trim().replace(/^origin\//, '') : '', 'main', 'master', 'develop'].filter(Boolean)
  for (const c of candidates) {
    if (await refExists(repo, c)) return c
    if (await refExists(repo, `origin/${c}`)) return `origin/${c}`
  }
  throw new UserError('could not find a default branch (main/master). Pass both: pr-xray <base>..<head>')
}

/**
 * Review the working tree (staged, unstaged and untracked files, minus .gitignore'd ones) against `baseArg`
 * (default: HEAD). The working tree is snapshotted into a commit object through a temporary index, so the
 * user's index, branch and files are never touched. The snapshot's dates are fixed, so the same changes give
 * the same commit (and the same review, with its notes) when run again.
 */
export async function resolveUncommitted(baseArg: string | undefined, repoOpt: string | undefined): Promise<ReviewRef> {
  const repo = await repoRoot(resolve(repoOpt ?? process.cwd()))
  if (baseArg && /\.{2}/.test(baseArg)) throw new UserError(`--uncommitted takes one base branch, not a range: ${baseArg}`)
  const head = await git(repo, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'])
  if (head.code !== 0) throw new UserError('this repo has no commits yet, so there is nothing to compare the changes with. Make a first commit.')
  const headSha = head.out.trim()
  const branch = (await git(repo, ['symbolic-ref', '--quiet', '--short', 'HEAD'])).out.trim()

  mkdirSync(cacheDir, { recursive: true })
  const index = join(cacheDir, `index-${process.pid}-${Date.now()}`)
  let tree: string
  try {
    const env = { GIT_INDEX_FILE: index }
    for (const args of [['read-tree', 'HEAD'], ['add', '--all', '--', '.']]) {
      const r = await git(repo, args, env)
      if (r.code !== 0) throw new UserError(`could not read the uncommitted changes: ${lastLine(r.err)}`)
    }
    tree = (await git(repo, ['write-tree'], env)).out.trim()
  } finally {
    rmSync(index, { force: true })
    rmSync(`${index}.lock`, { force: true })
  }
  if (tree === (await git(repo, ['rev-parse', 'HEAD^{tree}'])).out.trim())
    throw new UserError(`there are no uncommitted changes in ${repo}. To review commits instead: pr-xray <branch>`)

  const date = (await git(repo, ['show', '-s', '--format=%cI', 'HEAD'])).out.trim()
  const id = { GIT_AUTHOR_NAME: 'pr-xray', GIT_AUTHOR_EMAIL: 'pr-xray@localhost', GIT_COMMITTER_NAME: 'pr-xray',
    GIT_COMMITTER_EMAIL: 'pr-xray@localhost', GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date }
  const c = await git(repo, ['commit-tree', tree, '-p', headSha, '-m', 'Uncommitted changes (staged, unstaged and untracked files)'], id)
  if (c.code !== 0) throw new UserError(`could not snapshot the uncommitted changes: ${lastLine(c.err)}`)
  const snap = c.out.trim()
  // Keep the snapshot reachable, so git gc doesn't drop it while it's being reviewed.
  await git(repo, ['update-ref', 'refs/pr-xray/uncommitted', snap])

  const base = baseArg ? await resolveRef(repo, baseArg) : headSha
  if (baseArg && (await git(repo, ['merge-base', base, snap])).code !== 0)
    throw new UserError(`"${base}" and your current branch share no history, so there is no diff to review.`)
  const here = branch || headSha.slice(0, 7)
  return { repo, base, head: snap, baseLabel: baseArg ? base : `${here} (last commit)`,
    headLabel: baseArg ? `${here} + uncommitted changes` : 'uncommitted changes' }
}

const PR_URL = /^https?:\/\/github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?\/pull\/(\d+)(?:[/?#].*)?$/

export async function resolveTarget(arg: string | undefined, repoOpt: string | undefined): Promise<ReviewRef> {
  if (arg && /^https?:\/\//.test(arg)) {
    const m = arg.match(PR_URL)
    if (!m) throw new UserError(`not a GitHub pull request link: ${arg}. Expected https://github.com/<owner>/<repo>/pull/<number>`)
    return resolvePr(m[1], m[2], Number(m[3]), arg, repoOpt)
  }
  const repo = await repoRoot(resolve(repoOpt ?? process.cwd()))
  let baseName: string | undefined
  let headName: string | undefined
  if (arg) {
    const range = arg.match(/^(.*?)\.{2,3}(.*)$/)
    if (range) [baseName, headName] = [range[1] || undefined, range[2] || undefined]
    else headName = arg
  }
  if (!headName) {
    const cur = await git(repo, ['symbolic-ref', '--quiet', '--short', 'HEAD'])
    if (cur.code !== 0) throw new UserError('HEAD is detached. Name the branch to review: pr-xray <branch>')
    headName = cur.out.trim()
  }
  const head = await resolveRef(repo, headName)
  const base = baseName ? await resolveRef(repo, baseName) : await defaultBase(repo)
  const [h, b] = await Promise.all([git(repo, ['rev-parse', head]), git(repo, ['rev-parse', base])])
  if (!arg && h.out.trim() === b.out.trim())
    throw new UserError(`you're on "${headName}", which has nothing new compared with "${base}". Name the branch to review: pr-xray <branch>, or review uncommitted changes: pr-xray --uncommitted`)
  if (h.out.trim() === b.out.trim())
    throw new UserError(`"${headName}" is the same commit as "${base}", so there is nothing to review. Name a feature branch: pr-xray <branch>`)
  if ((await git(repo, ['merge-base', base, head])).code !== 0)
    throw new UserError(`"${base}" and "${headName}" share no history, so there is no diff to review.`)
  return { repo, base, head }
}

interface PrInfo { base: string; head: string; headOwner?: string; title?: string; body?: string }

const MAX_BODY = 4000
/** The PR description without template comments, cut to what's useful in a prompt. */
function prBody(body?: string | null): string | undefined {
  const text = (body ?? '').replace(/<!--[\s\S]*?-->/g, '').trim()
  return (text.length > MAX_BODY ? `${text.slice(0, MAX_BODY)}\n(cut short)` : text) || undefined
}

const GH_HINT = 'install GitHub CLI (https://cli.github.com) and run "gh auth login"'

async function prInfo(owner: string, name: string, n: number, url: string): Promise<PrInfo> {
  // 1. gh, if installed and logged in (works for private repos).
  const gh = await run('gh', ['pr', 'view', url, '--json', 'baseRefName,headRefName,headRepositoryOwner,title,body'])
  if (!gh.missing && gh.code === 0) {
    const j = JSON.parse(gh.out)
    return { base: j.baseRefName, head: j.headRefName, headOwner: j.headRepositoryOwner?.login, title: j.title, body: j.body }
  }
  // 2. GitHub's public API (public repos only, no login).
  let res: Response
  try {
    res = await fetch(`https://api.github.com/repos/${owner}/${name}/pulls/${n}`, {
      headers: { accept: 'application/vnd.github+json', 'user-agent': 'pr-xray' },
      signal: AbortSignal.timeout(15000),
    })
  } catch {
    throw new UserError(`could not reach GitHub to read ${url}. Check your connection, or ${GH_HINT}.`)
  }
  if (res.ok) {
    const j = (await res.json()) as any
    return { base: j.base.ref, head: j.head.ref, headOwner: j.head.repo?.owner?.login, title: j.title, body: j.body }
  }
  const why = res.status === 404 ? 'not found (private repos need gh)' : res.status === 403 || res.status === 429 ? 'GitHub API rate limit reached' : `GitHub API returned ${res.status}`
  const ghState = gh.missing ? 'gh is not installed' : 'gh could not read it (logged in?)'
  throw new UserError(`could not open ${url}: ${why}, and ${ghState}. To fix: ${GH_HINT}.`)
}

/** A local clone of owner/name: the current repo if it has a matching remote, else a cached partial clone. */
async function localRepoFor(owner: string, name: string, repoOpt: string | undefined): Promise<{ repo: string; remote: string }> {
  const slug = `${owner}/${name}`.toLowerCase()
  const dir = resolve(repoOpt ?? process.cwd())
  const top = await git(dir, ['rev-parse', '--show-toplevel'])
  if (top.code === 0) {
    const root = top.out.trim()
    const remotes = (await git(root, ['remote', '-v'])).out.split('\n')
    for (const line of remotes) {
      const [remoteName, remoteUrl] = line.split(/\s+/)
      const m = remoteUrl?.match(/github\.com[:/]([^/]+\/[^/]+?)(?:\.git)?$/)
      if (m && m[1].toLowerCase() === slug) return { repo: root, remote: remoteName }
    }
    if (repoOpt) throw new UserError(`${root} has no remote for github.com/${owner}/${name}. Drop --repo to use a cached clone.`)
  }
  const cached = join(reposDir, `${owner}__${name}`)
  const url = `https://github.com/${owner}/${name}.git`
  if (!existsSync(join(cached, 'HEAD')) && !existsSync(join(cached, '.git'))) {
    mkdirSync(reposDir, { recursive: true })
    process.stderr.write(`pr-xray: cloning ${owner}/${name} into ${cached} (first time only)…\n`)
    const r = await run('git', ['clone', '--quiet', '--bare', '--filter=blob:limit=1m', url, cached])
    if (r.missing) throw new UserError('git is not installed. Install it from https://git-scm.com and try again.')
    if (r.code !== 0) throw new UserError(`git clone ${url} failed: ${lastLine(r.err)}`)
  }
  return { repo: cached, remote: url }
}

async function resolvePr(owner: string, name: string, n: number, url: string, repoOpt: string | undefined): Promise<ReviewRef> {
  const info = await prInfo(owner, name, n, url)
  const { repo, remote } = await localRepoFor(owner, name, repoOpt)
  const head = `refs/pr-xray/pr/${n}/head`
  const base = `refs/pr-xray/pr/${n}/base`
  const f = await git(repo, ['fetch', '--quiet', '--no-tags', '--force', remote, `refs/pull/${n}/head:${head}`, `refs/heads/${info.base}:${base}`])
  if (f.code !== 0) throw new UserError(`git fetch of PR #${n} failed: ${lastLine(f.err)}`)
  const fork = info.headOwner && info.headOwner.toLowerCase() !== owner.toLowerCase() ? `${info.headOwner}:` : ''
  return { repo, base, head, baseLabel: info.base, headLabel: `PR #${n} (${fork}${info.head})`, url,
    title: info.title || undefined, body: prBody(info.body) }
}
