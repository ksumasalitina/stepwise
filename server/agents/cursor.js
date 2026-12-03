// Cursor hooks -> canonical events.
// Docs: https://cursor.com/docs/agent/hooks (hooks.json version 1, per-event { command }).
// Cursor has no pre-edit hook: afterFileEdit arrives once the edit landed, so the
// "before" side is recovered (undo the edits, else git HEAD, else "Before unknown").
// Its stop event may never arrive, so requests close after idleCloseMinutes; the final
// message comes in a separate afterAgentResponse event and is kept until stop.
import path from 'node:path';
import { beforeContent } from './before.js';

export const idleCloseMinutes = 10;
export const MAX_CONVERSATIONS = 200;

// Per conversation: files already edited in the current request, and the last response text.
const edited = new Map(); // conversationId -> Set<absPath>
const lastText = new Map(); // conversationId -> string
let seq = 0;

// Keeps a map bounded: re-inserting moves the key to the end; the oldest go first.
function put(map, key, value) {
  map.delete(key);
  map.set(key, value);
  while (map.size > MAX_CONVERSATIONS) map.delete(map.keys().next().value);
}
export const stateSize = () => edited.size + lastText.size;

const str = (x) => (typeof x === 'string' ? x : '');

function parseInput(x) {
  if (x && typeof x === 'object' && !Array.isArray(x)) return x;
  if (typeof x === 'string' && x.trim()) {
    try { const o = JSON.parse(x); if (o && typeof o === 'object' && !Array.isArray(o)) return o; } catch { /* not JSON */ }
    return { input: x };
  }
  return {};
}

// tool_name + mcp_server_name (afterMCPExecution docs), or "MCP:server:tool" (postToolUse form).
function mcpName(raw) {
  let tool = str(raw.tool_name), server = str(raw.mcp_server_name) || str(raw.server) || str(raw.server_name);
  const m = tool.match(/^MCP:([^:]+):(.+)$/);
  if (m) { server ||= m[1]; tool = m[2]; }
  const clean = (s) => s.replace(/[^\w.-]/g, '_') || 'unknown';
  return `mcp__${clean(server)}__${clean(tool)}`;
}

function fileEdit(raw, base, convId) {
  const fp = str(raw.file_path) || str(raw.path);
  if (!fp) return [];
  const abs = base.cwd ? path.resolve(base.cwd, fp) : path.resolve(fp);
  const edits = (Array.isArray(raw.edits) ? raw.edits : [])
    .filter((e) => e && typeof e.old_string === 'string' && typeof e.new_string === 'string');
  const tool_use_id = `cursor-${str(raw.generation_id) || 'gen'}-${++seq}`;
  const seen = edited.get(convId) || new Set();
  const out = [];
  let tool = 'Edit';
  if (!seen.has(abs)) {
    seen.add(abs);
    put(edited, convId, seen);
    const before = beforeContent(base.cwd || path.dirname(abs), abs, edits);
    const pre = { ...base, hook_event_name: 'PreToolUse', tool_use_id, tool_input: { file_path: abs } };
    if (before.unknown) pre.stepwise_before_unknown = [abs];
    else {
      pre.stepwise_before = { [abs]: before.text };
      if (before.text === null) tool = 'Write'; // shows as CREATE
    }
    pre.tool_name = tool;
    out.push(pre);
  }
  out.push({ ...base, hook_event_name: 'PostToolUse', tool_name: tool, tool_use_id, tool_input: { file_path: abs }, tool_response: { success: true } });
  return out;
}

export function normalize(raw) {
  const name = raw.hook_event_name;
  const convId = str(raw.conversation_id) || str(raw.session_id) || 'cursor';
  const roots = Array.isArray(raw.workspace_roots) ? raw.workspace_roots.filter((x) => typeof x === 'string' && x) : [];
  const base = { session_id: convId, cwd: roots[0] || str(raw.cwd) || undefined };

  switch (name) {
    case 'beforeSubmitPrompt':
      // A new prompt is a new request: forget the previous request's edits and reply.
      edited.delete(convId);
      lastText.delete(convId);
      return [{ ...base, hook_event_name: 'UserPromptSubmit', prompt: str(raw.prompt) }];

    case 'afterFileEdit':
      return fileEdit(raw, base, convId);

    case 'afterShellExecution': {
      const output = str(raw.output) || str(raw.stdout);
      return [{ ...base, hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: str(raw.command) }, tool_response: { stdout: output, stderr: str(raw.stderr) } }];
    }

    case 'afterMCPExecution':
      return [{ ...base, hook_event_name: 'PostToolUse', tool_name: mcpName(raw), tool_input: parseInput(raw.tool_input), tool_response: null }];

    case 'afterAgentResponse': {
      const text = str(raw.text) || str(raw.response) || str(raw.message);
      if (text) put(lastText, convId, text);
      return [];
    }

    case 'stop': {
      const msg = lastText.get(convId) || '';
      edited.delete(convId);
      lastText.delete(convId);
      const ev = { ...base, hook_event_name: 'Stop', last_assistant_message: msg };
      if (raw.status === 'aborted' || raw.status === 'error') ev.stepwise_interrupted = true;
      return [ev];
    }

    default:
      // Permission hooks (beforeShellExecution, beforeMCPExecution, beforeReadFile) are never
      // registered, so Stepwise never answers "allow" for them; anything new is dropped too.
      return [];
  }
}
