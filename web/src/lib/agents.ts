import type { AgentName, AgentPrompt, ChangedFile, FileAsk } from '@shared/types'

export const AGENT_NAMES: Record<AgentName, string> = { claude: 'Claude Code', codex: 'Codex', copilot: 'GitHub Copilot' }

/** "Claude Code", or "Claude Code and Codex" when both wrote part of it. */
export function agentsOf(prompts: AgentPrompt[]): string {
  return [...new Set(prompts.map((p) => AGENT_NAMES[p.agent]))].join(' and ')
}

/** A prompt's first line, cut to fit one line. */
export function shortPrompt(p: AgentPrompt, max = 90): string {
  const first = p.text.split('\n').find((l) => l.trim())?.trim() ?? ''
  return first.length > max ? `${first.slice(0, max - 1).trimEnd()}…` : first
}

/** The time of day a prompt was asked, e.g. "14:05", or '' when the log has no time. */
export function promptTime(p: AgentPrompt): string {
  const d = new Date(p.at)
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

/** What the reviewer should know about where a file's changes came from. */
export type AskState =
  /** The AI checked it against the prompts: it does something nobody asked for. */
  | 'unasked'
  /** No agent session wrote any of it. */
  | 'manual'
  /** Some of its changes came from a session, some didn't. */
  | 'partly'
  | 'asked'

export function askState(a: FileAsk): AskState {
  if (a.scope && !a.scope.asked) return 'unasked'
  if (a.fromAgent === 0) return 'manual'
  if (Object.values(a.blocks).some((p) => p === null) || a.extra) return 'partly'
  return 'asked'
}

/** Files to look at first: they do something nobody asked for, or no agent wrote them. */
export const needsLook = (f: ChangedFile) => !!f.ask && ['unasked', 'manual'].includes(askState(f.ask))
