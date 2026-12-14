// Types shared by the server and the web UI.

export type FileClass = 'important' | 'boring'
/** 'generated': `.gitattributes` marks the file `linguist-generated`, so it stays boring and the AI skips it. */
export type ClassSource = 'rule' | 'default' | 'ai' | 'human' | 'generated'
export type FileStatus = 'added' | 'modified' | 'deleted' | 'renamed'
export type ChangeKind = 'added' | 'changed' | 'used'
/** 'chat': no AI CLI. Summaries and labels come from the chat agent that started pr-xray (`pr-xray load`),
 *  and Ask/Flow hand the user a prompt to paste into their own AI chat. */
export type AiBackend = 'claude' | 'codex' | 'chat' | 'none'
/** 'waiting': chat mode, until the chat agent's summaries and labels are loaded. */
export type AiStatus = 'pending' | 'done' | 'error' | 'off' | 'waiting'
export type Language = 'typescript' | 'javascript' | 'python' | 'rust' | 'text'

export interface ReviewRef {
  repo: string
  base: string
  head: string
  /** Human names when base/head are internal refs (e.g. a fetched PR). */
  baseLabel?: string
  headLabel?: string
  /** PR link, when the review came from one. */
  url?: string
}

export interface ChangedFile {
  path: string
  oldPath?: string
  status: FileStatus
  language: Language
  additions: number
  deletions: number
  class: FileClass
  classSource: ClassSource
  /** Rule class before AI/human changes, so the UI can explain the decision. */
  ruleClass: FileClass
  /** Marked `linguist-generated` in `.gitattributes`: always boring, left out of the AI's diff and labels. */
  generated?: boolean
  aiReason?: string
  summary?: string
  /** Why the change needed this file, in simple words (AI). */
  why?: string
  reviewed: boolean
}

export interface Review {
  key: string
  ref: ReviewRef
  baseSha: string
  headSha: string
  commits: { sha: string; subject: string; body: string }[]
  files: ChangedFile[]
  overview?: { overall: string; boringSummary: string }
  /** 'pending' while the AI overview pass is running; 'off' when no AI CLI is logged in. */
  aiStatus: AiStatus
  aiError?: string
  labelsStatus: AiStatus
  /** Which AI answers. `enable`: why Ask/Flow can't run and how to turn AI on.
   *  `task`: chat mode, the task file the chat agent fills to add summaries and labels, while they're missing. */
  ai: { backend: AiBackend; enable?: string; task?: string }
  /** Set for a self-contained HTML export: Ask, Flow and decisions are disabled. */
  readOnly?: boolean
  approval?: { decision: 'approved' | 'changes_requested'; at: string }
}

export interface SymbolInfo {
  name: string
  kind: string
  file: string
  /** 1-based, inclusive */
  startLine: number
  endLine: number
  change: ChangeKind
}

export interface RemovedBlock {
  /** Show the removed lines just before this 1-based line of the new file (lines+1 = at end). */
  beforeLine: number
  lines: string[]
}

export interface FileView {
  path: string
  language: Language
  content: string
  addedLines: number[]
  removed: RemovedBlock[]
  /** Identifiers in this file that code intel can resolve (hoverable). */
  knownSymbols: string[]
}

export interface SymbolLabel {
  file: string
  symbol: string
  word: string
  sentence: string
  change: ChangeKind
  source: 'pass' | 'on_demand'
}

export interface HoverInfo {
  symbol: string
  definedIn?: { file: string; line: number }
  change: ChangeKind
  label?: SymbolLabel
}

export interface AskMessage {
  role: 'user' | 'assistant'
  text: string
  at: string
}

export interface AskThread {
  id: number
  file: string
  symbol: string
  messages: AskMessage[]
  updatedAt: string
}

export interface FlowStep {
  n: number
  text: string
  file: string
  symbol: string
  exists: boolean
  reachable: boolean
  verified: boolean
  line?: number
  note?: string
}

export interface Flow {
  id: number
  question: string
  steps: FlowStep[]
  at: string
}

/** A prompt for the user to paste into their own AI chat (chat mode). */
export interface ChatPrompt {
  prompt: string
}
