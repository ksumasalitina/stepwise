# Stepwise for Codex, Cursor, Copilot, Gemini, Windsurf, Cline, OpenCode and other agents: design

Date: 2026-12-02
Status: draft, awaiting approval

## Why

The author is almost the only person on their team who uses Claude Code. They want to share Stepwise with teammates, who use Codex, Cursor and possibly other agents (nobody knows the exact split). Today Stepwise only works with Claude Code, so it can't be shared.

Success means a teammate on Codex, Cursor, GitHub Copilot, Gemini CLI, Windsurf, Cline or OpenCode can run `setup`, keep using their usual agent, and get the interview → plan → step workflow plus Activity, diffs and tests in Stepwise. A teammate on any other agent still gets something useful.

## Goals

- **Full adapters for Codex, Cursor, GitHub Copilot (CLI and VS Code agent), Gemini CLI, Windsurf (Cascade), Cline and OpenCode.** Each one captures prompts, a tool timeline, changed files with diffs, a summary and decisions, and a test run after each request.
- **Any other agent gets a basic mode.** Stepwise watches files and git and groups changes into requests, with no agent hooks needed.
- **The workflow works with every agent.** `interview`, `plan`, `step`, `spec`, `adr` and `progress` are usable from any agent.
- **Claude Code keeps working exactly as it does now.** Existing connected projects and stored data still work without re-running setup.
- **Adding another full adapter later means one new file** in `server/agents/` plus one config writer in setup.

## Non-goals

- Token and cost tracking for agents other than Claude. Cost stays Claude-only, and the UI hides it when there's no data instead of showing zeros.
- A "setup" inventory page for Codex or Cursor config. The Claude setup page stays Claude-only.
- Cloud or remote agents, such as Cursor Cloud Agents or Codex cloud. Only local agents are in scope.
- Running Stepwise as a shared team server. Each person runs their own on 127.0.0.1, as today.

## Anti-goals

These would make it a failure even if it technically works:

- **Blocking or slowing a teammate's agent.** Stepwise being down, slow or broken must never stop or prompt the agent. The forwarder always exits 0 quickly and allows everything.
- **Showing wrong data as if it were right**, such as made-up "before" sides of diffs or $0 costs. If something isn't known, the UI says so.
- **Breaking existing Claude Code users or their saved data.**
- **New npm dependencies without the author's approval** (global rule).

## Constraints

- Node 20+, zero runtime dependencies beyond `diff`. Tests use the built-in `node --test`, so no new dev dependency is needed.
- The server only listens on 127.0.0.1.
- Codex and Cursor hooks run a **command** (JSON on stdin), not an HTTP call, so they need a forwarder script.
- Codex asks each user to review and trust new or changed hooks once (`/hooks` in the CLI). Setup must say so.
- **Hook mechanisms differ.** Codex, Cursor, Copilot, Gemini CLI, Windsurf and Cline run a command with JSON on stdin. OpenCode uses JS plugins instead (`tool.execute.before/after` and other events). Copilot's HTTP hooks require https for `preToolUse`, so Copilot also goes through the forwarder.
- **Cline hooks only run on macOS and Linux.**
- Cursor has no event before a file is edited. Cursor has reported bugs where `stop` and some other hooks don't fire in headless (`-p`) and Cloud Agent modes.
- Hook payloads differ by agent and change between versions. Field names in this doc that aren't Claude's must be checked against captured real payloads (see "Left to the builder").

## Approaches considered

| | Approach | Trade-off |
|---|---|---|
| A | One adapter per agent: a forwarder sends each agent's hook events to `/hooks`, and the server translates them into its existing model | Full detail (prompts, timeline, diffs). One adapter per agent to maintain |
| B | Agent-agnostic: watch files and git, group bursts of changes into requests | Works with anything and needs no hooks. No prompts, no timeline, no alerts |
| C | A for every agent that has hooks, plus B as a fallback for any other agent | Covers everyone. The most work, and the most adapters to maintain |

**Picked: C.** The author asked for A and "support for other agents as well", then chose to give a full adapter to every agent that has hooks today: Codex, Cursor, Copilot, Gemini CLI, Windsurf, Cline and OpenCode. B covers agents without hooks, such as Aider.

