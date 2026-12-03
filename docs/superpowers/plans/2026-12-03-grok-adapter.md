# Grok CLI Adapter Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `npm run setup -- <project> --agent grok` connects the Grok CLI, and its prompts, tool calls, file diffs and stops show in Stepwise.

**Architecture:** Grok posts Claude-format events over HTTP hooks (from `.grok/hooks/stepwise.json`) to `/hooks?agent=grok`; `server/agents/grok.js` renames Grok's tools to Stepwise's canonical names and passes the rest through to the existing `handleHook`, which snapshots "before" content itself on `PreToolUse`.

**Tech Stack:** Node (ESM), `node --test`, no new dependencies.

**Spec:** `docs/superpowers/specs/2026-12-03-grok-adapter-design.md`

## Global Constraints

- No git commits or pushes (user rule): every "commit" step is replaced by "leave changes uncommitted".
- No new dependencies.
- Stepwise never blocks Grok: the server keeps answering `/hooks` with an empty 200.
- Hook URL: `http://127.0.0.1:<port>/hooks?agent=grok` (Grok accepts plain http only to loopback).
- Agent id `grok`, display name `Grok CLI`.

## Review Focus

1. A Grok edit whose input names the file as `path` or `target_file` instead of `file_path` → still recorded as an edit with a diff (Task 1 test).
2. A project set up for both Claude Code and Grok → each Grok event counted once, not twice (Task 1 test on the Claude adapter).
3. Grok's extra session-end `Stop` (reason not `end_turn`) → must not close/overwrite the last request's reply (Task 1 test).
4. Re-running setup, and `--uninstall` when the user added their own file to `.grok/hooks/` → only `stepwise.json` and our commands go; the user's files stay (Task 2 test).
5. A relative file path in a Grok tool input → resolved against the event's `cwd` (Task 1 test).

---

### Task 1: Grok normalizer, registry, Claude de-duplication

**Files:**
- Create: `server/agents/grok.js`
- Modify: `server/agents/index.js` (import + add `grok` to `ADAPTERS`)
- Modify: `server/agents/claude.js` (drop Grok payloads)
- Test: `test/agents.grok.test.js`, `test/hooks.claude.test.js` (one added test)

**Interfaces:**
- Produces: `export function normalize(raw: object): object[]` in `server/agents/grok.js`; agent id `'grok'` in `AGENT_IDS`.

- [ ] **Step 1: Write the failing tests** in `test/agents.grok.test.js`, using `loadServer`, `tempProject`, `lastRequest` from `./helpers.js` like `test/agents.gemini.test.js`; `send = (raw) => normalizeEvent('grok', raw).forEach((e) => handleHook(e, 'grok'))`. Base payload: `{ hookEventName: '<snake>', hook_event_name: '<Pascal>', session_id, sessionId, cwd }`.
  - `grok is registered`: `AGENT_IDS.includes('grok')`.
  - `maps tool names`: `normalize({hook_event_name:'PostToolUse', tool_name: X, tool_input:{}})[0].tool_name` equals `search_replace→Edit`, `hashline_edit→Edit`, `write→Write`, `read_file→Read`, `run_terminal_command→Bash`, `grep→Grep`, `list_dir→Glob`, `web_search→WebSearch`, `web_fetch→WebFetch`, `spawn_subagent→Task`; `Edit→Edit`; unknown `foo→foo`.
  - `edit with path field shows a diff`: in a temp project with `src/a.js = 'a\n'`: `UserPromptSubmit` (prompt `'change a'`), `PreToolUse` `search_replace` with `tool_input: { path: 'src/a.js', old_string: 'a', new_string: 'b' }`, write `'b\n'` to disk, `PostToolUse` same input with `tool_use_id` matching the pre, `Stop` with `last_assistant_message: 'done'`, `reason: 'end_turn'`. Assert `lastRequest` has `files[abs].change === 'Modified'`, `before === 'a\n'`, status not `running`, and its final message `'done'`.
  - `target_file and file_path also work`: same flow with `target_file`, and with `file_path` (absolute) → file recorded.
  - `write creates a file`: `write` with `{ file_path: 'src/new.js', content: 'x' }` where file absent at Pre → change `'Added'`.
  - `tool_response falls back to toolResult`: `PostToolUse` `run_terminal_command` with only `toolResult: 'out'` → normalized `tool_response` deep-equals `{ stdout: 'out' }`; a string `tool_response` becomes `{ stdout }` too.
  - `session-end Stop is dropped`: `normalize({hook_event_name:'Stop', reason:'session_end'})` → `[]`; with `reason:'end_turn'` or no `reason` → one `Stop`.
  - `StopCancelled becomes an interrupted Stop`: → `[{ hook_event_name:'Stop', stepwise_interrupted:true, ... }]`.
  - `unknown events are dropped`: `PreCompact`, `SubagentStart` → `[]`.
  - In `test/hooks.claude.test.js`: `claude adapter ignores Grok payloads` → `normalizeEvent('claude', { hook_event_name:'Stop', hookEventName:'stop' })` is `[]`, and a payload without `hookEventName` still passes through unchanged.

