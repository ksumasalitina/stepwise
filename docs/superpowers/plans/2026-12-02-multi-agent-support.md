# Multi-agent support Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Stepwise records the requests, timelines, diffs, summaries and test runs of Codex, Cursor, GitHub Copilot, Gemini CLI, Windsurf, Cline and OpenCode as it does for Claude Code. Any other agent gets a basic mode that watches files and git.

**Architecture:** Each agent's hook events reach `POST /hooks?agent=<name>`, through a forwarder script copied into the project (or, for OpenCode, through a plugin file). A per-agent adapter in `server/agents/` turns them into today's Claude-shaped events, and the existing `handleHook` builds requests from them unchanged. Basic mode replays file changes through the same `handleHook` path. Setup becomes one module per agent behind `--agent`.

**Tech Stack:** Node 20+ ESM, `diff` (the only runtime dependency), React and Vite UI, and `node --test` for tests (no new dependencies).

**Spec:** `docs/superpowers/specs/2026-12-02-multi-agent-support-design.md`

## Global Constraints

- **Dependencies:** none added, either runtime or dev. Tests use `node:test` and `node:assert/strict`.
- **Git:** never commit or push (the developer's global rule). Each task ends with a **Checkpoint** step that lists the changed files for the developer to commit.
- **Never touch:** `.env*` files.
- **Uncommitted UI work:** `web/src/App.jsx` and `web/src/styles.css` have uncommitted changes. Edit on top of them and never revert or overwrite them wholesale.
- **Network:** the server listens on `127.0.0.1` only. The forwarder and the OpenCode plugin post to `http://127.0.0.1:<port>/hooks?agent=<name>`.
- **Agents must never be blocked or slowed:**
  - The forwarder always exits 0, gives up on the POST after 2000 ms, and only prints the "allow/continue" response the agent requires.
  - The OpenCode plugin swallows every error.
- **Backwards compatibility:**
  - `POST /hooks` without `?agent` means `claude`.
  - A stored request without an `agent` field is treated as `claude`.
  - Existing Claude setups keep working without re-running setup.
- **Supported agents:**
  - Agent ids: `claude`, `codex`, `cursor`, `copilot`, `gemini`, `windsurf`, `cline`, `opencode`, plus `watch` for basic mode.
  - Setup `--agent` accepts those ids, plus `other` (which sets up basic mode) and `all`.
- **Token cost and the setup page stay Claude-only.** Token and cost UI only renders when there's data, never as $0. The "Claude setup" tab only renders when the project has `.claude/` or any Claude requests.
- **When something isn't known, say so.** An unknown "before" side of a diff gets the note `Before unknown` with no diff lines, never a guessed diff.
- **Default timings:**
  - basic-mode idle window: 30 s (`watchIdleSeconds`)
  - deduplication window: 60 s
  - closing a request that never got its stop event (agents with `idleCloseMinutes`): 10 min
- **Markers:** the `AGENTS.md` block sits between `<!-- stepwise:start -->` and `<!-- stepwise:end -->`.

## Review Focus

These five cases aren't covered by any feature test and are the most likely to bite a real user. Each one has a pinned test in the task named at its end.

1. **Stepwise not running while an agent is used.** The hook must return immediately with exit 0, and Gemini's stdout must stay valid (empty) → Task 3, `forwarder exits 0 fast when server is down`.
2. **Re-running setup, or uninstalling, on a project that already has the user's own hooks or `AGENTS.md` text.** Their content must survive byte-for-byte → Task 4, `install twice keeps foreign hooks and one AGENTS block` and `uninstall leaves user AGENTS.md text`.
3. **A file edited, then deleted or renamed in the same request, or a binary or huge file edited.** No crash, and a sensible change label → Task 1, `edit then delete in one request reports Deleted`, and Task 7, `binary file edit shows note`.
4. **Two agents, or adapter plus basic mode, on one project at the same time.** Requests stay separate by session, and the watcher doesn't duplicate them → Task 8, `watcher stays quiet while hooks are active`.
5. **Malformed or unexpected payloads from a newer agent version** (a missing field, an unknown event or tool). Ignore or degrade gracefully, never throw out of `/hooks` → Task 2, `unknown agent and garbage payload are ignored`, plus one `unknown event is dropped` test in each adapter task.

---

## File map

| File | Responsibility |
|---|---|
| `server/agents/index.js` | Registry: `normalizeEvent(agent, raw)`, `AGENT_IDS`, `idleCloseMinutes(agent)` |
| `server/agents/claude.js`, `codex.js`, `cursor.js`, `copilot.js`, `gemini.js`, `windsurf.js`, `cline.js`, `opencode.js` | One adapter each: `normalize(raw) → CanonicalEvent[]` |
| `server/agents/before.js` | Recovering file content from before an edit: `reverseEdits`, `gitHeadContent`, `beforeContent` |
| `server/hooks.js` (modify) | `handleHook(ev, agent)`, a list of file paths per edit, `stepwise_before`, the `agent` field, `closeIdleRequests` |
| `server/watcher.js` | Basic mode: watches files and replays changes as canonical events |
| `server/index.js` (modify) | `?agent=` routing, starting the watcher, the idle sweep, new fields in `view()` |
| `server/projectFiles.js` (modify) | `readConfig` gains `watch` and `watchIdleSeconds` |
| `templates/hook/stepwise-hook.mjs` | Forwarder (copied to `<project>/.stepwise/hook.mjs`) |
| `templates/opencode/stepwise.js` | OpenCode plugin |
| `templates/commands/*.md` (modify) | Agent-neutral wording with an `{{ARGS}}` placeholder |
| `templates/AGENTS.block.md` | The workflow block for `AGENTS.md` |
| `scripts/setup.js` (rewrite as a thin CLI) | Argument parsing, then a call to `scripts/setup/run.js` |
| `scripts/setup/run.js` | `runSetup(opts) → string[]` (log lines) |
| `scripts/setup/common.js` | Shared steps: forwarder copy, `AGENTS.md` block, `.gitignore`, `.stepwise.json`, rendering commands, JSON merge helpers, watch registry |
| `scripts/setup/agents/<id>.js` | One module per agent: `{ id, install(ctx), uninstall(ctx) }` |
| `web/src/agents.js` | `agentName(id)`, `AGENT_COMMAND_HINT` |
| `web/src/App.jsx`, `Docs.jsx` (modify) | Wording, agent chip, conditional cost UI and setup tab |
| `test/**` | `node --test` suites and fixtures |

**Canonical event** (the object `handleHook` consumes). It is today's Claude Code hook payload, plus three optional fields:

```js
{
  hook_event_name, session_id, cwd, prompt, tool_name, tool_input, tool_response,
  tool_use_id, transcript_path, last_assistant_message, message, notification_type, error,
  // optional additions:
  stepwise_before,          // { [absPath]: string | null }, supplied "before" content; null = file didn't exist
  stepwise_before_unknown,  // string[] of absPaths whose before-content couldn't be recovered
  // tool_input may carry file_paths: string[] for tools that edit several files
}
```

Canonical `tool_name` values are Claude's: `Edit`, `Write`, `MultiEdit`, `Read`, `Grep`, `Glob`, `Bash`, `WebFetch`, `WebSearch`, `Task`, `TodoWrite`, `mcp__<server>__<tool>`. Any other name passes through and shows as its upper-cased name.

---

## Phase 1: Foundation

### Task 1: Test harness and Claude baseline tests

**Files:**
- Modify: `package.json` (add the script `"test": "node --test test/"`)
- Create: `test/helpers.js`, `test/hooks.claude.test.js`, `test/fixtures/claude/basic-session.json`

**Interfaces:**
- Produces, in `test/helpers.js`:
  - `async loadServer()`: sets `process.env.STEPWISE_DATA_DIR` to a new temp directory, then dynamic-imports `server/hooks.js` and `server/store.js`. Returns `{ handleHook, store }`.
    - Call it once per test file. `node --test` runs each file in its own process, so each file gets an isolated store.
    - Tests within a file use a distinct `tempProject` and `session_id` each, so they don't share requests.
    - Don't use cache-busting imports: `hooks.js` would still import the cached `store.js`.
  - `tempProject(files: Record<string,string>) → absDir`
  - `replay(handleHook, events, { cwd, agent }) → void`: fills in `cwd` and `session_id` when missing.
  - `lastRequest(store, cwd)`
- Produces the fixture format: `{ "events": [ <raw hook payload>, … ] }`, where every `cwd` is the literal `"$CWD"` and is replaced at replay time.

- [ ] **Step 1:** Write `test/hooks.claude.test.js` against the current behaviour. Feed `basic-session.json` (UserPromptSubmit "step 2 add codes" → PreToolUse Edit `src/a.js` → PostToolUse Edit → PostToolUse Bash `npm test` → Stop with `last_assistant_message: "Summary:\nDid it.\n\nDecisions:\n- Used X"`) and assert:
  - `r.prompt === 'step 2 add codes'`, `r.step === 2`, `r.status === 'done'`
  - `r.timeline.map(t => t.k)` deep-equals `['EDIT','RUN']`
  - `r.files[abs].change === 'Modified'` and `add === 1`
  - `r.summary === 'Did it.'` and `r.decisions` deep-equals `['Used X']`
- [ ] **Step 2:** Add the test `edit then delete in one request reports Deleted`. It sends PreToolUse Write for a new file, writes it, sends PostToolUse, then deletes the file before Stop. Expected: `change === 'Deleted'`, and nothing throws.
- [ ] **Step 3:** Run `npm test`. Expected: PASS. These tests pin existing behaviour; if one fails, fix the test, not the server.
- [ ] **Step 4: Checkpoint.** Changed files: `package.json`, `test/`.

### Task 2: Adapter registry, `?agent=` routing and the `agent` field

**Files:**
- Create: `server/agents/index.js`, `server/agents/claude.js`, `test/agents.registry.test.js`
- Modify: `server/hooks.js`, `server/index.js:172-177`, `server/store.js` (no change expected; check that `projectForSession` keys by session only)

**Interfaces:**
- Consumes: the Task 1 helpers.
- Produces:
  - `normalizeEvent(agent: string, raw: object) → CanonicalEvent[]`. It returns `[]` for an unknown agent or a non-object `raw`, and it never throws (it wraps the adapter in try/catch and logs `[hook:<agent>]`).
  - `AGENT_IDS: string[]` (the hook agents; `watch` is excluded).
  - `idleCloseMinutes(agent) → number | null`. It reads the adapter's exported `idleCloseMinutes`, or returns `null`.
  - `handleHook(ev: CanonicalEvent, agent = 'claude')`
  - `closeIdleRequests(nowMs: number) → void`
- Each adapter module exports `normalize(raw) → CanonicalEvent[]`, and optionally `idleCloseMinutes: number`.

- [ ] **Step 1:** Write tests:
  - `claude passthrough`: `normalizeEvent('claude', x)` deep-equals `[x]`.
  - `request records agent`: replay the Task 1 fixture with `agent:'codex'`, then `lastRequest().agent === 'codex'`.
  - `unknown agent and garbage payload are ignored`:
    - `normalizeEvent('nope', {})` deep-equals `[]`
    - `normalizeEvent('claude', null)` deep-equals `[]`
    - a POST of `"{not json"` and a POST of `?agent=nope` to a server started on a random port (`STEPWISE_PORT=0` isn't supported, so use `STEPWISE_PORT` set to a free port found with `net.createServer().listen(0)`) both return 200.
  - `multi-file edit`: a PreToolUse plus PostToolUse with `tool_name:'Edit'` and `tool_input:{file_paths:[a,b]}` produces two `files` entries.
  - `supplied before content`: a PreToolUse with `stepwise_before:{[abs]:'old\n'}` (the file on disk already says `new\n`) yields `del===1`, `add===1`.
  - `unknown before`: `stepwise_before_unknown:[abs]` yields `note==='Before unknown'`, `lines.length===0`.
  - `idle close`: for an agent whose `idleCloseMinutes` is 10, `closeIdleRequests(lastEventAt + 10*60e3 + 1)` sets `status==='interrupted'`. For `claude` it does nothing.
- [ ] **Step 2:** Run `npm test`. Expected: FAIL (the modules are missing).
- [ ] **Step 3:** Implement:
  - In `hooks.js`:
    - Replace `filePathOf` with `filePathsOf(input) → string[]`. It reads `file_paths`, then `file_path`, `notebook_path` and `path`.
    - PreToolUse and PostToolUse loop over every path.
    - Requests store `agent` (set in `startRequest`) and `lastEventAt` (updated on every event).
    - `computeFileDiff` honours `entry.beforeUnknown`.
    - Export `closeIdleRequests`.
  - In `index.js`, the `/hooks` route does `for (const ev of normalizeEvent(agent, parsed)) handleHook(ev, agent)`, where `agent = url.searchParams.get('agent') || 'claude'`. A `setInterval(() => closeIdleRequests(Date.now()), 30_000).unref()` runs the idle sweep.
- [ ] **Step 4:** Run `npm test`. Expected: all PASS, including Task 1.
- [ ] **Step 5: Checkpoint.**

### Task 3: Forwarder script and payload capture

**Files:**
- Create: `templates/hook/stepwise-hook.mjs`, `test/forwarder.test.js`

**Interfaces:**
- Produces the CLI `node .stepwise/hook.mjs <agent>`. It reads all of stdin, POSTs it to `http://127.0.0.1:${PORT}/hooks?agent=<agent>` with a 2000 ms `AbortSignal.timeout`, and prints `responseFor(agent, raw)` to stdout. It then exits 0, whatever happens.
- Produces `responseFor(agent, raw) → string`. The default is `''`. Agents whose `before*`/`pre*` hooks need an explicit allow get it here; Tasks 7, 9, 10, 11 and 12 fill the table once real payloads confirm what's needed.
- `PORT` is the line `const PORT = 4317; // stepwise:port`, which setup rewrites.
- `STEPWISE_CAPTURE_DIR`: if set, the script also writes the raw stdin to `<dir>/<agent>-<Date.now()>-<n>.json`. This is how the adapter tasks collect real fixtures.

- [ ] **Step 1:** Write tests that spawn the script with `process.execPath`:
  - `forwards body and agent`: a local `http.createServer` receives the exact stdin bytes at `/hooks?agent=cursor`. Exit code is 0.
  - `forwarder exits 0 fast when server is down`: with PORT pointed at a closed port, it exits with code 0 in under 2500 ms, and stdout is `''` for `gemini`.
  - `capture writes file`: with `STEPWISE_CAPTURE_DIR` set, one file containing the stdin.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement the script. Make the port line replaceable: the test copies the template and rewrites `// stepwise:port`.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5: Checkpoint.**

### Task 4: Setup framework, `AGENTS.md` block and neutral command templates

**Files:**
- Rewrite: `scripts/setup.js` (a thin CLI)
- Create:
  - `scripts/setup/run.js`, `scripts/setup/common.js`, `scripts/setup/agents/claude.js`, `scripts/setup/agents/other.js`
  - `templates/AGENTS.block.md`
  - `test/setup.common.test.js`, `test/setup.claude.test.js`
- Modify: `templates/commands/*.md` (`$ARGUMENTS` → `{{ARGS}}`, "Claude" → neutral wording), `server/projectFiles.js` (`readConfig` adds `watch: cfg.watch ?? false` and `watchIdleSeconds: cfg.watchIdleSeconds ?? 30`)

**Interfaces:**
- `runSetup({ project, agents: string[], shared, port, force, uninstall, root }) → string[]`
  - `agents` is already expanded: `all` → every id in `scripts/setup/agents/`, `other` → `other`.
  - It runs the common install steps once, then each agent's `install(ctx)`. With `uninstall`, it runs each agent's `uninstall(ctx)`, then the common uninstall.
- `ctx = { project, port, shared, force, root, log(msg) }`
- `common.js` exports:
  - `installForwarder(ctx)`: copies the forwarder to `.stepwise/hook.mjs` and rewrites the port.
  - `upsertAgentsBlock(ctx)` and `removeAgentsBlock(ctx)`
  - `ensureGitignore(ctx)`: adds `.stepwise/` when not `shared`.
  - `ensureStepwiseConfig(ctx, patch?)`: creates the file with the current test-command guessing, then shallow-merges `patch`.
  - `renderCommand(templateText, argsToken) → string`
  - `copyCommands(ctx, dir, { ext = '.md', argsToken, wrap?: (name, text) => string })`: `wrap` is for formats like Gemini's TOML.
  - `mergeJsonHooks(file, mutate)`: reads JSON or `{}`, applies `mutate`, writes it with two-space indent and a trailing newline. On unparseable JSON it throws `Couldn't parse <file>`.
  - `isStepwiseCommand(cmd: string) → boolean`: matches commands that contain `.stepwise/hook.mjs`.
  - `registerWatch(ctx, on: boolean)`: adds or removes `ctx.project` in `<DATA_DIR>/watch-projects.json`, where `DATA_DIR` honours `STEPWISE_DATA_DIR`.
- `agents/claude.js`: today's logic moved over unchanged (HTTP hooks in `settings(.local).json`, and commands rendered with `argsToken='$ARGUMENTS'` into `.claude/commands/`).
- `agents/other.js`: `ensureStepwiseConfig(ctx, { watch: true })` plus `registerWatch(ctx, true)`. Its `uninstall` reverses both.
- CLI flags: `--agent` (repeatable, also comma-separated; default `claude`), `--shared`, `--port`, `--force`, `--uninstall`. An unknown agent prints the valid list and exits 1.
- `templates/AGENTS.block.md` explains, in plain words:
  - the six workflows (interview, plan, step N, spec, adr, progress), with the same file formats as the command templates
  - the rule to end replies with `Summary:` and `Decisions:`
  - the rule to only change the step's `Files:`

  It is wrapped in the markers from Global Constraints.

- [ ] **Step 1:** Write the tests below. Each one works in a `tempProject`.
  - `install twice keeps foreign hooks and one AGENTS block`: the project starts with a user hook in `.claude/settings.local.json` and an `AGENTS.md` containing `# Ours\nkeep me\n`. After running install twice:
    - the user hook is still present
    - `AGENTS.md` starts with `# Ours\nkeep me\n`
    - the start marker appears exactly once
  - `uninstall leaves user AGENTS.md text`: after an uninstall, `AGENTS.md === '# Ours\nkeep me\n'`, `.stepwise/` is gone, and there are no Stepwise hooks.
  - `claude commands keep $ARGUMENTS`: `.claude/commands/step.md` contains `$ARGUMENTS` and no `{{ARGS}}`.
  - `gitignore unless shared`: `.stepwise/` is in `.gitignore` without `--shared` and absent with it.
  - `other enables watch`: `.stepwise.json` has `watch === true`, and `watch-projects.json` lists the project.
  - `unknown agent rejected`: the CLI exits with code 1.
- [ ] **Step 2:** Run `npm test`. Expected: FAIL.
- [ ] **Step 3:** Implement. Keep the existing console output for Claude-only runs. A run with Claude only must leave the same `settings.local.json` content as before (assert this with a snapshot of today's output taken before the refactor).
- [ ] **Step 4:** Run `npm test`. Expected: PASS. Then run `npm run setup -- /tmp/sw-claude && cat /tmp/sw-claude/.claude/settings.local.json`. Expected: the same 7 hook events as before.
- [ ] **Step 5: Checkpoint.**

### Task 5: Agent-aware UI and view

**Files:**
- Create: `web/src/agents.js`
- Modify: `server/index.js` (`view()`), `web/src/App.jsx`, `web/src/Docs.jsx`

**Interfaces:**
- `view(p)` adds:
  - per request: `agent: r.agent || 'claude'`
  - top level: `agents: string[]` (distinct agents, most recent first) and `hasClaudeConfig: boolean` (whether `<cwd>/.claude` exists or `'claude'` is in `agents`)
  - `attention.agent`
- `web/src/agents.js`:
  - `agentName(id) → string`: `claude` → "Claude Code", `codex` → "Codex", `cursor` → "Cursor", `copilot` → "Copilot", `gemini` → "Gemini CLI", `windsurf` → "Windsurf", `cline` → "Cline", `opencode` → "OpenCode", `watch` → "Watched changes", anything else → "your agent"
  - `primaryAgentName(data)`: the name of `agents[0]`, or "your agent"

- [ ] **Step 1:** Make these changes:
  - Replace every hard-coded "Claude" in `App.jsx`/`Docs.jsx` empty states and hints (lines found by `grep -n Claude web/src/App.jsx web/src/Docs.jsx`) with `primaryAgentName(data)`. Two places use `agentName(attention.agent)` instead: the "waiting" chip, and the notification title (`${name} is waiting · ${project}`).
  - Add a `chip sm` with `agentName(r.agent)` to each request header in Activity, shown only when `data.agents.length > 1 || r.agent !== 'claude'`.
  - Basic-mode requests show the prompt as `Watched changes — no prompt captured`.
  - Hide the "Claude setup" nav item and view unless `data.hasClaudeConfig`.
  - Keep the existing `totals.all.requests > 0` guards on cost UI and check them: no `$0.00` chip renders when no request has tokens (the `'$0.00'` fallback on the Today chip only shows when `totals.all.requests > 0`, which is correct).
- [ ] **Step 2:** Run `npm run build`. Expected: the build succeeds. Then `npm start`, `npm run demo`, and open http://localhost:4317. Expected: the demo still shows "Claude Code" wording, the setup tab and costs. Replay `test/fixtures/claude/basic-session.json` with `?agent=codex` using curl, and check that the Codex request shows a "Codex" chip.
- [ ] **Step 3:** Run `npm test`. Expected: PASS.
- [ ] **Step 4: Checkpoint.** Confirm `git diff web/src/App.jsx` still contains the developer's earlier uncommitted changes.

---

## Phase 2: Codex and Cursor

Every adapter task (Tasks 6, 7 and 9–13) has the same shape. Steps marked **(standard)** mean:

1. **Capture.** Run `npm run setup -- <tmp project> --agent <id>`, edit `.stepwise/hook.mjs` to run with `STEPWISE_CAPTURE_DIR=<scratch>` (or export it before starting the agent), and in the agent do this: send a prompt, have it read a file, edit a file, create a file, run `npm test`, and finish. Copy the captures into `test/fixtures/<id>/session.json` in order. **If the agent can't be run here**, write the fixture from the official docs, add `"synthetic": true` at the top, and the README table marks the agent "untested".
2. **Test** `test/agents.<id>.test.js`. Replay the fixture through `normalizeEvent` and `handleHook`, then assert:
   - one request with `agent === '<id>'` and the captured prompt text
   - timeline kinds in order: `READ`, `EDIT`, `CREATE` (or `EDIT` where the agent can't tell creation apart), `RUN`
   - two `files` entries with the right `change`, and `add`/`del > 0` for the edit
   - `status === 'done'`
   - a summary when the agent provides a final message
   - Plus the test `unknown event is dropped`: `normalizeEvent('<id>', { ...anyCapturedEvent, <eventNameField>: 'SomethingNew' })` deep-equals `[]`.
3. **Setup test** in `test/setup.<id>.test.js`:
   - install twice keeps one Stepwise entry and any foreign entry
   - uninstall removes only Stepwise's entries
   - commands land in the agent's command dir with that agent's args token
4. **Run** `npm test`. Expected: FAIL. **Implement**, then run `npm test`. Expected: PASS.
5. **README row:** fill in this agent's row of the support table (Task 14 creates the table; until then, append the row to a `docs/agent-support.md` scratch table that Task 14 moves).
6. **Checkpoint.**

### Task 6: Codex adapter and setup

**Files:** `server/agents/codex.js`, `scripts/setup/agents/codex.js`, `test/agents.codex.test.js`, `test/setup.codex.test.js`, `test/fixtures/codex/session.json`

**Interfaces:**
- Event names already match Claude's (`SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `Stop`), and `PermissionRequest` maps to `Notification` with `notification_type:'permission'`.
- Tool mapping comes from the capture: the shell tool maps to `Bash` (`tool_input.command`, joined if it's an array), and the patch tool maps to `Edit` with `tool_input.file_paths` parsed from the patch headers (`*** Update File:`, `*** Add File:`, `*** Delete File:`). Export `patchPaths(patchText) → string[]` and unit-test it.
- Setup writes Codex's project-level hook config. Its location and format are confirmed in the capture step: TOML `[[hooks.<Event>]]` with matcher groups, or the JSON form if Codex supports it in the project. It calls `node .stepwise/hook.mjs codex` for the events above, and logs `Open Codex and run /hooks to trust the Stepwise hooks.` Codex has no project command dir unless the capture step finds one, so it relies on `AGENTS.md`.
- `idleCloseMinutes`: not set.

- [ ] **Step 1:** Capture (standard).
- [ ] **Step 2:** Adapter test (standard), plus `patchPaths` with an Update, an Add and a Delete header returning three paths.
- [ ] **Step 3:** Setup test (standard), plus a check that the trust message is logged.
- [ ] **Step 4:** Implement, then run `npm test` until it passes (standard).
- [ ] **Step 5:** README row (standard), then **Checkpoint**.

### Task 7: Cursor adapter and setup

**Files:** `server/agents/cursor.js`, `server/agents/before.js`, `scripts/setup/agents/cursor.js`, `test/agents.cursor.test.js`, `test/agents.before.test.js`, `test/setup.cursor.test.js`, `test/fixtures/cursor/session.json`

**Interfaces:**
- `before.js`:
  - `reverseEdits(afterText: string, edits: {old_string:string,new_string:string}[]) → string | null`: applies the edits in reverse order, replacing the last occurrence of `new_string` with `old_string`, and returns `null` if any `new_string` isn't found.
  - `gitHeadContent(cwd, absPath) → string | null`: uses `git show HEAD:<rel>` via `execFileSync`, with stderr ignored.
  - `beforeContent(cwd, absPath, edits) → { text: string|null } | { unknown: true }`: tries `reverseEdits` on the current file, then git HEAD. If neither works, a missing file (`ENOENT`) gives `{ text: null }`; anything else gives `{ unknown: true }`.
- Event mapping in `cursor.js`:
  - `beforeSubmitPrompt` → `UserPromptSubmit`
  - `afterFileEdit` → `PreToolUse` (`Edit`, with `stepwise_before` or `stepwise_before_unknown`, but only on the first edit of that file in the conversation, which a module-level `Map<conversationId, Set<abs>>` tracks) followed by `PostToolUse` (`Edit`)
  - `beforeShellExecution`/`afterShellExecution` → `PostToolUse` (`Bash`), only from the `after` event
  - `beforeMCPExecution` → `PostToolUse` (`mcp__<server>__<tool>`)
  - `beforeReadFile` → `PostToolUse` (`Read`)
  - `afterAgentResponse` → `[]`, but the text is stored per conversation
  - `stop` → `Stop` with that stored `last_assistant_message`
- Field mapping: `session_id = conversation_id` and `cwd = workspace_roots[0]`.
- `idleCloseMinutes = 10`
- Setup: merges `.cursor/hooks.json` (`version: 1`), adding `{ command: 'node .stepwise/hook.mjs cursor' }` under each event listed above. Commands go to `.cursor/commands/`, with `argsToken` set to the phrase `the text after the command`.
- `responseFor('cursor', …)`: returns the allow and continue JSON for `beforeShellExecution`, `beforeMCPExecution`, `beforeReadFile` and `beforeSubmitPrompt`, in the exact shape the capture or docs confirm.

- [ ] **Step 1:** Capture (standard).
- [ ] **Step 2:** In `agents.before.test.js`:
  - `reverseEdits` round trip: two edits recover the original
  - a missing `new_string` gives `null`
  - `gitHeadContent` in a temp git repo returns the committed text
  - `beforeContent` on a new untracked file with no edits gives `{text:null}`
- [ ] **Step 3:** Adapter test (standard), plus:
  - `stop carries last response`: the summary is parsed from the `afterAgentResponse` text
  - `binary file edit shows note`: an `afterFileEdit` on a `.png` with a NUL byte gives `note` `Binary or large file — no diff` and no throw
  - the forwarder stdout for `beforeShellExecution` is valid JSON that allows the command
- [ ] **Step 4:** Setup test (standard).
- [ ] **Step 5:** Implement, then run `npm test` until it passes (standard).
- [ ] **Step 6:** README row (standard), then **Checkpoint**.

---

## Phase 3: Basic mode

### Task 8: Watcher

**Files:**
- Create: `server/watcher.js`, `test/watcher.test.js`
- Modify: `server/index.js` (start the watchers), `server/hooks.js` (`p.lastHookAt`)

**Interfaces:**
- `createWatcher({ cwd, handleHook, getProject, idleSeconds = 30, now = Date.now, setTimer = setTimeout }) → { onChange(absPath), stop() }`. `onChange` is exposed so tests can drive it without `fs.watch`.
- `watchProject(cwd, deps) → { stop() }`: wires `fs.watch(cwd, { recursive: true })` to `onChange`.
- `syncWatchedProjects(registryFile) → void`: called at startup and every 4 s. It starts or stops watchers for the paths listed in `watch-projects.json` whose `.stepwise.json` has `watch: true`.
- Ignore rules: `.git/`, `node_modules/`, `.stepwise/`, the data dir, and paths `git check-ignore -q` reports. Cache the results per path for the life of a request.
- Replay through `handleHook` with agent `'watch'` and `session_id: 'watch:' + projectId(cwd)`:
  - the first change → `UserPromptSubmit` with `prompt: ''`, then `PreToolUse` (`Write`, with `stepwise_before` from a snapshot read at that moment, falling back to git HEAD for files changed before the snapshot)
  - every change → `PostToolUse` (`Write`)
  - after `idleSeconds` with no changes → `Stop`
- Step linking: `startRequest` with `agent==='watch'` sets `step` to the number of the `in-progress` step in `readPlan(cwd)`, if there is one.
- Deduplication: `handleHook` sets `p.lastHookAt = now()` for every non-`watch` agent. The watcher drops changes while `now() - p.lastHookAt < 60_000`.

- [ ] **Step 1:** Write tests with a fake timer:
  - `burst becomes one request`: three `onChange` calls 1 s apart, then advancing 31 s, gives one done request with `agent==='watch'` and one Modified file with a correct diff.
  - `ignored paths`: a change under `node_modules/x.js` creates no request.
  - `links in-progress step`: with `PLAN.md` step 3 `Status: in-progress`, `r.step === 3`.
  - `watcher stays quiet while hooks are active`: after a `claude` event, a change within 60 s creates no watch request.
  - `tests run after watched request`: `.stepwise.json` `testCommand: 'node -e "process.exit(0)"'` gives `r.testRunId` set.
- [ ] **Step 2:** Run the tests. Expected: FAIL. Implement, then run the tests. Expected: PASS.
- [ ] **Step 3:** Manual check: `npm run setup -- /tmp/sw-other --agent other`, run `npm run dev`, edit a file in `/tmp/sw-other`, and wait 30 s. Expected: a "Watched changes" request with its diff.
- [ ] **Step 4: Checkpoint.**

---

## Phase 4: Copilot and Gemini CLI

### Task 9: GitHub Copilot adapter and setup

**Files:** `server/agents/copilot.js`, `scripts/setup/agents/copilot.js`, tests and fixtures as in the standard steps.

**Interfaces:**
- Events: the PascalCase forms (`SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `Stop`, and a notification or permission event if one exists) pass through as-is. camelCase names (`preToolUse` and the rest) are mapped to PascalCase first.
- Tools: the captured `bash` → `Bash`, `edit`/`create` → `Edit`/`Write`, `view` → `Read`. Unmapped tools pass through.
- Setup: writes `.github/hooks/stepwise.json` as Stepwise's own file, so there's no merging; uninstall deletes it. Commands go to `.github/prompts/<name>.prompt.md`, using `argsToken` `the text after the command`, if the capture or docs confirm that location for VS Code.
- Capture both Copilot CLI and VS Code if available. If they differ, the fixture is `session.cli.json` plus `session.vscode.json`, with one test each.

- [ ] **Steps 1–5:** standard (capture, adapter test, setup test, implement until it passes, README row), then **Checkpoint**.

### Task 10: Gemini CLI adapter and setup

**Files:** `server/agents/gemini.js`, `scripts/setup/agents/gemini.js`, tests and fixtures as in the standard steps.

**Interfaces:**
- Events:
  - `SessionStart` → `SessionStart`
  - `BeforeAgent` → `UserPromptSubmit`
  - `BeforeTool` → `PreToolUse`, only for write tools
  - `AfterTool` → `PostToolUse`
  - `AfterAgent` → `Stop`, with the final response text as `last_assistant_message` if it's in the payload
  - `Notification` → `Notification`
- Tools: `write_file` → `Write`, `replace` → `Edit`, `read_file`/`read_many_files` → `Read`, `run_shell_command` → `Bash`, `glob` → `Glob`, `search_file_content` → `Grep`, `web_fetch` → `WebFetch`, `google_web_search` → `WebSearch`. Confirm the names against the capture.
- Setup: merges into `.gemini/settings.json` under `hooks.<Event>`, as matcher groups `{ matcher, hooks:[{ name:'stepwise', type:'command', command:'node .stepwise/hook.mjs gemini', timeout: 5000 }] }`. Uses `isStepwiseCommand` for safe re-runs. Commands go to `.gemini/commands/<name>.toml`, through `wrap`, as `description = "…"\nprompt = """…"""` with `argsToken` `{{args}}`.
- `responseFor('gemini', …)` is `''`, since stdout must hold JSON or nothing.

- [ ] **Steps 1–5:** standard, then **Checkpoint**.

---

## Phase 5: Windsurf and Cline

### Task 11: Windsurf adapter and setup

**Files:** `server/agents/windsurf.js`, `scripts/setup/agents/windsurf.js`, tests and fixtures as in the standard steps.

**Interfaces:**
- Events:
  - `pre_user_prompt` → `UserPromptSubmit`
  - `pre_write_code` → `PreToolUse` (`Edit`), with plain disk snapshots
  - `post_write_code` → `PostToolUse` (`Edit`). If no `pre_write_code` was seen for that file, the adapter supplies `stepwise_before` through `beforeContent` from Task 7.
  - `post_read_code` → `Read`
  - `post_run_command` → `Bash`
  - the MCP post event → `mcp__…`
  - the response or stop event, whichever the capture shows → `Stop`
- Field mapping: the session comes from the trajectory or conversation id field, and cwd from the workspace field (both confirmed by the capture).
- `idleCloseMinutes = 10`
- Setup: merges `.windsurf/hooks.json`, and commands go to `.windsurf/workflows/<name>.md`.

- [ ] **Steps 1–5:** standard, then **Checkpoint**.

### Task 12: Cline adapter and setup

**Files:** `server/agents/cline.js`, `scripts/setup/agents/cline.js`, tests and fixtures as in the standard steps.

**Interfaces:**
- Events:
  - `TaskStart` and `TaskResume` → `SessionStart`
  - `UserPromptSubmit` → `UserPromptSubmit`
  - `PreToolUse`/`PostToolUse` → the same names
  - `TaskComplete` → `Stop`
  - `TaskCancel` (if present) → `Stop`, which ends the request
- Fields: read both known payload shapes (`preToolUse.tool` and `toolName`, `postToolUse.parameters` and `parameters`), and unit-test each shape.
- Tools: `write_to_file` → `Write`, `replace_in_file` → `Edit`, `read_file` → `Read`, `execute_command` → `Bash`, `search_files` → `Grep`, `list_files` → `Glob`, `use_mcp_tool` → `mcp__<server>__<tool>`.
- Setup: writes one executable script per event in Cline's project hooks directory (confirmed in the capture step), each running `node .stepwise/hook.mjs cline`. Uninstall deletes only the files whose content contains `.stepwise/hook.mjs`. On `process.platform === 'win32'` it logs `Cline hooks don't run on Windows; use --agent other.` and skips writing the hooks. Commands go to `.clinerules/workflows/<name>.md`.

- [ ] **Steps 1–5:** standard, plus a test of the `win32` message that stubs `process.platform`, then **Checkpoint**.

---

## Phase 6: OpenCode

### Task 13: OpenCode plugin and adapter

**Files:** `templates/opencode/stepwise.js`, `server/agents/opencode.js`, `scripts/setup/agents/opencode.js`, `test/agents.opencode.test.js`, `test/setup.opencode.test.js`, `test/fixtures/opencode/session.json`

**Interfaces:**
- The plugin is an ES module that exports an async plugin function per OpenCode's plugin API. It subscribes to:
  - prompt submission (the chat message or user message event)
  - `tool.execute.before`
  - `tool.execute.after`
  - the session idle event, which means "finished"

  Each one POSTs `{ event, sessionID, cwd: directory, ...payload }` to `/hooks?agent=opencode` with `fetch`, a 2000 ms timeout and `.catch(() => {})`. The port line is `// stepwise:port`, as in the forwarder. There's no capture env var; to capture, the developer logs the posted bodies from the server with `STEPWISE_DEBUG_HOOKS=1` (add this: when set, `/hooks` appends raw bodies to `<DATA_DIR>/hook-debug.jsonl`).
- The adapter maps:
  - the prompt event → `UserPromptSubmit`
  - `tool.execute.before` on write or edit tools → `PreToolUse`
  - `tool.execute.after` → `PostToolUse`. Tool names `bash`, `edit`, `write`, `read`, `grep` and `glob` map to the Claude names, and the input comes from `args`, or from the before-event's args stored by `callID` when `after` lacks them.
  - idle → `Stop`
- Setup: copies the plugin to `.opencode/plugin/stepwise.js` with the port rewritten. Uninstall deletes it. Commands go to `.opencode/command/<name>.md` with `argsToken` `$ARGUMENTS`.

- [ ] **Step 1:** Capture with `STEPWISE_DEBUG_HOOKS=1` (otherwise as in the standard step).
- [ ] **Steps 2–5:** standard. The plugin test imports the plugin with a stubbed `fetch` and checks that it never throws when `fetch` rejects. Then **Checkpoint**.

---

## Phase 7: Docs

### Task 14: README, CHANGELOG and support table

**Files:** Modify `README.md`, `CHANGELOG.md`, `package.json` (`description`). Delete `docs/agent-support.md` once it's merged into the README.

- [ ] **Step 1:** Update `README.md`:
  - **Title and intro:** retitle for "Claude Code, Codex, Cursor, Copilot, Gemini CLI, Windsurf, Cline, OpenCode and others".
  - **"Connect a project":** add `--agent <id>` (repeatable, `all`, `other`) and one short line per agent on anything it needs, such as Codex trust or Cline on Windows.
  - **Support table:** columns Timeline · Diffs ("before" from) · Summary/Decisions · Waiting alerts · Native commands · Cost · Tested with a real capture. Use the rows from `docs/agent-support.md`.
  - **"How it works":** describe the forwarder and adapter path.
  - **"Known limits":** basic mode has no prompts; cost is Claude-only.
- [ ] **Step 2:** Add a `CHANGELOG.md` entry under a new `Unreleased` heading, and update `package.json` `description` to drop "with Claude Code".
- [ ] **Step 3:** Run `npm test && npm run build`. Expected: both pass.
- [ ] **Step 4: Checkpoint.**
