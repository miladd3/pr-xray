---
name: pr-xray
description: Review a pull request or git branch in a local web page that shows the important code in full, summarizes the boring parts, and explains each symbol. Use when the user wants to review, understand, or approve a PR (GitHub link) or a branch ("review branch X against main", "help me review PR 123").
---

# pr-xray

pr-xray opens a local review page for a PR or branch. The user reads the page in their browser; your job is to start it and hand them the link.

## Steps

1. Pick the target from the user's request:
   - GitHub PR link: `https://github.com/<owner>/<repo>/pull/<n>`
   - Two branches: `<base>..<head>` (e.g. `main..feature/login`)
   - One branch: `<head>` (compared with the repo's default branch)
   - Nothing named: omit the target (current branch vs default branch)
2. From inside the repository, run:

   ```sh
   npx -y pr-xray@latest <target> --detach
   ```

   `--detach` starts the server in the background and returns once the page is ready, so the command exits on its own. Add `--repo <path>` when the repo is not the current folder. A PR link also works outside any repo (pr-xray keeps a clone in its cache).
3. Done when the command printed a line starting with `http://127.0.0.1:`. Give the user that exact URL and tell them:
   - It runs only on their machine; nothing is uploaded. AI help uses their own logged-in `claude` or `codex` CLI.
   - Hover a name for its label, click it to ask about it, and use the Flow tab to trace what runs.
   - Stop the server later with `npx -y pr-xray@latest stop`.

   If the output also has a line ending in `run this yourself in a terminal: <command>`, your environment may stop the server when your command ends. Give the user that command too, so they can start the page themselves if the link doesn't open.

## When it fails

pr-xray prints one line starting with `pr-xray: error:`. Relay it and suggest the fix:

| Error says | Fix |
| --- | --- |
| `not a git repository` | Run from inside the repo, or pass `--repo <path>`. |
| `unknown branch or ref` | Check the name with `git branch -a`; fetch it first if it only exists on a remote. |
| `install GitHub CLI` | Private PR: install `gh` (https://cli.github.com) and run `gh auth login`. |
| `needs Node.js 20` | Install Node.js 20 or newer. |

If the output says `AI: off`, the page still works (diff, important/boring split, code view). For labels, Ask and Flow, the user installs Claude Code and runs `claude` once to log in, or installs Codex and runs `codex login`, then runs the command again.