- [ ] **Step 2: Run** `node --test test/agents.grok.test.js test/hooks.claude.test.js` — expected: FAIL (module/registration missing).

- [ ] **Step 3: Implement `normalize(raw)` in `server/agents/grok.js`**
  - Header comment: docs path `~/.grok/docs/user-guide/10-hooks.md`, events registered, why no forwarder.
  - Pass `SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `PostToolUseFailure`, `Notification`, `Stop`, `StopCancelled`; anything else → `[]`.
  - Output `{ ...raw, session_id: str(raw.session_id) || str(raw.sessionId) || 'grok', cwd: str(raw.cwd) || str(raw.workspaceRoot) || undefined }`, with `tool_name` mapped via a `TOOLS` table (spec list), and for tool events `tool_input` = object copy with `file_path` set from `file_path | path | target_file` (resolved with `path.resolve(cwd, p)` when relative) when any is present.
  - `tool_response`: `raw.tool_response ?? raw.toolResult`; string → `{ stdout }`; `null`/missing → `null`.
  - `Stop` with a non-empty `reason` other than `end_turn` → `[]`. `StopCancelled` → `Stop` with `stepwise_interrupted: true`.
- [ ] **Step 4:** add `grok` to `server/agents/index.js`; in `server/agents/claude.js` make `normalize = (raw) => (Object.hasOwn(raw, 'hookEventName') ? [] : [raw])` with a one-line comment (Grok also runs `.claude/settings*.json` hooks).
- [ ] **Step 5: Run** `node --test` — expected: all pass.
- [ ] **Step 6:** leave changes uncommitted.

### Task 2: Setup installer

**Files:**
- Create: `scripts/setup/agents/grok.js`
- Modify: `scripts/setup/common.js` (add `ensureGitignoreLine`)
- Test: `test/setup.grok.test.js`

**Interfaces:**
- Consumes: `copyCommands(ctx, dir, { argsToken, wrap })`, `mergeJsonHooks` not needed (whole file is ours).
- Produces: default export `{ id: 'grok', label: 'Grok CLI', needsForwarder: false, install(ctx), uninstall(ctx), nextSteps(ctx) }`; `export function ensureGitignoreLine(ctx, line: string): void` in common.js (no-op when `ctx.shared` or the line is already present; logs `Added <line> to .gitignore`).

- [ ] **Step 1: Write failing tests** in `test/setup.grok.test.js` (pattern of `test/setup.cursor.test.js`, `run = (project, opts) => runSetup({ project, agents: ['grok'], shared:false, port:4317, force:false, uninstall:false, root: ROOT, ...opts })`):
  - `install writes http hooks`: `.grok/hooks/stepwise.json` parses; `Object.keys(hooks).sort()` equals `['Notification','PostToolUse','PostToolUseFailure','PreToolUse','SessionStart','Stop','StopCancelled','UserPromptSubmit']`; every handler is `{ type:'http', url:'http://127.0.0.1:4317/hooks?agent=grok', timeout:5 }`; `PreToolUse[0].matcher === 'Edit|Write'`; no `.stepwise/hook.mjs` is required by this agent (`needsForwarder` false).
  - `--port is used`: port 5000 → url contains `:5000/`.
  - `install twice is idempotent`: file identical after second run.
  - `commands use $ARGUMENTS and a marker`: `.grok/commands/plan.md` exists, contains `<!-- stepwise:command -->`; `interview.md` contains `$ARGUMENTS`; an existing user `.grok/commands/plan.md` without marker is kept unless `force`.
  - `gitignore`: `.gitignore` gets `.grok/hooks/stepwise.json` once; with `shared:true` it does not.
  - `uninstall removes only ours`: user file `.grok/hooks/mine.json` and user command `.grok/commands/mine.md` survive; `stepwise.json` and marked commands gone; `.grok/` removed when it ends up empty.
  - `uninstall with no grok files touches nothing`.
- [ ] **Step 2: Run** `node --test test/setup.grok.test.js` — expected: FAIL.
- [ ] **Step 3: Implement** `scripts/setup/agents/grok.js`: install writes `JSON.stringify({ hooks }, null, 2)+'\n'` to `.grok/hooks/stepwise.json` (log `Added Stepwise hooks in .grok/hooks/stepwise.json`), calls `ensureGitignoreLine(ctx, '.grok/hooks/stepwise.json')`, then `copyCommands(ctx, '.grok/commands', { argsToken: '$ARGUMENTS', wrap })` with `wrap` appending `\n\n<!-- stepwise:command -->\n` (keep frontmatter). Uninstall: remove `stepwise.json` only if it contains `/hooks?agent=grok`; remove commands containing the marker (names from `templates/commands`); `rmdir` `hooks`, `commands`, `.grok` if empty; leave the gitignore line. `nextSteps`: `run \`grok\` in <project>, then \`/hooks-trust\` once (Grok skips project hooks until the folder is trusted); check \`/hooks\`.`
- [ ] **Step 4: Run** `node --test` — expected: all pass (incl. `all` expansion tests, which now include grok).
- [ ] **Step 5:** leave changes uncommitted.

