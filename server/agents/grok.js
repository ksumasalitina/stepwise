// Grok CLI hooks -> canonical events.
// Docs: ~/.grok/docs/user-guide/10-hooks.md (shipped with the CLI).
// Grok posts Claude-format events over HTTP hooks (.grok/hooks/stepwise.json), with Claude's
// snake_case keys (session_id, tool_name, tool_input, tool_response, ...) beside its own camelCase
// ones, and an empty 200 reply means "allow". So no forwarder is needed and PreToolUse arrives
// before the edit: hooks.js reads the "before" from disk, as for Claude Code. What differs is the
// tool names (search_replace, write, run_terminal_command, ...) and, for edits, the field that
// names the file, which the docs don't give: file_path, path and target_file are all accepted.
import path from 'node:path';

const str = (x) => (typeof x === 'string' ? x : '');
const isObj = (x) => x && typeof x === 'object' && !Array.isArray(x);

const PASS = new Set(['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'Notification', 'Stop', 'StopCancelled']);
const TOOL_EVENTS = new Set(['PreToolUse', 'PostToolUse', 'PostToolUseFailure']);

const TOOLS = {
  search_replace: 'Edit', hashline_edit: 'Edit', write: 'Write', read_file: 'Read',
  run_terminal_command: 'Bash', grep: 'Grep', list_dir: 'Glob', web_search: 'WebSearch',
  web_fetch: 'WebFetch', spawn_subagent: 'Task'
};

function toolInput(raw, cwd) {
  const input = isObj(raw.tool_input) ? raw.tool_input : isObj(raw.toolInput) ? raw.toolInput : {};
  const key = ['file_path', 'path', 'target_file'].find((k) => typeof input[k] === 'string' && input[k]);
  if (!key) return { ...input };
  const fp = input[key];
  const abs = path.isAbsolute(fp) || !cwd ? fp : path.resolve(cwd, fp);
  // One key only: hooks.js reads file_path and path both, and two spellings of one file count twice.
  const out = { ...input, file_path: abs };
  if (key !== 'file_path') delete out[key];
  return out;
}

function toolResponse(raw) {
  const r = raw.tool_response ?? raw.toolResult;
  if (r == null) return null;
  return typeof r === 'string' ? { stdout: r } : r;
}

// The current turn (promptId of the last UserPromptSubmit) per session. A StopCancelled can
// arrive after the next turn's UserPromptSubmit (docs, Stop Decision Control); one naming an
// earlier turn must not end the request that is open now.
const MAX_SESSIONS = 200;
const turns = new Map(); // session_id -> promptId
function setTurn(sid, promptId) {
  turns.delete(sid);
  turns.set(sid, promptId);
  while (turns.size > MAX_SESSIONS) turns.delete(turns.keys().next().value);
}
const staleTurn = (sid, raw) => {
  const p = str(raw.promptId) || str(raw.prompt_id);
  return !!p && turns.has(sid) && turns.get(sid) !== p;
};
// Events inside a subagent's own session: its prompt, turn end and alerts are not the user's.
const SUBAGENT_SKIP = new Set(['UserPromptSubmit', 'Stop', 'StopCancelled', 'Notification']);

export function normalize(raw) {
  const name = raw.hook_event_name;
  if (typeof name !== 'string' || !PASS.has(name)) return [];
  const cwd = str(raw.cwd) || str(raw.workspaceRoot) || undefined;
  const ev = { ...raw, session_id: str(raw.session_id) || str(raw.sessionId) || 'grok', cwd };
  if (raw.subagentType && SUBAGENT_SKIP.has(name)) return [];
  if (name === 'UserPromptSubmit') {
    const p = str(raw.promptId) || str(raw.prompt_id);
    if (p) setTurn(ev.session_id, p); else turns.delete(ev.session_id);
    return [ev];
  }

  if (TOOL_EVENTS.has(name)) {
    const t = str(raw.tool_name) || str(raw.toolName);
    ev.tool_name = Object.hasOwn(TOOLS, t) ? TOOLS[t] : t || 'unknown';
    ev.tool_input = toolInput(raw, cwd);
    if (name !== 'PreToolUse') ev.tool_response = toolResponse(raw);
    return [ev];
  }
  if (name === 'Stop') {
    if (staleTurn(ev.session_id, raw)) return [];
    // Grok also fires an observe-only Stop at session end (reason "shutdown", "channel_closed"; a
    // turn's own Stop says "end_turn"). It only closes a request still open, as interrupted:
    // its message belongs to an earlier turn.
    if (str(raw.reason) && raw.reason !== 'end_turn') return [{ ...ev, last_assistant_message: '', stepwise_interrupted: true }];
    return [ev];
  }
  if (name === 'StopCancelled') {
    if (staleTurn(ev.session_id, raw)) return [];
    return [{ ...ev, hook_event_name: 'Stop', stepwise_interrupted: true }];
  }
  return [ev];
}
