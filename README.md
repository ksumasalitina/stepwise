# Stepwise — structured AI development for Agents

A local web app that sits next to your coding agent and shows you what it did for each prompt. It works with Claude Code, Codex CLI, Cursor, GitHub Copilot (CLI and VS Code), Gemini CLI, Grok CLI, Windsurf, Cline and OpenCode through hooks (or a plugin for OpenCode). Any other agent gets a basic file-watching mode. Claude Code has the fullest support (see [Agent support](#agent-support)). The pages are:

- **Interview**: the questions Claude asked before writing code. You answer them in the browser, and can edit or clear an answer later.
- **Plan**: the steps, which files each step may touch, and which test proves each acceptance criterion.
- **Activity**: every prompt you sent, with a timeline of what the agent read, searched, ran and edited. It also lists the files it changed (with diffs) and flags edits outside the plan.
- **Tests**: a test run after every request that changes code, failing tests, and plan coverage.
- **Docs**: specs, ADRs, progress and any other markdown in `docs/`.
- **Claude setup**: the skills, subagents, slash commands and hooks available to the project, and how often each one was used.

Each request in Activity also lists the skills, subagents, slash commands and hooks it used.

![Activity: each request with its timeline, changed files and diff](docs/screenshots/activity.png)

It also shows:

- **Tokens and cost** (Claude Code only) for each request, today, all time and per plan step. These are read from the session transcript and priced at Anthropic API list prices. On a Claude subscription, read them as "what this would cost on the API". Subagent tokens aren't counted. To override or add a model's price, put it in `.stepwise.json`: `"prices": { "claude-opus-5-5": { "input": 4, "output": 20, "cacheRead": 0.2 } }` (USD per 1M tokens).
- **"Agent is waiting" alerts.** When the agent needs permission or input, Stepwise shows a banner, marks the tab title, and sends a desktop notification if you click **Enable alerts**. For Claude Code this needs the `Notification` hook, so re-run `setup` on projects you connected before this feature.
- **Copy as PR description** for a request, or for all the requests on a plan step. The text has the summary, decisions, changed files (flagging any outside the plan), acceptance criteria and test results.

Claude Code sends events to Stepwise through [HTTP hooks](https://code.claude.com/docs/en/hooks). The other agents run a small forwarder script from their own hooks (OpenCode uses a plugin). Your code and prompts stay on your machine, because the server only listens on `127.0.0.1`.

## Requirements

- Node.js 20+
- At least one supported agent. For Claude Code, a recent version that supports `"type": "http"` hooks. Every agent except Claude Code, Grok CLI, OpenCode and basic mode (`--agent other`) needs `node` on the PATH, because their hooks run `node .stepwise/hook.mjs`.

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
npm run setup -- /path/to/your/project                        # Claude Code (the default)
npm run setup -- /path/to/your/project --agent codex --agent cursor
```

`--agent <id>` can be repeated or comma-separated: `claude` (default), `codex`, `cursor`, `copilot`, `gemini`, `grok`, `windsurf`, `cline`, `opencode`, `other` (basic mode, no hooks), or `all` for every hook agent (`all` doesn't include basic mode; name `other` too if you want it, e.g. `--agent all,other`). `setup` is safe to re-run, and it prints what to do next for each agent. It does these things:

1. It writes each agent's hook config in the project (see the list below). For Claude Code that is `.claude/settings.local.json`, which is personal and not committed; use `--shared` to write `.claude/settings.json` so your whole team gets the hooks.
2. For agents that run a forwarder, it copies `.stepwise/hook.mjs` and adds `.stepwise/` to `.gitignore`.
3. It copies the `/interview`, `/plan`, `/step`, `/spec`, `/adr` and `/progress` commands into the agent's own command folder, where the agent has one. Existing files are kept; use `--force` to replace them with newer versions. Setup also adds a short Stepwise block to `AGENTS.md` (Codex relies on it, since it has no command folder), whichever agent you choose; uninstall removes it.
4. It creates `.stepwise.json` with a guessed test command. Check it.

If the agent was already running in that project, restart it. If Stepwise isn't running, the hooks fail silently and the agent carries on as normal.

What each agent needs:

- **Claude Code**: run `claude` in the project.
- **Codex CLI**: hooks go in `.codex/hooks.json`. Run `codex`, then run `/hooks` and trust the Stepwise hooks. Uses `AGENTS.md` instead of commands. Codex runs hooks in the folder it was started in, so the hook command finds the forwarder in that folder, else at the git root (`git rev-parse --show-toplevel`), as the Codex docs recommend: starting Codex in a subfolder of a project at the repository root works. A project that is itself a subfolder of a repository needs Codex started in the project folder.
- **Cursor**: open the project; hooks load from `.cursor/hooks.json` (check Settings, Hooks). The hook command is `<node> .stepwise/hook.mjs cursor`, where `<node>` is the full path of the Node that ran setup: Cursor started from the Dock doesn't get your shell's PATH, so a Node from nvm wouldn't be found. Re-run setup after switching Node versions. With `--shared` it writes plain `node`, so a committed file works for teammates. The path to `.stepwise/hook.mjs` is relative to the workspace root, so open the project folder itself as the workspace.
- **GitHub Copilot** (CLI and VS Code agent mode): hooks go in Stepwise's own `.github/hooks/stepwise.json`; commands are `.github/prompts/*.prompt.md` (VS Code). Each hook sets Copilot's `cwd` field to the project folder (relative to the repository root), so the forwarder is found wherever Copilot was started; in a folder that isn't a git repository no `cwd` is set and the command runs from where Copilot runs it.
- **Gemini CLI**: hooks are merged into `.gemini/settings.json`. Check the `/hooks` panel, and run `/commands reload` if Gemini was already open. Project hooks may need to be trusted or approved in Gemini before they run. If `settings.json` has comments (JSONC), setup can't merge it: it stops without touching the file, and you must remove the comments first. Setup rewrites that file with 2-space JSON formatting (content and key order are kept). Like Cursor and Windsurf, the hook command is `node .stepwise/hook.mjs gemini`, relative to the folder Gemini starts in, so start Gemini from the project root.
- **Grok CLI**: hooks go in Stepwise's own `.grok/hooks/stepwise.json` (gitignored unless `--shared`) and post straight to the server over HTTP, so no `node` is needed; commands are in `.grok/commands/`. Run `grok` in the project, then `/hooks-trust` once: Grok skips project hooks until the folder is trusted (or start it with `grok --trust`). Check `/hooks` to see them.
- **Windsurf**: hooks go in `.windsurf/hooks.json`; workflows (`/plan`, `/step`, ...) in `.windsurf/workflows/`. Workflows take no arguments, so type the text in the same message as the command. Like Cursor, the hook command is relative to the workspace root, so open the project folder itself as the workspace.
- **Cline**: hooks are executable scripts in `.clinerules/hooks/`; workflows in `.clinerules/workflows/`. Cline hooks run on macOS and Linux only. On Windows setup writes no hooks (the workflows are still added); use `--agent other` there.
- **OpenCode**: setup copies a plugin to `.opencode/plugins/stepwise.js`. Restart OpenCode after setup.
- **Other agents (`--agent other`)**: sets `"watch": true` in `.stepwise.json` and registers the project so the server watches its files. See "Basic mode" below.

To remove Stepwise: `npm run setup -- /path/to/project --uninstall`. It removes only Stepwise's own entries and files, for every agent, whatever `--agent` says. A config file that holds no Stepwise entry is never parsed or rewritten, even if it isn't valid JSON (a JSONC `settings.json`, say). If one agent's file can't be cleaned (for example it holds Stepwise hooks but no longer parses), uninstall says which one, still cleans the other agents, the `AGENTS.md` block and `.stepwise/`, and exits with code 1; fix the file and re-run.

### Basic mode (`--agent other`)

For an agent with no hooks, Stepwise watches the project's files. It groups a burst of changes into one request, which closes after `watchIdleSeconds` of quiet (default 30; set it in `.stepwise.json`). It stays quiet while a hook agent is working in the same project, including one started in a subfolder, in a parent folder, or through a symlinked path. There are no prompts, no timeline of reads or commands, no summary and no alerts: you get the files that changed, with diffs. The "before" side of a diff comes from what Stepwise saw earlier, or the file being new, or git `HEAD`, or else "Before unknown" (never a guess).

## Screenshots

| | |
|---|---|
| ![Interview](docs/screenshots/interview.png) **Interview**: answer Claude's questions before it writes code | ![Plan](docs/screenshots/plan.png) **Plan**: steps, allowed files and acceptance criteria |
| ![Tests](docs/screenshots/tests.png) **Tests**: a run after each request, and plan coverage | ![Docs](docs/screenshots/docs.png) **Docs**: specs with requirement status, ADRs and progress |

Dark mode follows your OS, or pick it in the Theme menu:

![Activity in dark mode](docs/screenshots/activity-dark.png)

## Agent support

| Agent | Timeline | Diffs ("before" from) | Summary / Decisions | Waiting alerts | Native commands | Cost | Tested with a real capture |
|---|---|---|---|---|---|---|---|
| Claude Code | Everything: prompts, reads, searches, shell, edits, MCP | `PreToolUse` snapshot | Yes, from the `Stop` message | Yes (`Notification`) | Yes (`.claude/commands/`) | Yes | Original integration; fixture is synthetic |
| Codex CLI | Shell, patches, MCP; reads shown only for plain `cat`/`head`/`sed -n` | `PreToolUse` snapshot of the files named in the patch | Yes, from the Stop message | Yes (`PermissionRequest`) | No (uses `AGENTS.md`) | No | No (synthetic fixtures) |
| Cursor | Prompts, edits, shell (`afterShellExecution`), MCP (`afterMCPExecution`); reads are not shown; requests close after 10 min idle if `stop` never arrives | Undo the reported edits on the current file, else git `HEAD`, else "Before unknown" | Yes, from the `afterAgentResponse` text at `stop` | No | Yes (`.cursor/commands/`) | No | No (synthetic fixtures) |
| GitHub Copilot (CLI and VS Code) | Prompts, reads (`view`), edits/creates, shell, other tools, via `PostToolUse` only | Undo the reported edit on the current file, else git `HEAD`, else "Before unknown" | Only if Copilot sends a final message on `Stop` (the docs list none) | Yes, via the `notification` hook (not run against a real Copilot) | Yes (`.github/prompts/*.prompt.md`, VS Code) | No | No (synthetic fixtures) |
| Gemini CLI | Prompts, reads, edits/writes, shell, other tools, via `AfterTool` only | Undo the reported edit on the current file, else git `HEAD`, else "Before unknown" | Yes, from `AfterAgent`'s `prompt_response` | Yes (`Notification`, type `ToolPermission`; not run against a real Gemini CLI) | Yes (`.gemini/commands/*.toml`) | No | No (synthetic fixtures) |
| Grok CLI | Prompts, reads, searches, edits/writes, shell, other tools; a cancelled turn (`StopCancelled`) ends the request as interrupted | `PreToolUse` snapshot (HTTP hook, as Claude Code) | Yes, from the `Stop` message | Yes (`Notification`) | Yes (`.grok/commands/*.md`) | No | No (synthetic fixtures; Grok's edit tool input fields aren't in its docs) |
| Windsurf (Cascade) | Prompts, reads, edits/creates, shell (no output, so no test summary on the row), MCP; a cancelled turn closes after 10 min idle | Disk snapshot from `pre_write_code`; if none arrives, undo the reported edits, else git `HEAD`, else "Before unknown" | Yes, from the `post_cascade_response` text | No | Yes (`.windsurf/workflows/*.md`) | No | No (synthetic fixtures) |
| Cline | Prompts, reads, edits/creates, shell, MCP, via `PostToolUse` only; `TaskCancel` ends the request as interrupted | Undo the reported edit on the current file, else git `HEAD`, else "Before unknown" | Yes, if `TaskComplete` carries a result (the docs list no field for it) | No | Yes (`.clinerules/workflows/*.md`) | No | No (synthetic fixtures) |
| OpenCode | Prompts, reads, edits/writes, shell, other tools, via a plugin that posts straight to the server (no forwarder) | The plugin reads the file just before an edit/write; without that (no Bun), undo the reported edit, else git `HEAD`, else "Before unknown" | Only if OpenCode sends text with the event (`session.idle` carries none, so usually no) | Yes (`permission.updated` / `permission.asked`, if your OpenCode emits them) | Yes (`.opencode/commands/*.md`) | No | No (synthetic fixtures) |
| Other (basic mode) | Changed files only; no prompts, reads or commands | Earlier snapshot, new file, git `HEAD`, else "Before unknown" | No | No | No | No | Not applicable (no hooks) |

Every non-Claude adapter was built from the agents' public docs and tested with synthetic fixtures. None has been run against a real capture yet, so field names the docs don't list are guesses (the adapters accept several spellings). If something looks off, set `STEPWISE_DEBUG_HOOKS=1` when starting the server: every raw `/hooks` body is appended to `<data dir>/hook-debug.jsonl` (stops at about 5 MB).

Per-agent caveats:

- **Cursor**: no pre-edit hook, so when the reported edits can't be undone exactly (for example the new text occurs more than once), "before" falls back to git `HEAD` and the diff may include changes made before the prompt. A whole-file rewrite of a file git doesn't track shows as Added. Stepwise never answers Cursor's permission hooks; its only reply is `{"continue":true}` to `beforeSubmitPrompt`.
- **GitHub Copilot**: hooks live in `.github/hooks/stepwise.json` (deleted on uninstall if only our entries remain). The `tool_input` field names for `edit`/`create`/`view` aren't in the docs, so the adapter accepts several spellings. `apply_patch` edits show no diff (no file path in their args). A `create` over an existing untracked file is labelled Added. An aborted session is detected from `SessionEnd`. `preToolUse` is not registered, because it carries permission decisions.
- **Gemini CLI**: hooks are merged under `hooks` only, and uninstall removes only our entries. `BeforeTool` is not registered (its stdout can carry a decision); `AfterTool` uses matcher `"*"` (match-all per Gemini docs). The docs name no flag that enables hooks, so setup writes none; if hooks don't fire, check `/hooks`. Project hooks are fingerprinted, and Gemini warns about them as untrusted until you approve them. Setup stops on a `settings.json` with comments (JSONC) and rewrites the file with 2-space formatting. `tool_input` field names for `write_file`/`replace`/`read_file` aren't in the docs. `AfterAgent` has no documented abort signal, so an interrupted turn is only detected if the payload carries `error` or `interrupted`.
- **Grok CLI**: Grok also runs the hooks in `.claude/settings*.json` and reads `.cursor/` hooks and commands. Stepwise ignores Grok's copies of Claude Code events (they carry Grok's own `hookEventName` key), so a project set up for both isn't counted twice; of `.cursor/hooks.json` Grok runs only `preToolUse`, which Stepwise doesn't register, so the Cursor setup does nothing under Grok. Tool names are mapped (`search_replace` → Edit, `write` → Write, `run_terminal_command` → Bash, …); the file is taken from `file_path`, `path` or `target_file`. Grok's extra `Stop` at session end only closes a request that is still open (as interrupted); a late `StopCancelled` for an earlier turn (matched by `promptId`) and a subagent's own prompt, stop and alerts are ignored. Re-running setup overwrites `.grok/hooks/stepwise.json`, so keep your own Grok hooks in another file there.
- **Windsurf**: hooks are merged into `.windsurf/hooks.json`; nothing from Stepwise appears in the Cascade UI. Only `pre_user_prompt` and `pre_write_code` are registered as pre hooks (they block on exit 2; Stepwise always exits 0). Payloads carry no workspace path, so the forwarder adds its working directory and assumes Windsurf runs hooks from the workspace root (a multi-root workspace may attach to the wrong project). `post_cascade_response` is the only end-of-turn signal and has no abort field; that it fires once per turn is unconfirmed, and its text includes Cascade's markdown step log, not just the final message. A cancelled turn closes after 10 min idle.
- **Cline**: one `# stepwise:hook` script per event; a hook file you already have with the same name is skipped, and uninstall deletes only files with our marker. If node or the forwarder is missing the script prints nothing and exits 0. Stepwise never prints a response (never `cancel`). Tool parameter names and the `TaskComplete` result field aren't in the docs. The `TaskComplete` event name comes from third-party sources, not Cline's own docs; if it never fires, requests close after 10 min idle. Cline may match `replace_in_file` blocks fuzzily, so a recovered "before" can differ in whitespace (rare). A `write_to_file` over an existing untracked file is labelled Added.
- **OpenCode**: the plugin targets the documented plugin forms (the V2 `setup` form and the V1 object `server` form, supported from OpenCode 1.18.29) and is unverified against a real OpenCode. Releases older than 1.18.29 that only load V1 function exports will not load it, and the docs don't confirm V2 accepts a plain object when `Plugin.define` can't be imported. The plugin has no static imports, swallows every error, posts fire-and-forget with a 2 s timeout, and waits at most 300 ms to read a file before an edit. A stepwise.js you wrote is never overwritten; uninstall deletes only a file with the `// stepwise:plugin` marker. Unverified: hook event field names beyond `tool`, `input`, `status`, `result`/`error.message`; `Plugin.define` behaviour; event payload fields (`session.idle`, `session.error`, `permission.*`); tool and argument names. Parallel same-tool calls without call ids are sent unpaired and fall back to recovery from the file. `multiedit` and `patch` tools show in the timeline with no diff. `session.error` always ends the request as interrupted.

## The workflow

Commands are shown as in Claude Code. Cursor, Gemini CLI, Grok CLI, Windsurf, OpenCode and Copilot (VS Code Chat) use the same `/interview`, `/plan`, … names; Cline calls them by file name (`/plan.md`); in Codex, Copilot CLI and basic mode you ask in plain words (`interview me about <feature>`, `plan it`, `do step 1`). In Codex, use its default mode rather than its Plan mode, which can't write `PLAN.md`. **See [Using Stepwise with your coding agent](docs/using-agents.md) for each agent's instructions**; it's the page to share with your team.

| In your agent | What happens | Where you see it |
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
| `npm run setup -- <dir>` | Connect a project (`--agent <id>` (repeatable; `all` = every hook agent, `other` = basic mode), `--shared`, `--port N`, `--force`, `--uninstall`) |
| `npm run demo` | Replay a sample session into `/tmp/stepwise-demo-shop` |

Use a different port with `STEPWISE_PORT=4400 npm run dev` and `npm run setup -- <dir> --port 4400`. Data is stored in `stepwise/data/` as one JSON file per project; delete it to start fresh.

## How it works

```
Claude Code, Grok CLI ──HTTP hooks────────────┐
Codex, Cursor, Copilot, Gemini, Windsurf,     │
Cline ──hooks──▶ .stepwise/hook.mjs <agent> ──┤
OpenCode ──plugin (posts directly)────────────┤
other agents ──file changes (watcher)─────────┤
                                              ▼
              server/ (Node, :4317): adapter → canonical events ──SSE──▶ web/ (React)
                              │
                              ├─ before an edit: snapshot the file (where the agent has a pre-edit hook)
                              ├─ after a tool: timeline entry and live diff
                              ├─ end of turn: Summary and Decisions from the agent's last message, then run tests
                              └─ reads PLAN.md, INTERVIEW.md, .stepwise.json from the project
```

- **Forwarder.** Agents other than Claude Code run `node .stepwise/hook.mjs <agent>` from their hooks. It reads the hook JSON from stdin and posts it to `http://127.0.0.1:<port>/hooks?agent=<agent>`. It always exits 0, gives up after 2 seconds, and prints nothing, except where an agent requires a neutral reply (Cursor's `beforeSubmitPrompt` gets `{"continue":true}`).
- **Adapters.** The server has one adapter per agent in `server/agents/`. Each turns that agent's payload into Claude Code's hook shape (prompt, tool before/after, notification, end of turn), so one pipeline builds the timeline, diffs, summary and tests for every agent.
- **Observe only.** Stepwise never grants or denies a permission. Hooks are observe-only: where an agent's pre hook can carry an allow, deny or cancel decision (Copilot `preToolUse`, Gemini `BeforeTool`, Cline `PreToolUse`, Cursor's permission hooks), Stepwise doesn't register it, or never answers it.
- **Diffs.** Where the agent has a pre-edit hook, Stepwise snapshots the file first. Otherwise it undoes the reported edit on the current file, then falls back to git `HEAD`, then says "Before unknown".
- **Basic mode.** With `"watch": true` in `.stepwise.json`, the server watches the project's files and replays each burst of changes as one request (see "Basic mode" above).

## Known limits

- Basic mode (`--agent other`) has no prompts, timeline of reads or commands, summary or alerts: only changed files with diffs. Where the diff's "before" can't be known it says so.
- Tokens and cost are Claude Code only. Other agents show no cost.
- Timeline, summary and alert coverage differs per agent (see the support table). No non-Claude agent has been tested against a real capture yet, and a few payload field names are unconfirmed (see the per-agent caveats).
- Diffs for Cursor, Copilot, Gemini, Cline and OpenCode (when it can't read the file first) are reconstructed by undoing the reported edit, so they can be wrong when that isn't possible, in which case the "before" is git `HEAD` or unknown.
- Diffs cover files changed through the agent's edit and write tools (for Claude Code: Edit, Write, MultiEdit and NotebookEdit). Files changed by a shell command, such as a code generator or `sed`, appear only as a RUN step, not in "Files changed".
- Criterion status matches the test name in `PLAN.md` against failing test names. A linked test that didn't fail counts as passing, so use the exact names your runner prints.
- Subagent activity is shown as part of the parent request.
- Only hooks that printed output or failed show up as used (see above).
- It is single-user and local. For a shared team dashboard, the server would need auth and a central database.
