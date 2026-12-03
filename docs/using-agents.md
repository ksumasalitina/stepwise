# Using Stepwise with your coding agent

Stepwise works the same way whatever agent you use: you ask the agent for a workflow, the agent writes a file Stepwise reads (`INTERVIEW.md`, `PLAN.md`, `docs/…`), and Stepwise shows each prompt with its diffs, summary and test run. Only **how you ask** differs between agents.

## Before you start (all agents)

1. Set up the project once: `npm run setup -- /path/to/project --agent <agent>` (see the README for the agent ids).
2. Start Stepwise: `npm run dev` in the stepwise folder, and open http://127.0.0.1:4317.
3. Start the agent **from the project folder**, after setup. An agent that was already open won't see the new setup: quit it and start it again.
4. Send any prompt. It should appear on the Activity page within a second. If it doesn't, see [Troubleshooting](#troubleshooting).

## The workflow

| Step | What it does | You get |
|---|---|---|
| Interview | The agent reads the code and asks you 4–8 questions; it changes no code | `INTERVIEW.md`: answer it on the Interview page |
| Plan | The agent turns your answers into small steps, each with the files it may touch and the tests that prove it | `PLAN.md`: shown on the Plan page |
| Step N | The agent does one step, runs its tests and marks it done | Code changes, one request per step |
| Spec / ADR / Progress | Optional docs | `docs/specs/…`, `docs/adr/…`, `docs/PROGRESS.md`: shown on the Docs page |

Answering the interview doesn't start anything by itself: after you've answered, ask for the plan.

## How to ask, per agent

| Workflow | Claude Code, Cursor, Gemini CLI, Grok CLI, Windsurf, OpenCode, Copilot (VS Code Chat) | Cline | Codex, Copilot CLI, basic mode |
|---|---|---|---|
| Interview | `/interview <feature>` | `/interview.md <feature>` | `interview me about <feature>` |
| Plan | `/plan` | `/plan.md` | `plan it` |
| Step | `/step 1` | `/step.md 1` | `do step 1` |
| Spec | `/spec <feature>` | `/spec.md <feature>` | `write a spec for <feature>` |
| ADR | `/adr <decision>` | `/adr.md <decision>` | `record the decision <decision>` |
| Progress | `/progress` | `/progress.md` | `update progress` |

The plain-words requests work in every agent, because setup also writes a Stepwise section into `AGENTS.md` describing each workflow. The Stepwise UI shows the right form for the agent the project uses.

## Agent notes

### Claude Code
Run `claude` in the project. The commands are in `.claude/commands/`. Claude Code has the fullest support: prompts, every tool, diffs, summaries, waiting alerts and cost.

### Codex CLI
- Run `codex` in the project, then `/hooks`, and trust the Stepwise hooks (each event should show 1 installed). Hooks are read when Codex starts, so restart it after setup.
- Codex has no project slash commands: use the plain words above. Don't type `/interview`; Codex treats anything starting with `/` as its own command.
- **Use Codex's default mode, not its Plan mode, for `plan it`.** Plan mode only shows a plan in the chat, can't write `PLAN.md`, and starts coding as soon as you accept it ("Implement the plan."). Stepwise then has no plan to track.
- Starting Codex in a subfolder of the repository is fine.

### Cursor
Open the project folder itself as the workspace (not a parent folder), and use Agent chat. Check Settings → Hooks to see the Stepwise hooks. Commands are in `.cursor/commands/`.

### GitHub Copilot
In VS Code Chat (agent mode) the workflows are prompt files in `.github/prompts/`: type `/interview` and so on. In Copilot CLI, use the plain words.

### Gemini CLI
Start `gemini` from the project root. Check `/hooks` to see the Stepwise hooks; Gemini may ask you to trust the project's hooks first. If Gemini was already open, run `/commands reload`. Commands are in `.gemini/commands/`.

### Grok CLI
Run `grok` in the project, then `/hooks-trust` once: Grok skips the project's hooks until the folder is trusted (or start it with `grok --trust`). Check `/hooks` to see the Stepwise hooks; restart Grok if it was already running. Commands are in `.grok/commands/`. The hooks post straight to Stepwise, so `node` isn't needed.

### Windsurf
Open the project folder as the workspace (multi-root workspaces may attach requests to the wrong project). The workflows appear as `/interview`, `/plan`, … in Cascade. A cancelled turn shows as finished after 10 minutes.

### Cline
Workflows are called by file name: `/plan.md`, `/step.md 1`, … Hooks run on macOS and Linux only; on Windows use basic mode (`--agent other`).

### OpenCode
Run `opencode` in the project. Stepwise is a plugin in `.opencode/plugins/`, loaded at start, so restart OpenCode after setup. Commands are in `.opencode/commands/`.

### Any other agent (basic mode)
Set up with `--agent other`. Stepwise watches file changes instead of hooks: you see which files changed and their diffs, but not your prompts, summaries or tool calls. Ask for the workflows in plain words; that works if your agent reads `AGENTS.md`.

## Troubleshooting

- **Nothing appears in Stepwise.** Is Stepwise running? Was the agent started after setup, from the project folder? For Codex and Gemini, are the hooks trusted (`/hooks`)? For Grok, did you run `/hooks-trust` in the project?
- **The agent wrote code instead of a plan.** It wasn't asked with the Plan workflow (for Codex: its own Plan mode was on). Ask again with the form in the table above.
- **The plan or interview page is empty but the file exists.** The agent changed the format. Ask it to "follow the Stepwise format in AGENTS.md" and rewrite the file.
- **Requests land in the wrong project.** The agent was started from a parent folder or a multi-root workspace. Start it from the project folder.
