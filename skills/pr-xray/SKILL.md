---
name: pr-xray
description: Review code changes in a local web page that shows the important code in full, summarizes the boring parts, and explains why each file and change was made. Works on a GitHub pull request, a branch, or uncommitted changes in the working tree. Use when the user wants to review, understand, approve or merge changes, for example "review PR <link>", "I want to merge this <link>", "review branch X against main", "review my uncommitted changes", or "let me review what you just wrote".
argument-hint: "[what to review, in plain words: a PR link, a branch, uncommitted changes…]"
---

# pr-xray

pr-xray opens a local review page for a set of changes. The user reads the page in their browser. Your job is to start it and give them the link. The whole app is in this skill's `app/` folder, so it needs only Node.js 20+ and git: no npm install, no npx.

## Steps

1. Work out what to review from the user's words. They ask in plain language, often as `/pr-xray <anything>`, e.g. `/pr-xray i wanna merge this <link>` or `/pr-xray on uncommitted changes`. The text after `/pr-xray` is their request, not CLI arguments: never pass it through as is. Turn it into the arguments below:

   | The user says something like | Arguments |
   | --- | --- |
   | "review / check / merge this PR `<GitHub PR link>`" | the link, e.g. `https://github.com/acme/shop/pull/42`. pr-xray reads the PR's base and head branches and fetches them itself: don't check anything out. |
   | "PR #42", "pull request 42" (no link) | build the link from `git remote get-url origin`: `https://github.com/<owner>/<repo>/pull/42` |
   | "my uncommitted changes", "what you just wrote", "before I commit" | `--uncommitted` |
   | "my branch with the uncommitted changes, against main" | `--uncommitted main` |
   | "compare feature/login with main", "merge feature/login into main" | `main..feature/login` (the branch merged *into* comes first) |
   | "review branch feature/login" | `feature/login` (against the default branch) |
   | "the last commit", "the last 3 commits" | `HEAD~1..HEAD`, `HEAD~3..HEAD` |
   | "this branch", or nothing else | no arguments: the current branch against the default branch |

   - Other links (GitLab, Bitbucket, a GitHub `/compare/base...head` page) can't be opened directly. If the repo is checked out here, read the two branch names from the link, `git fetch` them, and use `<base>..<head>`, adding `origin/` when only the remote has them. Otherwise tell the user pr-xray only opens GitHub pull request links.
   - For code you just wrote and didn't commit, use `--uncommitted`. Don't commit or stash anything to make it reviewable: pr-xray takes a snapshot and leaves their files, index and branch as they are.
   - Ask only when the request truly fits two rows, e.g. "review my work" when there are both new commits on the branch and uncommitted changes.

2. Run the bundled app with node from inside the repository. `app/pr-xray.mjs` sits next to this SKILL.md, so use its absolute path:

   ```sh
   node <this skill's folder>/app/pr-xray.mjs <arguments> --detach
   ```

   With `--detach`, it starts the server in the background and returns once the page is ready. Add `--repo <path>` when the repo isn't the current folder. A PR link also works outside any repo, because pr-xray keeps a clone in its cache.

3. The page is ready when the output has a line starting with `http://127.0.0.1:`. Give the user that exact URL and tell them:
   - It runs only on their machine. pr-xray uploads nothing itself. AI help comes from their own logged-in `claude` or `codex` CLI, or, without one, from their AI chat (you).
   - Each file says above its code why it was created or changed. They can point at a marked change to see why it was made, and ask about a change or a whole file.
   - To stop it later, they run the command printed after `Stop it with:`. It also stops by itself after 2 idle hours. To free disk space and old reviews, they run the same command with `clean` instead of `stop`.

   If the output also has a line starting with `pr-xray: chat task:`, you aren't done yet: do step 4.

   If the output also has a line ending in `run this yourself in a terminal: <command>`, your environment may stop the server when your command ends. Give the user that command too, so they can start the page themselves if the link doesn't open.

   For uncommitted changes, the page shows them as they were when you ran the command. After more edits, run the command again to get a fresh page.

4. **Chat mode** (only when the output has `pr-xray: chat task: <path>`). No AI CLI is installed, for example when you are GitHub Copilot in VS Code, so you write the page's summaries and explanations yourself:

   1. Give the user the URL first and say the summaries and explanations appear on the page in a minute.
   2. Read the task file at `<path>`. If your file tools can't open files outside the workspace, read it with `cat <path>` in the terminal.
   3. Do what it says: write one JSON file in the shape it shows. For most changes that is an overview; for every changed file a summary, a risk flag and a simple-words "why" (why the change needed that file); key behaviors for important new files; and notes that explain the numbered change blocks of important edited files. Copy each note's "evidence" line exactly from the code: pr-xray checks it. Write it to the answer path the task names. If you can't write there, write it anywhere you're allowed to.
   4. Run the `load` command the task gives. If you wrote the answer somewhere else, add that file's path at the end. If the command prints `pr-xray: error:`, fix the JSON as it says and run it again. If the answer file is inside the repo, delete it once loading succeeds.
   5. If it prints another `pr-xray: chat task:` line, the change is too large to read whole and has more steps (up to three in all). The task file now holds the next step: read it again, and do 3 and 4 again. Answer from what the task gives you, without opening the changed files yourself: that keeps the tokens low.
   6. When it prints `loaded summaries for …` and no new task, tell the user the page has updated by itself and how many files are now marked important.

   Don't skip this step and don't make up content you didn't check: the user decides what to review in detail based on it.

   In chat mode, Ask and Explain in the page give the user a prompt to paste into their AI chat, which is often you. When a pasted message starts with "I'm reviewing a code change", answer exactly in the format it asks for, short and concrete. Don't edit any file to answer it.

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
| `no review with key` (from `load`) | The server was stopped. Start the review again with the same arguments, then run `load` again. |

If the output says `AI: off`, `PR_XRAY_AI=none` is set. The page still works (the diff, the important/boring split and the code view), but nothing gets summarized or explained.