### Task 3: UI name, commands, docs

**Files:**
- Modify: `web/src/agents.js` (`NAMES.grok = 'Grok CLI'`, add `'grok'` to `SLASH`)
- Modify: `test/agentCommands.test.js` (assert `commandFor('grok','step','1') === '/step 1'`, `agentName('grok') === 'Grok CLI'`)
- Modify: `README.md` (intro list, `--agent` list, per-agent setup note, support table row, details bullet), `docs/using-agents.md` (table header list + `### Grok CLI` note + troubleshooting trust), `CHANGELOG.md` (Unreleased bullet)

- [ ] **Step 1:** add the test asserts; run `node --test test/agentCommands.test.js` → FAIL.
- [ ] **Step 2:** update `web/src/agents.js`; run → PASS.
- [ ] **Step 3:** docs. Grok note content: start `grok` in the project; run `/hooks-trust` once; hooks in `.grok/hooks/stepwise.json` (HTTP, no `node` needed); commands in `.grok/commands/`; Grok also reads `.claude/` and `.cursor/` hooks and commands, and Stepwise ignores Grok's copies of Claude events; edit field names were unverified until Task 4. Support table row: prompts, reads, edits, shell, other tools via `PreToolUse`/`PostToolUse`; before = read on `PreToolUse` (exact); final message from `Stop`; alerts via `Notification`; commands yes; tokens no.
- [ ] **Step 4: Run** `node --test && npm run build` — expected: pass, build ok.
- [ ] **Step 5:** leave changes uncommitted.

### Task 4: Check against real Grok (with the user)

- [ ] **Step 1:** run `npm run setup -- /Users/ksumasalitina/Work/rental-map-redesign-ecc --agent grok`.
- [ ] **Step 2:** ask the user to restart the Stepwise server with `STEPWISE_DEBUG_HOOKS=1`, run `grok` in the project, `/hooks-trust`, and send one prompt that edits a file and runs a command.
- [ ] **Step 3:** read `data/hook-debug.jsonl`; confirm edit tool names and the file-path field; fix `TOOLS`/path keys and add the real payload as a fixture test if they differ.
- [ ] **Step 4:** confirm the project appears in Stepwise with the request, diff and reply.
