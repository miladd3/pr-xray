// `pr-xray clean`: free what pr-xray keeps after the server stops. The running server is stopped first (by the CLI).
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, rmSync, statSync, truncateSync } from 'node:fs'
import { join } from 'node:path'
import { cacheDir, handoffDir, logFile, reposDir, worktreesDir } from './server/paths.ts'

const git = (repo: string, args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })

function size(path: string): number {
  try {
    const s = statSync(path)
    if (!s.isDirectory()) return s.size
    return readdirSync(path).reduce((n, f) => n + size(join(path, f)), 0)
  } catch {
    return 0
  }
}

const mb = (bytes: number) => `${(bytes / 1048576).toFixed(1)} MB`

/** Delete refs/pr-xray/* (fetched PRs, the uncommitted snapshot) and stale worktree entries in one repo. */
function cleanRepo(repo: string): number {
  if (!existsSync(repo)) return 0
  try {
    const refs = git(repo, ['for-each-ref', '--format=%(refname)', 'refs/pr-xray/']).split('\n').filter(Boolean)
    for (const r of refs) git(repo, ['update-ref', '-d', r])
    git(repo, ['worktree', 'prune'])
    return refs.length
  } catch {
    return 0 // not a repo any more
  }
}

/** Returns one line per thing removed. `all`: everything, saved notes and approvals included. */
export async function clean(opts: { all: boolean; days: number; extraRepo?: string }): Promise<string[]> {
  const out: string[] = []
  const store = await import('./server/store.ts')
  const repos = new Set(store.knownRepos())
  if (opts.extraRepo) repos.add(opts.extraRepo)
  let refs = 0
  const touched: string[] = []
  for (const repo of repos) {
    if (repo.startsWith(reposDir)) continue // a cached clone: removed whole below
    const n = cleanRepo(repo)
    if (n) { refs += n; touched.push(repo) }
  }
  if (refs) out.push(`removed ${refs} pr-xray git ref${refs === 1 ? '' : 's'} from ${touched.join(', ')}`)

  if (opts.all) {
    const bytes = size(cacheDir)
    rmSync(cacheDir, { recursive: true, force: true })
    out.push(`removed ${cacheDir} (${mb(bytes)}): every saved review, note, approval and PR clone`)
    return out
  }

  const { reviews, answers } = store.prune(opts.days)
  out.push(`dropped ${reviews} review${reviews === 1 ? '' : 's'} and ${answers} cached AI answer${answers === 1 ? '' : 's'} unused for ${opts.days} days`)
  const clones = size(reposDir)
  if (clones) out.push(`removed the PR clones (${mb(clones)}); a PR link clones again when you open it`)
  for (const dir of [reposDir, handoffDir, worktreesDir]) rmSync(dir, { recursive: true, force: true })
  if (existsSync(logFile)) truncateSync(logFile)
  return out
}
