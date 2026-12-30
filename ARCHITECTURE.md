# Architecture

pr-xray is a CLI that starts a small local server and a Vue page. The source is grouped by what each part does,
so you can find a feature by its folder name. The UI is described in [FRONTEND.md](FRONTEND.md).

## `src/`: CLI and server

| Folder | What it does |
| --- | --- |
| `cli/` | The command line. `main.ts` reads the arguments and runs a command; `server-process.ts` finds, starts and stops the background server; `target.ts` turns a PR link or branch names into what to review; `static-export.ts` writes `--static` files, and `static-page.ts` their version for places without scripts; `clean.ts` is `pr-xray clean`. |
| `server/` | The HTTP server. `routes.ts` lists every API route; `http.ts` serves them and the built UI. |
| `review/` | A review from start to end. `state.ts` opens and builds a review and puts together what the page shows; `reading.ts` decides what the AI reads (see below); `passes.ts` runs the background AI passes (overview, notes, scope check); `ask.ts` and `explain.ts` answer what the reviewer asks for; `cache.ts` saves and reads back what the AI wrote; `file-view.ts` and `worktree.ts` give the code at the change. |
| `ai/` | Calling the AI. `runner.ts` picks the backend and queues calls; `claude.ts` and `codex.ts` run each CLI; `prompts.ts` holds every prompt and writing rule; `schemas.ts` holds the answer shapes. |
| `sessions/` | What the developer asked their coding agent, from the agent's own logs. One file per agent (`claude.ts`, `codex.ts`, `copilot.ts`); `read.ts` finds the logs; `attribute.ts` matches their edits to the diff. No AI. |
| `legacy-handoff/` | The path for machines with no AI CLI: the user's own AI chat (e.g. GitHub Copilot in VS Code) does the AI work. `task.ts` and `task-file.ts` write the task file for the chat agent and load its answer; `paste.ts` gives prompts to paste and keeps the answers pasted back; `answers.ts` checks those answers; `load-command.ts` is `pr-xray load`; `routes.ts` adds its API routes. |
| `diff/` | Reading a diff, no AI: change blocks (`blocks.ts`), important or boring (`classify.ts`), what to skip or outline in a large change (`triage.ts`), and functions and who calls them (`symbols.ts`). |
| `git/` | The only module that runs `git` for a review. |
| `store/` | Where data lives: the JSON store (`store.ts`) and the cache folder (`paths.ts`). |
| `shared/` | Types used by both the server and the UI. |

## How a review flows

```
cli/main.ts ──starts──▶ server/http.ts ──routes.ts──▶ review/state.ts ──▶ diff/, git/, sessions/
                                                          │
                              AI CLI found ───────────────┼──────────────── no AI CLI
                                   ▼                                              ▼
                     review/passes.ts, ask.ts, explain.ts             legacy-handoff/ (task file, paste)
                                   ▼
                     ai/runner.ts ─▶ ai/claude.ts or ai/codex.ts
```

What the AI writes is saved in the store through `review/cache.ts`, whichever way it arrived, so the page reads it the
same way.

## What the AI reads

Files git has no text for, lock files and files marked `linguist-generated` are never sent. If the rest fits in one
prompt (`MAX_DIFF`), the AI reads it whole. If not, `review/reading.ts` takes it in steps, in the CLI and in chat mode:

1. **Groups.** Files are grouped by type, folder and status. The AI sees counts and two short samples of each group and
   says which to skip. pr-xray has no list of file types to skip, so this works in any codebase.
2. **Outline.** The AI sees the least indented changed lines of each file that's left (up to 300 files), writes the
   summaries and flags the risky files. If the rest now fits in one prompt, it is read whole instead.
3. **Full read.** The important files, riskiest first, up to `MAX_FULL`.

`ChangedFile.leftOut` and `look` tell the page what was skipped and what got only an outline.

## Rules of thumb

- A new agent log format is one new file in `sessions/`, exported from `sessions/index.ts`.
- A new AI question is a prompt in `ai/prompts.ts`, a schema in `ai/schemas.ts` if it answers in JSON, and a function in `review/`.
- Anything that only exists because there is no AI CLI goes in `legacy-handoff/`.
- Pure text-in, text-out modules (`ai/prompts.ts`, `legacy-handoff/task-file.ts`, `legacy-handoff/answers.ts`, `diff/`, `sessions/` parsers) don't import the store, so tests can load them directly.
