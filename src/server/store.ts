// Small JSON file store (replaces node:sqlite so the CLI runs on Node 20).
// Everything is kept in memory and written to one file, atomically, shortly after each change.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { storeFile } from './paths.ts'
import type { AskMessage, AskThread, FileClass, Flow, FlowStep, ReviewRef } from '../shared/types.ts'

interface FileState { override?: FileClass; reviewed?: boolean }
interface ThreadRec extends AskThread { reviewKey: string; sessionId?: string }
interface FlowRec extends Flow { reviewKey: string }
interface Data {
  version: 1
  seq: number
  cache: Record<string, unknown>
  fileState: Record<string, Record<string, FileState>>
  approvals: Record<string, { decision: 'approved' | 'changes_requested'; at: string }>
  threads: ThreadRec[]
  flows: FlowRec[]
  refs: Record<string, ReviewRef>
  /** When each review was last opened, and each cache entry last used: `pr-xray clean` drops old ones. */
  seen: Record<string, string>
  cacheAt: Record<string, string>
}

const empty = (): Data => ({ version: 1, seq: 0, cache: {}, fileState: {}, approvals: {}, threads: [], flows: [], refs: {}, seen: {}, cacheAt: {} })

function load(): Data {
  try {
    const d = JSON.parse(readFileSync(storeFile, 'utf8')) as Data
    return d?.version === 1 ? { ...empty(), ...d } : empty()
  } catch {
    return empty()
  }
}

const data = load()
let timer: ReturnType<typeof setTimeout> | undefined

function save() {
  clearTimeout(timer)
  timer = setTimeout(flush, 200)
}

/** Write pending changes now (called on exit). */
export function flush() {
  clearTimeout(timer)
  mkdirSync(dirname(storeFile), { recursive: true })
  const tmp = `${storeFile}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify(data))
  renameSync(tmp, storeFile)
}

const now = () => new Date().toISOString()
const clone = <T>(v: T): T => structuredClone(v)

export function cacheGet<T>(key: string): T | undefined {
  const v = data.cache[key] as T | undefined
  if (v !== undefined) data.cacheAt[key] = now() // written with the next change or on exit
  return v
}

export function cacheSet(key: string, value: unknown) {
  data.cache[key] = value
  data.cacheAt[key] = now()
  save()
}

export function fileStates(reviewKey: string) {
  return new Map(Object.entries(data.fileState[reviewKey] ?? {}))
}

export function setFileState(reviewKey: string, path: string, patch: { override?: FileClass | null; reviewed?: boolean }) {
  const forReview = (data.fileState[reviewKey] ??= {})
  const s = (forReview[path] ??= {})
  if (patch.override !== undefined) s.override = patch.override ?? undefined
  if (patch.reviewed !== undefined) s.reviewed = patch.reviewed
  save()
}

export function addApproval(reviewKey: string, decision: 'approved' | 'changes_requested') {
  data.approvals[reviewKey] = { decision, at: now() }
  save()
}

export function lastApproval(reviewKey: string) {
  return data.approvals[reviewKey]
}

const publicThread = ({ reviewKey: _k, sessionId: _s, ...t }: ThreadRec): AskThread => clone(t)

export function threads(reviewKey: string): AskThread[] {
  return data.threads.filter((t) => t.reviewKey === reviewKey)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).map(publicThread)
}

export function thread(id: number): (AskThread & { sessionId?: string }) | undefined {
  const t = data.threads.find((x) => x.id === id)
  if (!t) return undefined
  const { reviewKey: _k, ...rest } = t
  return clone(rest)
}

export function publicThreadById(id: number): AskThread {
  return publicThread(data.threads.find((x) => x.id === id)!)
}

export function createThread(reviewKey: string, file: string, symbol: string): number {
  const id = ++data.seq
  data.threads.push({ id, reviewKey, file, symbol, messages: [], updatedAt: now() })
  save()
  return id
}

export function saveThread(id: number, messages: AskMessage[], sessionId?: string) {
  const t = data.threads.find((x) => x.id === id)
  if (!t) return
  t.messages = clone(messages)
  if (sessionId) t.sessionId = sessionId
  t.updatedAt = now()
  save()
}

export function flows(reviewKey: string): Flow[] {
  return data.flows.filter((f) => f.reviewKey === reviewKey).reverse()
    .map(({ reviewKey: _k, ...f }) => clone(f))
}

export function saveFlow(reviewKey: string, question: string, steps: FlowStep[]): Flow {
  const f: FlowRec = { id: ++data.seq, reviewKey, question, steps, at: now() }
  data.flows.push(f)
  save()
  const { reviewKey: _k, ...out } = f
  return clone(out)
}

/** Remember what a review key points at, so /review/<key> links work after a restart. */
export function saveRef(key: string, ref: ReviewRef) {
  data.refs[key] = ref
  data.seen[key] = now()
  save()
}

/** Every repo a saved review points at. */
export function knownRepos(): string[] {
  return [...new Set(Object.values(data.refs).map((r) => r.repo))]
}

/** Drop reviews not opened, and cached AI answers not used, for `days` days. Entries from before
 *  this was tracked count as used now, so they get the full `days` from the first clean. */
export function prune(days: number): { reviews: number; answers: number } {
  const cutoff = new Date(Date.now() - days * 86_400_000).toISOString()
  const stamp = now()
  const old = new Set<string>()
  for (const k of new Set([...Object.keys(data.refs), ...Object.keys(data.fileState), ...Object.keys(data.approvals),
    ...data.threads.map((t) => t.reviewKey), ...data.flows.map((f) => f.reviewKey)])) {
    if ((data.seen[k] ??= stamp) < cutoff) old.add(k)
  }
  for (const k of old) {
    delete data.refs[k]; delete data.seen[k]; delete data.fileState[k]; delete data.approvals[k]
    for (const c of Object.keys(data.cache)) if (c === `overview:${k}` || c.startsWith(`why:${k}:`)) delete data.cache[c]
  }
  data.threads = data.threads.filter((t) => !old.has(t.reviewKey))
  data.flows = data.flows.filter((f) => !old.has(f.reviewKey))
  let answers = 0
  for (const c of Object.keys(data.cache)) {
    if ((data.cacheAt[c] ??= stamp) < cutoff) { delete data.cache[c]; answers++ }
  }
  for (const c of Object.keys(data.cacheAt)) if (!(c in data.cache)) delete data.cacheAt[c]
  flush()
  return { reviews: old.size, answers }
}

export function getRef(key: string): ReviewRef | undefined {
  return data.refs[key]
}
