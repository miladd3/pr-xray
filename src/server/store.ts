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
  recent: { repo: string; base: string; head: string; at: string }[]
  refs: Record<string, ReviewRef>
}

const empty = (): Data => ({ version: 1, seq: 0, cache: {}, fileState: {}, approvals: {}, threads: [], flows: [], recent: [], refs: {} })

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
  return data.cache[key] as T | undefined
}

export function cacheSet(key: string, value: unknown) {
  data.cache[key] = value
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

export function touchRecent(repo: string, base: string, head: string) {
  data.recent = [{ repo, base, head, at: now() }, ...data.recent.filter((r) => !(r.repo === repo && r.base === base && r.head === head))].slice(0, 10)
  save()
}

export function recent() {
  return clone(data.recent)
}

/** Remember what a review key points at, so /review/<key> links work after a restart. */
export function saveRef(key: string, ref: ReviewRef) {
  data.refs[key] = ref
  save()
}

export function getRef(key: string): ReviewRef | undefined {
  return data.refs[key]
}
