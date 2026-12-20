// The task file for the user's own AI chat agent (e.g. GitHub Copilot in VS Code) when there is no AI CLI: what to
// write for a review, and where. Pure text in, text out.
import { fence, fileList, NOTES_RULES, OVERVIEW_RULES, SCOPE_RULES, SOURCE_NOTE, type FileLine } from '../ai/prompts.ts'

export function taskMarkdown(t: {
  title: string
  answerFile: string
  rerun: string
  intent: string
  files: FileLine[]
  /** With the blocks of edited files numbered. */
  diff: string
  diffCut: boolean
  /** Files to check against what the developer asked their coding agent, with the prompts that wrote each. */
  scope?: { path: string; by: string[] }[]
}): string {
  // Placeholders, not this change's names, so the example can't be copied as an answer.
  const note = { title: '<max 8 words>', text: '<why, as short as possible>', evidence: '<one line copied from the code>', unsure: false }
  const example = {
    overall: '<what the change does, 1-2 sentences>',
    boringSummary: '<one line about the boring files>',
    files: [{ path: '<changed file path>', summary: '<max 12 words>', risky: false, reason: '', why: '<2-4 simple sentences>', points: [note] }],
    notes: [{ file: '<path of an edited important file>', blocks: ['B1'], ...note }],
    skipped: [{ file: '<path>', blocks: ['B2'] }],
    ...(t.scope?.length ? { scope: [{ path: '<changed file path>', asked: true, reason: '<one short sentence>' }] } : {}),
  }
  return `# pr-xray task: explain ${t.title}

pr-xray shows a review page for this change. Nothing on this machine can run AI for it, so you (the AI chat agent) write
the summaries and the notes that explain the changes. Read everything below, then write ONE JSON file to:

    ${t.answerFile}

Then run this command, so the page loads your answer (the page updates by itself):

    ${t.rerun}

If that command prints \`pr-xray: error:\`, fix the JSON file as it says and run the command again.
If you can't write to that path (e.g. your editor limits you to the workspace), write the JSON anywhere you can and
add its path to the command: \`... load <key> <your-file>\`. Delete that file afterwards if it's inside the repo.

## What to write

A JSON object, nothing else in the file:

${fence(JSON.stringify(example, null, 2))}

First decide which files are important: those with rule "important", and those you mark risky.

${OVERVIEW_RULES}
- notes and skipped: only for important files that already existed (edited or renamed). Files that are new or deleted get none.
${NOTES_RULES}
${t.scope?.length ? `${SCOPE_RULES}
  Files to check, with the prompts whose edits wrote them ("none": by hand, or by a shell command):
${t.scope.map((f) => `  - ${f.path}: ${f.by.join(', ') || 'none'}`).join('\n')}
` : ''}
Be short and concrete, plain words. Judge from the diff below; you may also read the repository.
Don't edit any file except the answer file. ${SOURCE_NOTE}

## Intent

${t.intent}

## Changed files (${t.files.length})

${fileList(t.files)}

## Diff${t.diffCut ? ' (cut short: read the changed files for the rest)' : ''}

${fence(t.diff)}
`
}
