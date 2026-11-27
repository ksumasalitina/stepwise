# Stepwise — structured AI development for Claude Code

A local web app that sits next to Claude Code and shows you:

- **Interview**: the questions Claude asked before writing code. You answer them in the browser, and can edit or clear an answer later.
- **Plan**: the steps, which files each step may touch, and which test proves each acceptance criterion.
- **Activity**: every prompt you sent, with a timeline of what Claude read, searched, ran and edited. It also lists the files it changed (with diffs) and flags edits outside the plan.
- **Tests**: a test run after every request that changes code, failing tests, and plan coverage.
- **Docs**: specs, ADRs, progress and any other markdown in `docs/`.
- **Claude setup**: the skills, subagents, slash commands and hooks available to the project, and how often each one was used.

Each request in Activity also lists the skills, subagents, slash commands and hooks it used.

![Activity: each request with its timeline, changed files and diff](docs/screenshots/activity.png)

It also shows:

- **Tokens and cost** for each request, today, all time and per plan step. These are read from the session transcript and priced at Anthropic API list prices. On a Claude subscription, read them as "what this would cost on the API". Subagent tokens aren't counted. To override or add a model's price, put it in `.stepwise.json`: `"prices": { "claude-opus-5-5": { "input": 4, "output": 20, "cacheRead": 0.2 } }` (USD per 1M tokens).
- **"Claude is waiting" alerts.** When Claude needs permission or input, Stepwise shows a banner, marks the tab title, and sends a desktop notification if you click **Enable alerts**. This needs the `Notification` hook, so re-run `setup` on projects you connected before this feature.
- **Copy as PR description** for a request, or for all the requests on a plan step. The text has the summary, decisions, changed files (flagging any outside the plan), acceptance criteria and test results.

