---
name: pr-xray
description: Review code changes in a local web page that shows the important code in full, summarizes the boring parts, and explains each symbol. Works on a GitHub pull request, a branch, or uncommitted changes in the working tree. Use when the user wants to review, understand, or approve changes, for example "review PR <link>", "review branch X against main", "review my uncommitted changes", or "let me review what you just wrote".
---

# pr-xray

pr-xray opens a local review page for a set of changes. The user reads the page in their browser. Your job is to start it and give them the link. The whole app is in this skill's `app/` folder, so it needs only Node.js 20+ and git: no npm install, no npx.

## Steps

1. Choose what to review from the user's request:

   | The user wants to review | Arguments |
   | --- | --- |
   | A GitHub PR | `https://github.com/<owner>/<repo>/pull/<n>` |
   | One branch against another | `<base>..<head>`, e.g. `main..feature/login` |
   | A branch against the default branch | `<head>` |
   | The current branch against the default branch | nothing |
   | Uncommitted changes only (staged, unstaged and new files) | `--uncommitted` |
   | The current branch plus its uncommitted changes, against a base | `--uncommitted <base>`, e.g. `--uncommitted main` |

   If the user asks to review code you just wrote and didn't commit, use `--uncommitted`. Don't commit or stash anything to make it reviewable: pr-xray takes a snapshot and leaves their files, index and branch as they are. If it's unclear whether they mean the uncommitted changes or the whole branch, and both exist, ask.

2. Run the bundled app with node from inside the repository. `app/pr-xray.mjs` sits next to this SKILL.md, so use its absolute path:

   ```sh
   node <this skill's folder>/app/pr-xray.mjs <arguments> --detach
   ```

   With `--detach`, it starts the server in the background and returns once the page is ready. Add `--repo <path>` when the repo isn't the current folder. A PR link also works outside any repo, because pr-xray keeps a clone in its cache.

3. You're done when the output has a line starting with `http://127.0.0.1:`. Give the user that exact URL and tell them:
   - It runs only on their machine and nothing is uploaded. AI help uses their own logged-in `claude` or `codex` CLI.
   - They can hover a name for its label, click it to ask about it, and use the Flow tab to trace what runs.
   - To stop it later, they run the command printed after `Stop it with:`.

   If the output also has a line ending in `run this yourself in a terminal: <command>`, your environment may stop the server when your command ends. Give the user that command too, so they can start the page themselves if the link doesn't open.

   For uncommitted changes, the page shows them as they were when you ran the command. After more edits, run the command again to get a fresh page.

## factory.yaml: leave it out unless you're sure

pr-xray works without a `factory.yaml`. Every file starts as boring, and the AI check raises any file that touches money, auth, data or a public API to important. That's the right setup for most repos, so don't create the file and don't add rules on your own.

Add a rule only when the user asks for one, or when you're sure a path is always important (or always boring) in every change, for example because the user or the repo's docs say so. Add only that rule and keep `ai_flags: true`:

```yaml
importance:            # first matching rule wins
  - path: "src/payments/**"
    class: important
  - ai_flags: true     # AI may still raise any boring file to important
```

## When it fails

pr-xray prints one line starting with `pr-xray: error:`. Pass it on to the user along with the fix:

| The error says | Fix |
| --- | --- |
| `not a git repository` | Run it from inside the repo, or pass `--repo <path>`. |
| `unknown branch or ref` | Check the name with `git branch -a`. If it's only on a remote, fetch it first. |
| `nothing new compared with` | The current branch has no commits beyond the base. If the user has uncommitted work, use `--uncommitted`. |
| `no uncommitted changes` | Nothing is uncommitted. Review a branch or PR instead. |
| `install GitHub CLI` | Private PR: install `gh` (https://cli.github.com) and run `gh auth login`. |
| `needs Node.js 20` | Install Node.js 20 or newer. |

If the output says `AI: off`, the page still works: the diff, the important/boring split and the code view. Every file stays boring, though, because nothing raises it. To get AI help, the user installs Claude Code and runs `claude` once to log in, or installs Codex and runs `codex login`, then runs the command again.
