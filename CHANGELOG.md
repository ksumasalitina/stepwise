# Changelog

## Unreleased

### Multi-agent support
- Stepwise now works with Codex CLI, Cursor, GitHub Copilot (CLI and VS Code), Gemini CLI, Windsurf, Cline and OpenCode, as well as Claude Code. See the support table in the README.
- `npm run setup` takes `--agent <id>` (repeatable or comma-separated, plus `all` and `other`; `all` covers every hook agent and doesn't include basic mode). Uninstall removes Stepwise from every agent, never touches a config file without Stepwise entries, and keeps going (exit code 1) if one agent's file can't be cleaned.
- Hooks find the forwarder when the agent starts in a subfolder: Codex resolves it from the git root and Copilot sets the hook `cwd`. Cursor, Windsurf and Gemini assume they start at the project root.
- Agents other than Claude Code send hooks through a small forwarder (`.stepwise/hook.mjs`) that always exits 0 and prints nothing except where an agent requires a neutral reply. OpenCode uses a plugin. Stepwise never grants a permission.
- Grok CLI (`--agent grok`): HTTP hooks in `.grok/hooks/stepwise.json` and commands in `.grok/commands/`; needs `/hooks-trust` once in Grok. Stepwise ignores Grok's copies of Claude Code hooks, so a project set up for both isn't counted twice.
- Cursor hooks run the full path of the Node that ran setup (plain `node` with `--shared`), so they work when Cursor isn't started from a shell.
- Basic mode (`--agent other`): for agents with no hooks, Stepwise watches the project's files and shows the changed files with diffs.
- The UI names the connected agent in alerts and hints. Slash commands are installed in each agent's own command folder, and setup also adds a short Stepwise block to `AGENTS.md` (Codex relies on it).
- `STEPWISE_DEBUG_HOOKS=1` records raw hook bodies to `hook-debug.jsonl` for checking an adapter.
- Known limits: tokens and cost are Claude Code only, and the non-Claude adapters are tested with synthetic fixtures, not real captures.

## 1.0.0 — 2026-11-27

First release for the team.

### Workflow pages
- **Interview**: answer Claude's questions in the browser; edit or clear answers later.
- **Plan**: steps from `PLAN.md`, the files each step may touch, and acceptance criteria linked to tests.
- **Activity**: every prompt with a timeline of reads, searches, commands and edits, changed files with diffs, and a flag for edits outside the plan.
- **Tests**: a test run after each request that changes code, failing tests and plan coverage (Vitest, Jest, pytest, Go, Mocha, `node --test`).
- **Docs**: specs with requirement status, ADRs, progress and other markdown in `docs/`.
- **Claude setup**: skills, subagents, slash commands and hooks, with usage counts.

### Also included
- Tokens and estimated cost per request, per day, per plan step and all time.
- "Claude is waiting" banner, tab title and optional desktop notifications.
- Copy a request or a whole plan step as a PR description.
- `npm run setup` connects a project (`--shared`, `--port`, `--force`, `--uninstall`).
- `npm run demo` replays a sample session.
- Light and dark themes, and a layout that works on narrow screens.
