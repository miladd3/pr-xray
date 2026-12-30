# pr-xray

**AI writes 600-line pull requests. You can't read them all. pr-xray shows you the code that matters.**

Review a GitHub PR, a branch, or your uncommitted changes in a local page: important code in full, boring code summarized in one line, and every important change explained on hover. Works with Claude Code, Codex, Cursor, Copilot and other coding agents.

![pr-xray demo: important files first, why a file changed, why a change was made, and ask about the code](docs/demo.gif)

**[See it in action on the website](https://miladd3.github.io/pr-xray/)**, with the full demo video, or **[open the demo review](https://miladd3.github.io/pr-xray/demo/)** and click around the real page.

## Quick start

You need [Node.js 20+](https://nodejs.org) and git. Install the skill for your agents:

```sh
npx skills add miladd3/pr-xray
```

<details>
<summary><b>Other ways to install</b>: ask your agent, Claude Code plugin, or by hand</summary>

**Ask your agent.** Paste this into Claude Code, Codex, Cursor, GitHub Copilot (agent mode) or any coding agent:

```text
Install the pr-xray skill for yourself from https://github.com/miladd3/pr-xray.
1. Check that Node.js 20 or newer and git are installed. If not, tell me what to install and stop.
2. Clone it: git clone --depth 1 https://github.com/miladd3/pr-xray <a temp folder>
3. Copy its skills/pr-xray folder, with everything inside it (the app/ folder too), into the folder
   where you load your skills, e.g. ~/.claude/skills/pr-xray for Claude Code, ~/.copilot/skills/pr-xray for
   GitHub Copilot in VS Code, or ~/.agents/skills/pr-xray for agents using the shared folder. Replace an older
   copy if there is one.
4. Check it runs: node <that folder>/app/pr-xray.mjs --help
5. Do not create a factory.yaml in my repos. pr-xray works without one: the AI check decides which
   files are important. Add a rule only if I ask, or when you are sure a path is always important.
6. Tell me where you installed it and that I can now type "/pr-xray" followed by what to review, e.g. "/pr-xray review PR <link>", "review branch <name>"
   or "review my uncommitted changes".
```

**Claude Code plugin**: type these in Claude Code.

```
/plugin marketplace add miladd3/pr-xray
/plugin install pr-xray@pr-xray
```

**By hand**: copy the skill folder into your agent's skills folder: `~/.claude/skills/` for Claude Code, `~/.copilot/skills/` for GitHub Copilot in VS Code.

```sh
git clone --depth 1 https://github.com/miladd3/pr-xray /tmp/pr-xray
cp -r /tmp/pr-xray/skills/pr-xray ~/.claude/skills/     # or ~/.copilot/skills/
```

</details>

Then tell your coding agent what you want to review, in your own words. It opens the page for you:

```text
/pr-xray I want to merge this https://github.com/acme/shop/pull/42
/pr-xray on my uncommitted changes
/pr-xray compare feature/retry with main
/pr-xray the last 3 commits
```

`/pr-xray` works in agents with slash commands for skills (e.g. Claude Code). In any agent you can also just say `review PR https://github.com/acme/shop/pull/42` or `let me review what you just wrote`.

If pr-xray saves you review time, a ⭐ helps others find it.

## The problem

AI agents now write a lot of the pull requests. Reviewing them is the slow part. A 600-line diff where auth changes sit next to renamed DTOs looks the same line after line, so you either read all of it or skim and hope. And when you want to know why a change is there, the diff can't tell you.

## What's different

- **Important vs boring.** An AI check raises a file to important when it touches money, auth, data or a public API; everything else starts boring. Optional rules in a `factory.yaml` can pin paths you're sure about. Important files are shown in full, and you tick each one off as reviewed. Boring files collapse into a one-line summary.
- **Why this file?** Above the code, every file says in simple words why it was created or changed, and what would be missing without it. An important new file also lists the behaviors worth knowing, such as limits and edge cases. Click one to jump to its line.
- **Why this change?** Point at a change in an important file and a card says why it was made: the edge case it handles, the bug it avoids, with an example when that helps. Each explanation quotes a line of code, and pr-xray checks that the line is really there. If it isn't, or the AI wasn't sure, the card says *Likely*. For boring files, click *Explain changes*.
- **What you asked vs what you got.** If Claude Code, Codex or GitHub Copilot (VS Code chat, or the Copilot CLI) wrote the change on your machine, pr-xray reads their session logs and shows the prompt behind every file and change. It flags files that do something no prompt asked for, changes no agent session wrote, and hand-written lines hidden inside the agent's changes. The match is line by line, with no AI; the "not asked for" check uses your AI CLI, or in chat mode your AI chat writes it with the summaries. Copilot's chat format isn't documented, so if your VS Code keeps its data somewhere unusual, point `PR_XRAY_VSCODE_USER` at its `User` folder. Logs stay on your machine, but a `--static` export includes the prompts. Turn it off with `PR_XRAY_SESSIONS=0`.
- **Huge pull requests.** When a change is too large for one read, the AI first picks which groups of files nobody needs to read, such as files a tool wrote. Then it looks at a short outline of the rest and reads only the risky files in full. The page says which files got only a quick look. Pictures, models and other files that aren't text show just their size.
- **Ask about a change or a file.** The question goes out with the code, the functions around it, who calls them, and the diff. Answers are saved as review notes.

## Why not just the GitHub diff or an AI review bot?

- **The GitHub diff** shows every line with the same weight. pr-xray sorts files into important and boring, so your attention goes to auth, money, data and public APIs first.
- **AI review bots** leave comments you still have to trust. pr-xray keeps you as the reviewer: it explains the code, answers your questions about it, and checks that every explanation quotes a line that is really there.
- **Local and private.** It runs on your machine, uses the AI plan you already have (or none, in chat mode), and uploads nothing to a pr-xray service.

## GitHub Copilot in VS Code (no AI CLI needed)

pr-xray works from Copilot's chat sidebar in agent mode, with nothing else installed. When it finds no `claude` or `codex` CLI, it runs in **chat mode**:

- **Summaries, importance and explanations** come from Copilot. If Copilot wrote the change, it also checks each file against the prompts you gave it, and the page shows which prompt wrote what. pr-xray prints a task file, Copilot reads the diff and writes the answer, and the open page fills in by itself.
- **Ask** turns your question into a prompt with the code and diff. Click *Get prompt*, paste it into the Copilot chat, then paste the answer back. Answers are saved as review notes.

Install the skill into `~/.copilot/skills/pr-xray` (or the repo's `.github/skills/pr-xray`), then in agent mode ask *"review PR https://github.com/acme/shop/pull/42"*. Chat mode works with any AI chat, not only Copilot. Force it with `PR_XRAY_AI=chat`.

## Use it without an agent

The skill folder carries the whole app, so it needs only Node.js, with no `npm install`. Clone the repo once, then run it inside the git repo you want to review:

```sh
git clone --depth 1 https://github.com/miladd3/pr-xray ~/pr-xray
X=~/pr-xray/skills/pr-xray/app/pr-xray.mjs
node $X https://github.com/acme/shop/pull/42   # a GitHub PR
node $X main..feature/retry                     # two branches
node $X feature/retry                           # branch vs the default branch
node $X                                         # current branch vs the default branch
node $X --uncommitted                           # uncommitted changes (staged, unstaged, new files) vs the last commit
node $X --uncommitted main                      # current branch + uncommitted changes vs main
node $X load <key> [answer.json]                # chat mode: load the summaries your AI chat wrote
node $X stop                                    # stop the background server
node $X clean                                   # stop it and free old reviews, PR clones and pr-xray's git refs
```

`--uncommitted` reviews a snapshot of your working tree and doesn't touch your files, index or branch. Files in `.gitignore` are left out. Run it again after more edits to get a fresh page.

| Option | What it does |
| --- | --- |
| `--repo <path>` | Use another repository than the current folder |
| `--port <n>` | Listen on this port (default 4317, or the next free one) |
| `--no-open` | Print the URL without opening a browser |
| `--detach` | Run in the background and exit once the page is ready. `node $X stop` ends it, and it stops by itself after 2 idle hours (`PR_XRAY_IDLE_MINUTES`, `0` = never). Old links still open on the next run. |
| `--static out.html` | Write one self-contained HTML file with the summaries and explanations, to share. Ask is off in it. Where scripts don't run, such as a phone's file preview, it shows the summaries and explanations without the code. |

## Requirements

- **Node.js 20** or newer
- **git**
- **GitHub CLI (`gh`)**, optional: needed for private PRs. Public PRs work without it.
- **An AI CLI you're already logged in to**, optional: [Claude Code](https://docs.anthropic.com/en/docs/claude-code) (`claude`) or [Codex](https://github.com/openai/codex) (`codex`). pr-xray uses the first one that is logged in. Without one it runs in chat mode: your AI chat (e.g. GitHub Copilot) writes the summaries and answers the prompts the page gives you.

## Privacy

- The page is served on `127.0.0.1` only. Nothing is uploaded to a pr-xray service; there isn't one.
- AI requests go through the official `claude` or `codex` CLI, on your own plan, exactly as if you ran them yourself. pr-xray never reads or stores login tokens. In chat mode pr-xray makes no AI requests at all: you or your chat agent move the text.
- Its data (notes, AI answers) and the temporary git worktrees live in `~/.cache/pr-xray`. Worktrees are removed when the server stops. The only thing written into your repo is the fetched PR under `refs/pr-xray/`.

## Supported agents

The skill uses the open [Agent Skills](https://agentskills.io) format, so `npx skills add` installs it for the agents it finds on your machine: Claude Code, Codex, Cursor, Gemini CLI, GitHub Copilot, and others the `skills` CLI supports. Any other agent that reads `SKILL.md` folders works with the by-hand install.

## FAQ

**Does it cost anything?** pr-xray is free and open source. AI features use your existing Claude or ChatGPT plan through their CLIs, so they count toward that plan's usage.

**Which languages work?** Summaries, explanations and Ask work for any text file. For TypeScript/JavaScript, Python and Rust, Ask also sends the functions around the code and who calls them.

**Can I change what counts as important?** You usually don't need to. With no `factory.yaml`, every file starts as boring and the AI check raises any file that touches money, auth, data or a public API to important. Add a `factory.yaml` to the repo only for paths you're sure about:

```yaml
importance:            # first matching rule wins
  - path: "src/payments/**"
    class: important
  - ai_flags: true     # let AI raise any boring file to important
```

Without a logged-in AI CLI, nothing is raised, so every file stays boring unless a rule says otherwise. You can also flip a file's class in the page.

**Codex says the model isn't supported.** Set `PR_XRAY_CODEX_MODEL` to a model your plan offers, e.g. `PR_XRAY_CODEX_MODEL=gpt-5.6-terra`.

**How do I force one AI backend?** `PR_XRAY_AI=claude`, `codex`, `chat` or `none`.

**Where's my data?** `~/.cache/pr-xray` (or `$XDG_CACHE_HOME/pr-xray`). PR reviews also add `refs/pr-xray/*` to the repo. `node $X clean` stops the server, drops reviews and AI answers unused for 30 days (`--days <n>`), deletes the PR clones, and removes those refs; `clean --all` removes everything, notes included.

## Develop

```sh
npm install
npm run demo        # creates .demo/shop with a branch to review
npm test            # unit tests (Node.js 23+)
npm run build       # skills/pr-xray/app: pr-xray.mjs + web/ (commit it; the skill runs it. UI rules: FRONTEND.md)
node skills/pr-xray/app/pr-xray.mjs --repo .demo/shop factory/retry-charges
```

UI changed? Re-record the demo video with [scripts/demo-video](scripts/demo-video/README.md), written so an AI agent can follow it.

## License

MIT