## Design

### 1. Forwarder (`templates/hook/stepwise-hook.mjs`)

- A single file with no dependencies. It reads stdin, POSTs it to `http://127.0.0.1:<port>/hooks?agent=<name>` with a ~2 s timeout, and always exits 0.
- It prints whatever "allow / continue" response the agent expects on stdout (for example Cursor's `before*` hooks), and prints nothing when nothing is required.
- Setup **copies** it into the project as `.stepwise/hook.mjs`, with the port baked in. Hook configs refer to it by a project-relative path, so committed configs work on every teammate's machine whatever folder Stepwise was cloned into.

### 2. Server: agent adapters (`server/agents/`)

- `POST /hooks?agent=claude|codex|cursor|copilot|gemini|windsurf|cline|opencode`. A missing `agent` means `claude`, so existing setups keep working.
- Each adapter exports `normalize(raw) → canonical events[]`. The canonical event is today's Claude-shaped event: `hook_event_name`, `session_id`, `cwd`, `prompt`, `tool_name`, `tool_input`, `tool_response`, `tool_use_id`, `transcript_path`, `last_assistant_message` and `message`. `handleHook` stays the one place that builds requests.
- Tool names are mapped onto the kinds `hooks.js` already understands. For example, a Codex shell call becomes `Bash`, and a Codex patch tool becomes an edit.
- `filePathOf` grows to return a **list** of paths, because one Codex patch can touch several files.
- **claude**: passes events through unchanged.
- **codex**: the events already match Claude's names (`SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `Stop`). `PermissionRequest` maps to `Notification`, which drives the "waiting" alert. The main work is mapping tool names and inputs.
- **cursor**:

  | Cursor event | Becomes |
  |---|---|
  | `beforeSubmitPrompt` | `UserPromptSubmit` |
  | `afterFileEdit` | `PostToolUse` (Edit) |
  | shell, MCP and file-read events | `PostToolUse` with the matching tool |
  | `afterAgentResponse` | stores the last message for the next `stop` |
  | `stop` | `Stop` |

  The conversation id becomes the session id, and the first workspace root becomes cwd.
  - **Before-content for Cursor diffs:** on the first edit of a file in a request, reverse the `edits` (old and new strings) in the payload against the file's current content. If that fails, use `git show HEAD:<path>`. If neither works, mark the diff "Before unknown" and don't guess.
  - **Lost `stop`:** a request still running when the next prompt arrives is already closed as "interrupted". Additionally, close a Cursor request after 10 minutes with no events.
- **copilot**: Copilot CLI accepts PascalCase event names (`PreToolUse`, …) that send snake_case fields matching the VS Code Copilot extension. So the adapter is close to the codex one: map tool names (bash, edit, …) and the prompt and stop events. Config goes in `.github/hooks/stepwise.json`, which applies to Copilot CLI and VS Code. The cloud agent is out of scope.
- **gemini**: `SessionStart`, `BeforeAgent` (prompt), `BeforeTool` / `AfterTool`, `AfterAgent` (stop) and `Notification` map onto the canonical events. Tool names such as `write_file`, `replace` and `run_shell_command` map onto edit and run kinds. `BeforeTool` on write tools snapshots files, like Claude's `PreToolUse`. The forwarder must print only JSON (or nothing) on stdout, because Gemini parses stdout.
- **windsurf**: Cascade's `pre_user_prompt`, `pre_read_code` / `post_read_code`, `pre_write_code` / `post_write_code`, `pre_run_command` / `post_run_command`, the MCP events and the response or stop event (whichever exists) map like Cursor's. If `pre_write_code` exists, it gives a proper "before" snapshot. Otherwise use Cursor's git fallback.
- **cline**: `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `TaskStart`, `TaskResume` and `TaskComplete` (as Stop) are close to Claude's events. Payload field names vary between versions, so the adapter reads both known shapes. Cline's tool names (`write_to_file`, `replace_in_file`, `execute_command`, …) map onto the existing kinds.
- **opencode**: Not a command hook. Setup writes `.opencode/plugin/stepwise.js`, a small plugin with no dependencies that listens for chat or prompt, `tool.execute.before`, `tool.execute.after` and session-idle events and POSTs them straight to `/hooks?agent=opencode`. It swallows every error. The server-side adapter maps them like the others.
- Every request stores `agent` (`claude` | `codex` | `cursor` | `copilot` | `gemini` | `windsurf` | `cline` | `opencode` | `watch`).
- **"Waiting" alerts** come from each agent's permission or notification event where one exists (Claude `Notification`, Codex `PermissionRequest`, Gemini `Notification`, Copilot and Cline equivalents if they're there). Agents without such an event get no alerts, and the README says so. Old requests without the field are treated as `claude`.

### 3. Basic mode for other agents (`server/watcher.js`)

- Turned on per project by `"watch": true` in `.stepwise.json`, which `setup --agent other` writes.
- Uses `fs.watch(cwd, { recursive: true })` (Node 20 supports this on macOS, Windows and Linux). It ignores `.git/`, `node_modules/`, `.stepwise/`, the data dir, and anything `git check-ignore` reports.
- **Requests:** the first change opens a "(watched changes)" request with `agent: "watch"`. Each change is a timeline entry. After 30 s with no changes (configurable as `watchIdleSeconds`), the request closes and tests run, as they do for hook-driven requests.
- **Diffs:** the before side comes from a snapshot taken on the file's first change in the request, and falls back to `git show HEAD:<path>`.
- **Step linking:** reads `PLAN.md` to see which step is `in-progress` and links the request to it. Otherwise the request has no step.
- **Deduplication:** if hook events for the project arrived in the last minute, the watcher does nothing. So someone who has both an adapter and `watch` on doesn't get every change twice.

### 4. Setup (`scripts/setup.js`)

- New flag `--agent claude|codex|cursor|copilot|gemini|windsurf|cline|opencode|other` (repeatable; the default is `claude`, as today). `--shared`, `--port`, `--force` and `--uninstall` keep their meaning for every agent.
- **claude:** unchanged.
- **codex:** writes the project-level Codex hook config, which calls `.stepwise/hook.mjs codex` for the events listed above. It then prints: "Open Codex and run /hooks to trust the Stepwise hooks".
- **cursor:** writes or merges `.cursor/hooks.json` (`version: 1`), which calls `.stepwise/hook.mjs cursor`. Merging works like the Claude settings merge: Stepwise's own entries are removed and re-added, and everything else is kept.
- **copilot:** writes `.github/hooks/stepwise.json`, which calls `.stepwise/hook.mjs copilot`.
- **gemini:** merges Stepwise's hook entries into `.gemini/settings.json`, keeping everything else.
- **windsurf:** writes or merges `.windsurf/hooks.json`.
- **cline:** installs the project-level hook scripts where Cline looks for them, each calling `.stepwise/hook.mjs cline`. The exact location and naming need checking. On Windows, setup warns that Cline hooks don't run there and suggests `--agent other`.
- **opencode:** writes `.opencode/plugin/stepwise.js` (port baked in). There's no forwarder for this one.
- **other:** sets `"watch": true` and writes no hook config.
- **`--agent all`:** sets up every agent at once. This is for a shared repo where teammates use different agents. Each agent's config only takes effect for people running that agent.
- **Every agent:** adds or refreshes a block in the project's `AGENTS.md` between `<!-- stepwise:start -->` and `<!-- stepwise:end -->`. It explains the workflow in words any agent follows ("when asked to *interview X* …", "end replies with Summary: and Decisions:"). Codex and Cursor both read `AGENTS.md`.
- **Native commands** where the agent supports project commands: `.claude/commands/` (as today), `.cursor/commands/`, `.gemini/commands/*.toml`, `.windsurf/workflows/`, `.clinerules/workflows/`, `.opencode/command/` and `.github/prompts/*.prompt.md` (Copilot in VS Code). The builder confirms each location against current docs and drops any that don't exist. The templates are reworded so they don't depend on Claude's `$ARGUMENTS`. The command's text is "the text after the command", and the Claude copies keep `$ARGUMENTS` through a small substitution at copy time.
- `.stepwise/` is added to the project's `.gitignore` **unless** `--shared` is used, in which case the hook script is meant to be committed.
- `--uninstall` removes Stepwise's entries from every agent's config, the `AGENTS.md` block and `.stepwise/`.

### 5. UI (`web/src/`)

- Wording: "Claude" becomes the agent's name where it's known (for example "Codex is waiting", "In Cursor, run /plan"), and "your agent" elsewhere.
- Each request in Activity shows a small agent chip.
- Token and cost panels and per-request token rows only appear when at least one request has token data.
- The "Claude setup" tab only appears when the project has a `.claude/` folder or any Claude requests.
- Basic-mode requests show "Watched changes — no prompt captured" instead of an empty prompt.
- The working copy has uncommitted UI changes (`web/src/App.jsx`, `styles.css`). The builder works on top of them and must not discard them.

### 6. Tests (new, `node --test`)

- Fixture files of real captured payloads per agent go in `test/fixtures/<agent>/*.json`. Each adapter test feeds a fixture sequence through `normalize` and `handleHook`, then checks the resulting request (prompt, timeline kinds, files with diffs, summary).
- Setup tests run against a temp directory: they check the merge keeps foreign hooks, that re-running is safe, that uninstall is clean, and that the `AGENTS.md` block is replaced rather than duplicated.
- Watcher tests check grouping into requests, the idle timeout, ignore rules and deduplication.
- Add `"test": "node --test"` to `package.json` scripts. This adds a script only, no dependency.

### 7. Docs

- README: retitle it for "Claude Code, Codex, Cursor, Copilot, Gemini CLI, Windsurf, Cline, OpenCode and others", add a section with setup per agent, and add a table of what each agent gets: timeline, diffs (and where the "before" side comes from), summary and decisions, waiting alerts, native commands, and cost (Claude only). Agents without hooks get basic mode.
- Add a CHANGELOG entry.

## Decided by the author

- Approach C: full adapters plus a basic mode for every other agent.
- Full adapters for all of these agents: Codex, Cursor, GitHub Copilot, Gemini CLI, Windsurf, Cline and OpenCode.

## Build order (builder's call)

Each phase ships on its own, and Claude Code keeps working after every phase:

1. **Foundation.** The adapter layer, canonical events, the `agent` field, the forwarder, the setup framework, the `AGENTS.md` block, UI wording and `node --test`.
2. **Codex and Cursor.** The agents the team is known to use.
3. **Basic mode** (watcher).
4. **Copilot and Gemini CLI.** Their hooks are closest to Claude's, so these are cheap.
5. **Windsurf and Cline.**
6. **OpenCode.** It's a plugin rather than a hook, so it comes last.

## Builder's calls (made in this doc, open to the author's correction)

- Canonical event = Claude's shape, so `hooks.js` changes as little as possible.
- The forwarder is copied into each project, not referenced from the Stepwise clone, so committed configs are portable.
- The `AGENTS.md` block is the cross-agent baseline for the workflow, with native commands on top where supported.
- The basic-mode idle window is 30 s, and a lost Cursor `stop` closes the request after 10 min.
- Cost stays Claude-only, and the setup page stays Claude-only.
- Tests use `node --test` with no new dependency.

## Left to the builder

- Capture real payloads from every agent (Codex, Cursor, Copilot CLI and VS Code, Gemini CLI, Windsurf, Cline, OpenCode) (a temporary forwarder that logs stdin to a file). Confirm the exact event, field and tool names, each agent's project-level config location and format (especially Codex, Cline and OpenCode), what Cursor's `before*` hooks need on stdout, and whether Codex `Stop` includes the last assistant message. Commit those payloads as fixtures. If a planned mapping turns out impossible, for example a field this design assumes is missing, note it in the README's per-agent table instead of faking it.
- If an agent can't be installed to capture payloads, build its adapter from the official docs, mark it "untested" in the README table, and keep its fixtures synthetic until someone with that agent sends a real capture.
- Check whether Codex supports project-level custom commands or skills. If it does, add native workflow commands for Codex as well. If not, `AGENTS.md` alone covers it.
- Update the demo script only if that's cheap. It isn't required.
