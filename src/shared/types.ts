// Types shared by the server and the web UI.

export type FileClass = 'important' | 'boring'
/** 'generated': `.gitattributes` marks the file `linguist-generated`, so it stays boring and the AI skips it. */
export type ClassSource = 'rule' | 'default' | 'ai' | 'human' | 'generated' | 'leftOut'
export type FileStatus = 'added' | 'modified' | 'deleted' | 'renamed'
/** 'chat': no AI CLI. Summaries and notes come from the chat agent that started pr-xray (`pr-xray load`),
 *  and Ask hands the user a prompt to paste into their own AI chat. */
export type AiBackend = 'claude' | 'codex' | 'chat' | 'none'
/** 'waiting': chat mode, until the chat agent's summaries and notes are loaded. */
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
  /** The PR's title and description. Anyone can write these, so prompts treat them as information only. */
  title?: string
  body?: string
}

/** One unbroken run of changed lines in an existing file. */
export interface Block {
  /** B1, B2, … per file */
  id: string
  /** Added lines in the new file, 1-based and inclusive. Nothing added: `endLine` is `startLine - 1`, and the
   *  removed lines were just before `startLine`. */
  startLine: number
  endLine: number
}

/** Why a change was made (AI), checked against the code. */
export interface Note {
  /** The blocks it explains. Empty for a key behavior of a new file. */
  blocks: string[]
  title: string
  text: string
  /** A line of the code that shows it, as it is in the code. */
  evidence?: string
  /** Where to look in the new file. */
  line?: number
  /** A guess: the AI wasn't sure, or the line it quoted isn't in the code. */
  likely: boolean
}

export interface FileNotes {
  notes: Note[]
  /** Blocks the AI left out because they're obvious, e.g. imports. */
  skipped: string[]
}

export type AgentName = 'claude' | 'codex' | 'copilot'

/** Something the developer asked their coding agent, read from the agent's session log on this machine. */
export interface AgentPrompt {
  /** P1, P2, … in the order they were asked. */
  id: string
  agent: AgentName
  text: string
  /** ISO time, when the log has it. */
  at: string
  session: string
  /** How many changed files it wrote part of (0: it changed nothing in this diff, e.g. a question). */
  files: number
}

/** Where a file's changes came from, matched line by line against the agent's edits. */
export interface FileAsk {
  /** The prompts that wrote part of it, in order. */
  prompts: string[]
  /** Each change block (B1…, or B1 for a new file) → the prompt that wrote it, or null: no agent session wrote it
   *  (written by hand, or by a shell command). */
  blocks: Record<string, string | null>
  /** Added lines inside a change the agent wrote that no agent edit wrote (up to 5 per change), by change block. */
  extra?: Record<string, string[]>
  /** Share of its changed lines that an agent session wrote, 0 to 1. */
  fromAgent: number
  /** The AI's check against the prompts. `asked: false`: the change does something nobody asked for. */
  scope?: { asked: boolean; reason: string }
}

/** Why the AI didn't read a file. 'group': the AI chose to skip it with others like it. */
export interface LeftOut {
  kind: 'binary' | 'lock' | 'generated' | 'group'
  /** Names the files it is listed with, e.g. ".png files". */
  label: string
  note: string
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
  /** Marked `linguist-generated` in `.gitattributes`: always boring, left out of the AI's diff and notes. */
  generated?: boolean
  leftOut?: LeftOut
  /** Only for a change too large to read whole: read in full, only an outline of it, or not at all. */
  look?: 'full' | 'outline' | 'none'
  aiReason?: string
  summary?: string
  /** Why the change needed this file, in simple words (AI). */
  why?: string
  /** Notes on an edited file's blocks, or the key behaviors of a new file. Missing: nobody explained it yet. */
  notes?: FileNotes
  /** How many change blocks it has (0 for new and deleted files). */
  blockCount: number
  reviewed: boolean
  /** Missing when no agent session on this machine wrote any of the review's changes. */
  ask?: FileAsk
}

export interface Review {
  key: string
  ref: ReviewRef
  baseSha: string
  headSha: string
  commits: { sha: string; subject: string; body: string }[]
  files: ChangedFile[]
  overview?: { overall: string; boringSummary: string }
  /** What the developer asked their coding agent in the sessions that wrote this change. Empty: none found. */
  prompts: AgentPrompt[]
  /** 'pending' while the agents' session logs are read; 'off' with PR_XRAY_SESSIONS=0. */
  askStatus: AiStatus
  /** The AI's check of each file against the prompts. 'off' when there are no prompts or no AI CLI. */
  scopeStatus: AiStatus
  /** 'pending' while the AI overview pass is running; 'off' when no AI CLI is logged in. */
  aiStatus: AiStatus
  aiError?: string
  notesStatus: AiStatus
  notesError?: string
  /** Which AI answers. `enable`: why Ask can't run and how to turn AI on.
   *  `task`: chat mode, the task file the chat agent fills to add summaries and notes, while they're missing. */
  ai: { backend: AiBackend; enable?: string; task?: string }
  /** Set for a self-contained HTML export: Ask is disabled. */
  readOnly?: boolean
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
  /** Change blocks of an edited file. */
  blocks: Block[]
  /** Not text, so only its size in bytes is shown. A side that doesn't exist is missing. */
  binary?: { before?: number; after?: number }
}

export interface AskMessage {
  role: 'user' | 'assistant'
  text: string
  at: string
}

/** What a question is about: a change (`blocks`), a whole file (no `symbol`), or a name (older notes). */
export interface AskTarget {
  file: string
  /** The change's title or the name. Empty for a whole file. */
  symbol: string
  blocks?: string[]
}

export interface AskThread extends AskTarget {
  id: number
  messages: AskMessage[]
  updatedAt: string
}

/** A prompt for the user to paste into their own AI chat (chat mode). */
export interface ChatPrompt {
  prompt: string
}
