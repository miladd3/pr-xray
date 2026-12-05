// Turns the CLI argument (PR link, base..head, or a branch) into a ReviewRef on a local repo.
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { reposDir } from './server/paths.ts'
import type { ReviewRef } from './shared/types.ts'

/** An error caused by input or environment: printed as one line, no stack trace. */
export class UserError extends Error {}

interface Run { code: number; out: string; err: string; missing?: boolean }

function run(bin: string, args: string[], cwd?: string): Promise<Run> {
  return new Promise((resolve) => {
    execFile(bin, args, { cwd, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }, (err, out, stderr) => {
      const e = err as (NodeJS.ErrnoException & { code?: number | string }) | null
      if (e && e.code === 'ENOENT') return resolve({ code: -1, out: '', err: '', missing: true })
      resolve({ code: e ? (typeof e.code === 'number' ? e.code : 1) : 0, out: String(out), err: String(stderr) })
    })
  })
}

const lastLine = (s: string) => s.trim().split('\n').filter(Boolean).pop()?.replace(/^(fatal|error): /, '') ?? ''

async function git(repo: string, args: string[]): Promise<Run> {
  const r = await run('git', ['-C', repo, ...args])
  if (r.missing) throw new UserError('git is not installed. Install it from https://git-scm.com and try again.')
  return r
}

async function repoRoot(dir: string): Promise<string> {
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
    throw new UserError(`you're on "${headName}", which has nothing new compared with "${base}". Name the branch to review: pr-xray <branch>`)
  if (h.out.trim() === b.out.trim())
    throw new UserError(`"${headName}" is the same commit as "${base}", so there is nothing to review. Name a feature branch: pr-xray <branch>`)
  if ((await git(repo, ['merge-base', base, head])).code !== 0)
    throw new UserError(`"${base}" and "${headName}" share no history, so there is no diff to review.`)
  return { repo, base, head }
}

interface PrInfo { base: string; head: string; headOwner?: string; title?: string }

const GH_HINT = 'install GitHub CLI (https://cli.github.com) and run "gh auth login"'

async function prInfo(owner: string, name: string, n: number, url: string): Promise<PrInfo> {
  // 1. gh, if installed and logged in (works for private repos).
  const gh = await run('gh', ['pr', 'view', url, '--json', 'baseRefName,headRefName,headRepositoryOwner,title'])
  if (!gh.missing && gh.code === 0) {
    const j = JSON.parse(gh.out)
    return { base: j.baseRefName, head: j.headRefName, headOwner: j.headRepositoryOwner?.login, title: j.title }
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
    return { base: j.base.ref, head: j.head.ref, headOwner: j.head.repo?.owner?.login, title: j.title }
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
  return { repo, base, head, baseLabel: info.base, headLabel: `PR #${n} (${fork}${info.head})`, url }
}