Claude Code sends events to Stepwise through [HTTP hooks](https://code.claude.com/docs/en/hooks). Your code and prompts stay on your machine, because the server only listens on `127.0.0.1`.

## Requirements

- Node.js 20+
- Claude Code, a recent version that supports `"type": "http"` hooks

## Quick start

```bash
git clone <repo-url> stepwise
cd stepwise
npm install
npm run dev            # server on :4317, UI on http://localhost:5173
```

Prefer a single process? `npm start` builds the UI and serves everything from http://localhost:4317.

To see it working with no setup, replay a sample session in a second terminal:

```bash
npm run demo
```

## Connect a project

```bash
npm run setup -- /path/to/your/project
cd /path/to/your/project
claude
```

`setup` does three things, and it is safe to re-run:

1. It adds Stepwise's hooks to `.claude/settings.local.json`, which is personal and not committed. Use `--shared` to write `.claude/settings.json` so your whole team gets them.
2. It copies the `/interview`, `/plan`, `/step`, `/spec`, `/adr` and `/progress` commands into `.claude/commands/`. Existing files are kept; use `--force` to replace them with newer versions.
3. It creates `.stepwise.json` with a guessed test command. Check it.

If Claude Code was already running in that project, restart it. If Stepwise isn't running, the hooks fail silently and Claude carries on as normal.

To remove the hooks: `npm run setup -- /path/to/project --uninstall`.

## Screenshots

| | |
|---|---|
| ![Interview](docs/screenshots/interview.png) **Interview**: answer Claude's questions before it writes code | ![Plan](docs/screenshots/plan.png) **Plan**: steps, allowed files and acceptance criteria |
| ![Tests](docs/screenshots/tests.png) **Tests**: a run after each request, and plan coverage | ![Docs](docs/screenshots/docs.png) **Docs**: specs with requirement status, ADRs and progress |

Dark mode follows your OS, or pick it in the Theme menu:

![Activity in dark mode](docs/screenshots/activity-dark.png)

## The workflow

| In Claude Code | What happens | Where you see it |
|---|---|---|
| `/interview add discount codes` | Claude reads the code and writes questions to `INTERVIEW.md`. It does not write code. | Interview: answer open questions there |
| `/interview` again (optional) | It reads your answers and updates "Understood" | Interview |
| `/plan` | Claude writes `PLAN.md`: steps, `Files:`, criteria linked to tests | Plan |
| `/step 1`, `/step 2`, … | Claude implements one step, sticks to its files, and ends with a Summary and Decisions section | Activity, then Tests |
| any other prompt | Still tracked. Mention "step N" to link it to a step | Activity |
| `/spec <feature>` | Writes `docs/specs/<feature>.md`: status, requirements checklist, data model | Docs → Specs |
| `/adr <decision>` | Writes the next numbered `docs/adr/NNNN-title.md` | Docs → ADRs |
| `/progress` | Updates `docs/PROGRESS.md`: Done, Next, Blocked, Open questions | Docs → Progress |

`PLAN.md` and `INTERVIEW.md` are ordinary files in your repo, so you can edit them by hand and commit them. Stepwise re-reads them every few seconds.

## Docs

Stepwise reads these files from the project and re-reads them every few seconds:

| File | Format Stepwise understands |
|---|---|
| `docs/SPEC.md`, `docs/specs/*.md` | `# Spec: Title`, a `Status:` line (`draft`, `approved`, `implemented`), and a `## Requirements` checklist: `- [ ] R1: text (test: test name)` |
| `docs/adr/*.md` | `# ADR-0001: Title`, `Status:` (`proposed`, `accepted`, `deprecated`, `rejected`, `superseded by ADR-0003`), `Date:`, then `## Context`, `## Decision`, `## Consequences`. A file named `*template*` is shown as the template. |
| `docs/PROGRESS.md` | `## Done`, `## Next`, `## Blocked`, `## Open questions` sections with bullet items, or dated `## YYYY-MM-DD` sections with `- Done: …` / `- Next: …` bullets |
| any other `docs/*.md` | Shown as markdown under Other |

Header fields can be written as `Status: x` or `- Status: x`. Other `## ` sections are shown as written, and `[[wikilinks]]` link between docs. A file that doesn't follow the format still shows as markdown.

## Claude setup and usage

The Claude setup page lists what's in the project's `.claude/` folder and in `~/.claude/`: skills (`skills/*/SKILL.md`), subagents (`agents/*.md`), slash commands (`commands/**/*.md`) and hooks (`settings.json`, `settings.local.json`). Plugins aren't listed.

Usage per request comes from the hooks Stepwise already receives:
- **Skills**: calls to the Skill tool.
- **Subagents**: calls to the Agent (Task) tool, with their type and description.
- **Slash commands**: prompts that start with `/name`.
- **Hooks**: read from the session transcript when a request finishes. Claude Code only records a hook there when it printed output or failed, so hooks that run silently (Stepwise's own included) don't appear.

## `.stepwise.json`

```json
{
  "testCommand": "npm test",
  "runTestsAfterEachRequest": true,
  "testTimeoutSeconds": 600
}
```

Stepwise reads pass and fail counts and failing test names from Vitest, Jest, pytest, Go, Mocha and `node --test` output. For any other runner it falls back to the exit code.

## Commands

| | |
|---|---|
| `npm run dev` | Server and UI with hot reload |
| `npm start` | Build the UI and serve everything from http://localhost:4317 |
| `npm run setup -- <dir>` | Connect a project (`--shared`, `--port N`, `--force`, `--uninstall`) |
| `npm run demo` | Replay a sample session into `/tmp/stepwise-demo-shop` |

Use a different port with `STEPWISE_PORT=4400 npm run dev` and `npm run setup -- <dir> --port 4400`. Data is stored in `stepwise/data/` as one JSON file per project; delete it to start fresh.

## How it works

```
Claude Code ──HTTP hooks──▶ server/ (Node, :4317) ──SSE──▶ web/ (React)
                              │
                              ├─ PreToolUse (Edit/Write): snapshot the file before it changes
                              ├─ PostToolUse: timeline entry and live diff
                              ├─ Stop: Summary and Decisions from Claude's last message, then run tests
                              └─ reads PLAN.md, INTERVIEW.md, .stepwise.json from the project
```

## Known limits

- Diffs cover files changed through Claude's Edit, Write, MultiEdit and NotebookEdit tools. Files changed by a shell command, such as a code generator or `sed`, appear only as a RUN step, not in "Files changed".
- Criterion status matches the test name in `PLAN.md` against failing test names. A linked test that didn't fail counts as passing, so use the exact names your runner prints.
- Subagent activity is shown as part of the parent request.
- Only hooks that printed output or failed show up as used (see above).
- It is single-user and local. For a shared team dashboard, the server would need auth and a central database.
