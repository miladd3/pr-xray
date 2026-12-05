# pr-xray

**See what a pull request actually does before you approve it.** pr-xray opens a local review page where the important code is shown in full, the boring code is summarized, and every name explains itself on hover.

```sh
npx skills add OWNER/pr-xray
```

Then tell your coding agent: *"review PR https://github.com/acme/shop/pull/42"* or *"review branch feature/retry against main"*. It opens the page for you.

![pr-xray review page](docs/screenshot.png)
<!-- TODO: replace with a GIF of hover → ask → flow on the demo repo -->

## The problem

AI agents now write a lot of the pull requests. Reviewing them is the slow part. A 600-line diff where auth changes sit next to renamed DTOs looks the same line after line, so you either read all of it or skim and hope. And when you want to know what a function does or what runs when a user hits Pay, the diff can't tell you.

## What's different

- **Important vs boring.** Files are classed by rules you keep in the repo (`factory.yaml`, optional) and by an AI check that raises a "boring" file when it touches money, auth, data or a public API. Important files are shown in full and must be marked reviewed before you approve. Boring files collapse into a one-line summary.
- **Hover labels.** Every name in the code gets a one-word label (`retries`, `validates`, `pays`) and one plain sentence, plus whether this change added, changed or only used it.
- **Ask per symbol.** Click a name and ask about it. The question goes out with that symbol's code, its callers and callees, and the diff. Answers are saved as review notes.
- **Checked runtime flow.** Ask "what runs when checkout is submitted?" and get a numbered path through the code. Each step names a file and a symbol, and pr-xray checks that the symbol exists there and is called by an earlier step. Unchecked steps are flagged, not hidden.

## Use it without an agent

Inside a git repo:

```sh
npx -y pr-xray@latest https://github.com/acme/shop/pull/42   # a GitHub PR
npx -y pr-xray@latest main..feature/retry                     # two branches
npx -y pr-xray@latest feature/retry                           # branch vs the default branch
npx -y pr-xray@latest                                         # current branch vs the default branch
```

| Option | What it does |
| --- | --- |
| `--repo <path>` | Use another repository than the current folder |
| `--port <n>` | Listen on this port (default 4317, or the next free one) |
| `--no-open` | Print the URL without opening a browser |
| `--detach` | Run in the background and exit once the page is ready (`pr-xray stop` ends it) |
| `--static out.html` | Write one self-contained HTML file with the summaries and labels, to share. Ask and Flow are off in it. |

## Requirements

- **Node.js 20** or newer
- **git**
- **GitHub CLI (`gh`)**, optional: needed for private PRs. Public PRs work without it.
- **An AI CLI you're already logged in to**, optional: [Claude Code](https://docs.anthropic.com/en/docs/claude-code) (`claude`) or [Codex](https://github.com/openai/codex) (`codex`). pr-xray uses the first one that is logged in. Without one, the page still works (diff, important/boring split, code view) and each AI feature tells you how to turn it on.

## Privacy

- The page is served on `127.0.0.1` only. Nothing is uploaded to a pr-xray service; there isn't one.
- AI requests go through the official `claude` or `codex` CLI, on your own plan, exactly as if you ran them yourself. pr-xray never reads or stores login tokens.
- Its data (notes, labels cache) and the temporary git worktrees live in `~/.cache/pr-xray`. Worktrees are removed when the server stops. The only thing written into your repo is the fetched PR under `refs/pr-xray/`.

## Supported agents

The skill uses the open [Agent Skills](https://agentskills.io) format, so `npx skills add` installs it for the agents it finds on your machine: Claude Code, Codex, Cursor, Gemini CLI, GitHub Copilot, and others the `skills` CLI supports.

In Claude Code you can also install it as a plugin:

```
/plugin marketplace add OWNER/pr-xray
/plugin install pr-xray@pr-xray
```

## FAQ

**Does it cost anything?** pr-xray is free and open source. AI features use your existing Claude or ChatGPT plan through their CLIs, so they count toward that plan's usage.

**Which languages get labels and flow checks?** TypeScript/JavaScript, Python and Rust have symbol detection. Other files still show in the diff and get summaries.

**Can I change what counts as important?** Add a `factory.yaml` to the repo:

```yaml
importance:            # first matching rule wins
  - path: "src/auth/**"
    class: important
  - path: "**/*.test.*"
    class: boring
  - default: boring
  - ai_flags: true     # let AI raise a boring file to important
```

You can also flip a file's class in the page.

**Codex says the model isn't supported.** Set `PR_XRAY_CODEX_MODEL` to a model your plan offers, e.g. `PR_XRAY_CODEX_MODEL=gpt-5.6-terra`.

**How do I force one AI backend?** `PR_XRAY_AI=claude`, `codex` or `none`.

**Where's my data?** `~/.cache/pr-xray` (or `$XDG_CACHE_HOME/pr-xray`). Delete the folder to reset.

## Develop

```sh
npm install
npm run demo        # creates .demo/shop with a branch to review
npm run build       # dist/cli.js + dist/web (UI rules: FRONTEND.md)
node dist/cli.js --repo .demo/shop factory/retry-charges
```

## License

MIT
