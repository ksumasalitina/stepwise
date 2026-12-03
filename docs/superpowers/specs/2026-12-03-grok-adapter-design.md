# Grok CLI adapter — design (short)

## Intent

The user works in the Grok CLI (`agent` / `grok`, installed under `~/.grok`), not Cursor. Stepwise
should show Grok sessions like Claude Code's: prompts, tool calls, file diffs, test runs, via
`npm run setup -- <project> --agent grok`.

## Goals / non-goals

- Goal: full hook-mode support for Grok (requests, edits with exact before/after, shell, reads, stop).
- Goal: slash commands (`/interview`, `/plan`, `/step`, ...) available in Grok.
- Non-goal: Grok's daemon/remote routes, subagent-specific views, permission decisions.
- Anti-goal: Stepwise must never block or alter a Grok tool call (always fail-open, empty reply).

## Constraints (from `~/.grok/docs/user-guide/10-hooks.md`)

- Hook files: `<project>/.grok/hooks/*.json`, Claude format (`{ hooks: { Event: [{ matcher?, hooks: [handler] }] } }`).
- `type: "http"` handlers allowed to loopback (`http://127.0.0.1:<port>`); empty 2xx reply = allow.
- Project hooks run only after folder trust (`/hooks-trust` or `--trust`).
- Payload: camelCase keys plus Claude snake_case aliases (`session_id`, `tool_name`, `tool_input`,
  `tool_response`, `tool_use_id`, `last_assistant_message`, ...); `hook_event_name` is Claude's
  PascalCase; `hookEventName` (camelCase key) is Grok-only.
- Tool names: `search_replace`/`hashline_edit` (edit), `write`, `read_file`, `run_terminal_command`,
  `grep`, `list_dir`, `web_search`, `web_fetch`, `spawn_subagent`. Edit input field names undocumented.
- Grok also runs hooks from `.claude/settings*.json` → a project set up for both would double-report.
- Grok reads `AGENTS.md` and `commands/*.md` with `$ARGUMENTS`.

## Approaches

1. **HTTP hooks in `.grok/hooks/stepwise.json` + a Grok normalizer (chosen).** No forwarder, no
   `node` on PATH, PreToolUse gives exact "before" snapshots.
2. Reuse the Claude setup (`.claude/settings.local.json`), which Grok reads. Rejected: Grok's tool
   names don't map, so edits/diffs are lost; and it couples Grok to Claude's config.
3. Command hooks through `.stepwise/hook.mjs`. Rejected: needs `node` and adds a process per event
   for no gain over HTTP.

## Design

- `server/agents/grok.js` — `normalize(raw)`: pass `SessionStart`, `UserPromptSubmit`,
  `PreToolUse`, `PostToolUse`, `PostToolUseFailure`, `Stop` (+ `StopCancelled` → `Stop` with
  `stepwise_interrupted`), `Notification`; drop the rest. Map tool names
  (`search_replace`/`hashline_edit`→`Edit`, `write`→`Write`, `read_file`→`Read`,
  `run_terminal_command`→`Bash`, `grep`→`Grep`, `list_dir`→`Glob`, `web_search`→`WebSearch`,
  `web_fetch`→`WebFetch`, `spawn_subagent`→`Task`); Claude names pass through. File path from
  `file_path` | `path` | `target_file`, absolutised against `cwd`; copied to `tool_input.file_path`.
  `tool_response` falls back to `toolResult`. Grok fires an extra observe-only `Stop` at session
  end; its docs say to filter on `reason == "end_turn"`, so a `Stop` whose `reason` is set and is
  not `end_turn` is dropped (a missing `reason` is kept).
- Registered in `server/agents/index.js`.
- `server/agents/claude.js` drops payloads carrying `hookEventName` (Grok reading Claude's file).
- `scripts/setup/agents/grok.js` — writes `.grok/hooks/stepwise.json` (whole file is ours) with
  HTTP hooks to `http://127.0.0.1:<port>/hooks?agent=grok`, PreToolUse matcher `Edit|Write`
  (Grok aliases these to its edit tools); commands to `.grok/commands/` (`$ARGUMENTS`, marker-tagged).
  Gitignores `.grok/hooks/stepwise.json` unless `--shared` *(builder's call)*. Uninstall deletes the
  file and our commands, then empty dirs. Next steps: run `grok` in the project, `/hooks-trust` once.
- UI: `web/src/agents.js` name "Grok CLI", slash commands.
- Docs: README agent list, `docs/using-agents.md` section, CHANGELOG.
- Tests: normalizer + setup, following the Gemini/Cursor tests.
- Verification: one real Grok prompt in the user's project with `STEPWISE_DEBUG_HOOKS=1`, fix field
  names if they differ.
