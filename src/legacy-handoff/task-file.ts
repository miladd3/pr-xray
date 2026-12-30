// The task file for the user's own AI chat agent (e.g. GitHub Copilot in VS Code) when there is no AI CLI: what to
// write for a review, and where. Pure text in, text out.
import { CLOSE_RULES, closeDiffs, fence, fileList, GROUPS_RULES, leftOutText, NOTES_RULES, OUTLINE_RULES, OVERVIEW_RULES, SCOPE_RULES, SOURCE_NOTE, type CloseRead, type FileLine } from '../ai/prompts.ts'

export interface TaskBase { title: string; answerFile: string; rerun: string; intent: string }

type ScopeFiles = { path: string; by: string[] }[]

/** How to answer: the start of every task. */
const howTo = (t: TaskBase, what: string) => `# pr-xray task: explain ${t.title}

pr-xray shows a review page for this change. Nothing on this machine can run AI for it, so you (the AI chat agent) write
${what} Read everything below, then write ONE JSON file to:

    ${t.answerFile}

Then run this command, so the page loads your answer (the page updates by itself):

    ${t.rerun}

If that command prints \`pr-xray: error:\`, fix the JSON file as it says and run the command again.
If you can't write to that path (e.g. your editor limits you to the workspace), write the JSON anywhere you can and
add its path to the command: \`... load <key> <your-file>\`. Delete that file afterwards if it's inside the repo.
`

/** A step of a change too large to read whole. */
const step = (t: TaskBase, what: string, example: object, rules: string, material: string) => `${howTo(t, what)}
This change is too large to read whole, so it takes a few small steps. When the command prints another
\`pr-xray: chat task:\` line, read that file again (it holds the next step) and do it. To save tokens, don't open the
changed files yourself: each step gives you what it needs.

## What to write

A JSON object, nothing else in the file:

${fence(JSON.stringify(example, null, 2))}

${rules}

Be short and concrete, plain words. Don't edit any file except the answer file. ${SOURCE_NOTE}

${material}
`

/** Large change, step 1: which groups of alike files to skip. */
export const groupsTask = (t: TaskBase & { groups: string }) => step(t, 'its explanations. This step decides which files nobody needs to read.',
  { groups: [{ id: '<G1>', skip: true, note: '<one sentence on what these files are>' }] },
  GROUPS_RULES, `## Groups\n\n${t.groups}`)

/** Large change, step 2: summaries, and which files are risky, from an outline. */
export const outlineTask = (t: TaskBase & { count: number; outlines: string; leftOut: string; scope?: ScopeFiles }) =>
  step(t, 'the summaries. This step works from an outline of each file.',
    { overall: '<what the change does, 1-2 sentences>', boringSummary: '<one line about the files that are not risky>',
      files: [{ path: '<changed file path>', summary: '<max 12 words>', risky: false, reason: '', why: '<one simple sentence>' }],
      ...(t.scope?.length ? { scope: [SCOPE_EXAMPLE] } : {}) },
    `${OUTLINE_RULES}${scopeRules(t.scope)}`,
    `## Intent\n\n${t.intent}\n${leftOutText(t.leftOut)}\n## Outlines of ${t.count} files\n\n${t.outlines}`)

/** Large change, step 3: the risky files in full. */
export const closeTask = (t: TaskBase & { files: CloseRead[] }) => step(t, 'the notes that explain its riskiest files, which are below in full.',
  { files: [{ path: '<file path>', summary: '<max 12 words>', reason: '<what to check>', why: '<2-4 simple sentences>' }],
    notes: [{ file: '<path of an edited file>', blocks: ['B1'], ...NOTE }, { file: '<path of a new file>', blocks: [], ...NOTE }],
    skipped: [{ file: '<path>', blocks: ['B2'] }] },
  CLOSE_RULES, `## Intent\n\n${t.intent}\n\n## Files\n\n${closeDiffs(t.files)}`)

// Placeholders, not this change's names, so the example can't be copied as an answer.
const NOTE = { title: '<max 8 words>', text: '<why, as short as possible>', evidence: '<one line copied from the code>', unsure: false }
const SCOPE_EXAMPLE = { path: '<changed file path>', asked: true, reason: '<one short sentence>' }

const scopeRules = (scope?: ScopeFiles) => (scope?.length ? `\n${SCOPE_RULES}
  Files to check, with the prompts whose edits wrote them ("none": by hand, or by a shell command):
${scope.map((f) => `  - ${f.path}: ${f.by.join(', ') || 'none'}`).join('\n')}` : '')

export function taskMarkdown(t: TaskBase & {
  files: FileLine[]
  /** One line per kind of file the AI doesn't get. */
  leftOut: string
  /** With the blocks of edited files numbered. */
  diff: string
  /** Files to check against what the developer asked their coding agent, with the prompts that wrote each. */
  scope?: ScopeFiles
}): string {
  const example = {
    overall: '<what the change does, 1-2 sentences>',
    boringSummary: '<one line about the boring files>',
    files: [{ path: '<changed file path>', summary: '<max 12 words>', risky: false, reason: '', why: '<2-4 simple sentences>', points: [NOTE] }],
    notes: [{ file: '<path of an edited important file>', blocks: ['B1'], ...NOTE }],
    skipped: [{ file: '<path>', blocks: ['B2'] }],
    ...(t.scope?.length ? { scope: [SCOPE_EXAMPLE] } : {}),
  }
  return `${howTo(t, 'the summaries and the notes that explain the changes.')}
## What to write

A JSON object, nothing else in the file:

${fence(JSON.stringify(example, null, 2))}

First decide which files are important: those with rule "important", and those you mark risky.

${OVERVIEW_RULES}
- notes and skipped: only for important files that already existed (edited or renamed). Files that are new or deleted get none.
${NOTES_RULES}${scopeRules(t.scope)}

Be short and concrete, plain words. Judge from the diff below; you may also read the repository.
Don't edit any file except the answer file. ${SOURCE_NOTE}

## Intent

${t.intent}

## Changed files (${t.files.length})

${fileList(t.files)}
${leftOutText(t.leftOut)}
## Diff

${fence(t.diff)}
`
}
