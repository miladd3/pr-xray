// The shapes the AI answers in: TypeScript types and the JSON schemas that ask a CLI for structured output.
// Every listed field is required.
import type { RawNote } from '../diff/blocks.ts'

export interface Overview {
  overall: string
  boringSummary: string
  files: { path: string; summary: string; risky: boolean; reason: string; why: string; points?: RawNote[] }[]
}

/** Which groups of alike files the AI doesn't need to read. */
export interface GroupsAnswer {
  groups: { id: string; skip: boolean; note: string }[]
}

/** Notes, and the summaries again, now that the files were read in full. */
export interface CloseAnswer extends NotesAnswer {
  files: { path: string; summary: string; reason: string; why: string }[]
}

export interface NotesAnswer {
  notes: (RawNote & { file: string })[]
  skipped: { file: string; blocks: string[] }[]
}

// JSON schemas for structured AI output: every listed field is required.
const STR = { type: 'string' }

const object = (properties: Record<string, object>) => ({ type: 'object', required: Object.keys(properties), properties })

const listOf = (name: string, item: object) => object({ [name]: { type: 'array', items: item } })

const BOOL = { type: 'boolean' }

const LIST = { type: 'array', items: STR }

const EXPLAINED = { title: STR, text: STR, evidence: STR, unsure: BOOL }

export const OVERVIEW_SCHEMA = object({
  overall: STR, boringSummary: STR,
  files: { type: 'array', items: object({ path: STR, summary: STR, risky: BOOL, reason: STR, why: STR,
    points: { type: 'array', items: object(EXPLAINED) } }) },
})

export const GROUPS_SCHEMA = listOf('groups', object({ id: STR, skip: BOOL, note: STR }))

/** The overview of a change too large to read whole: no key behaviors, they come from the full read. */
export const OUTLINE_SCHEMA = object({
  overall: STR, boringSummary: STR,
  files: { type: 'array', items: object({ path: STR, summary: STR, risky: BOOL, reason: STR, why: STR }) },
})

export const SCOPE_SCHEMA = listOf('files', object({ path: STR, asked: BOOL, reason: STR }))

export const NOTES_SCHEMA = object({
  notes: { type: 'array', items: object({ file: STR, blocks: LIST, ...EXPLAINED }) },
  skipped: { type: 'array', items: object({ file: STR, blocks: LIST }) },
})

export const CLOSE_SCHEMA = object({
  files: { type: 'array', items: object({ path: STR, summary: STR, reason: STR, why: STR }) },
  ...NOTES_SCHEMA.properties,
})
