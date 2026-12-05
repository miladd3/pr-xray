// factory.yaml `importance` rules (SPEC §7). First matching rule wins.
import { parse } from 'yaml'
import type { FileClass } from '../shared/types.ts'

export interface ImportanceConfig {
  rules: { path: string; class: FileClass }[]
  fallback: FileClass
  aiFlags: boolean
}

export const DEFAULT_CONFIG: ImportanceConfig = {
  rules: [
    { path: '**/auth/**', class: 'important' },
    { path: '**/billing/**', class: 'important' },
    { path: '**/migrations/**', class: 'important' },
    { path: '**/*.test.*', class: 'boring' },
    { path: '**/*.spec.*', class: 'boring' },
    { path: '**/generated/**', class: 'boring' },
  ],
  fallback: 'boring',
  aiFlags: true,
}

export function parseConfig(yamlText: string | null): ImportanceConfig {
  if (!yamlText) return DEFAULT_CONFIG
  let doc: any
  try {
    doc = parse(yamlText) ?? {}
  } catch (e) {
    console.warn('[factory.yaml] invalid, using defaults:', (e as Error).message.split('\n')[0])
    return DEFAULT_CONFIG
  }
  const list: unknown[] = Array.isArray(doc.importance) ? doc.importance : []
  const cfg: ImportanceConfig = { rules: [], fallback: 'boring', aiFlags: true }
  for (const item of list) {
    if (!item || typeof item !== 'object') continue
    const r = item as Record<string, unknown>
    if (typeof r.path === 'string' && (r.class === 'important' || r.class === 'boring')) {
      cfg.rules.push({ path: r.path, class: r.class })
    }
    if (r.default === 'important' || r.default === 'boring') cfg.fallback = r.default
    if (typeof r.ai_flags === 'boolean') cfg.aiFlags = r.ai_flags
  }
  if (cfg.rules.length === 0) cfg.rules = DEFAULT_CONFIG.rules
  return cfg
}

/** Glob → RegExp: `**` any depth, `*` and `?` within one path segment, `{a,b}` alternatives. */
function globRe(glob: string): RegExp {
  let re = ''
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]
    if (c === '*' && glob[i + 1] === '*') {
      i++
      if (glob[i + 1] === '/') { i++; re += '(?:.*/)?' } else re += '.*'
    } else if (c === '*') re += '[^/]*'
    else if (c === '?') re += '[^/]'
    else if (c === '{') {
      const end = glob.indexOf('}', i)
      if (end < 0) { re += '\\{'; continue }
      re += `(?:${glob.slice(i + 1, end).split(',').map((p) => p.replace(/[.+^$()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*')).join('|')})`
      i = end
    } else re += c.replace(/[.+^$()|[\]\\]/g, '\\$&')
  }
  return new RegExp(`^${re}$`)
}
const globCache = new Map<string, RegExp>()
export function matchesGlob(path: string, glob: string): boolean {
  let re = globCache.get(glob)
  if (!re) globCache.set(glob, (re = globRe(glob)))
  return re.test(path)
}

export function classify(path: string, cfg: ImportanceConfig): { class: FileClass; source: 'rule' | 'default' } {
  for (const r of cfg.rules) if (matchesGlob(path, r.path)) return { class: r.class, source: 'rule' }
  return { class: cfg.fallback, source: 'default' }
}
