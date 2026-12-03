// GitHub Copilot (CLI and VS Code agent mode) hooks -> canonical events.
// Docs: https://docs.github.com/en/copilot/reference/hooks-reference
// Stepwise registers PascalCase events (UserPromptSubmit, PostToolUse, PostToolUseFailure,
// Stop, SessionEnd, Notification), which Copilot sends as snake_case payloads with a
// hook_event_name. camelCase payloads (preToolUse, agentStop, ...) are accepted too.
// preToolUse can carry a permission decision, so it is never registered; edits are seen
// after they ran and the "before" side is recovered (undo the edit, else git HEAD, else
// "Before unknown").
import path from 'node:path';
import { beforeContent } from './before.js';

const str = (x) => (typeof x === 'string' ? x : '');
const isObj = (x) => x && typeof x === 'object' && !Array.isArray(x);

const EVENT_NAMES = {
  sessionStart: 'SessionStart', sessionEnd: 'SessionEnd', userPromptSubmitted: 'UserPromptSubmit',
  userPromptSubmit: 'UserPromptSubmit', postToolUse: 'PostToolUse', postToolUseFailure: 'PostToolUseFailure',
  agentStop: 'Stop', stop: 'Stop', notification: 'Notification'
};
const PASS = new Set(['UserPromptSubmit', 'PostToolUse', 'PostToolUseFailure', 'Stop', 'SessionEnd', 'Notification']);

const TOOLS = {
  bash: 'Bash', powershell: 'Bash', view: 'Read', create: 'Write', edit: 'Edit', str_replace_editor: 'Edit', apply_patch: 'Edit',
  grep: 'Grep', rg: 'Grep', glob: 'Glob', web_fetch: 'WebFetch', web_search: 'WebSearch', ask_user: 'AskUserQuestion',
  update_todo: 'TodoWrite', task: 'Task'
};

function parseArgs(x) {
  if (isObj(x)) return x;
  if (typeof x === 'string' && x.trim()) {
    try { const o = JSON.parse(x); if (isObj(o)) return o; } catch { /* not JSON */ }
  }
  return {};
}

const pathOf = (a) => [a.path, a.file_path, a.filePath, a.file].find((v) => typeof v === 'string' && v) || '';

function toolResponse(r) {
  if (r == null) return null;
  if (typeof r === 'string') return { stdout: r };
  if (!isObj(r)) return { stdout: String(r) };
  const out = [r.text_result_for_llm, r.textResultForLlm, r.stdout, r.output].find((v) => typeof v === 'string');
  const type = str(r.result_type) || str(r.resultType);
  return { ...(out !== undefined ? { stdout: out } : {}), ...(type ? { success: type === 'success' } : {}) };
}

let seq = 0;

// An edit/create reported after it ran: a PreToolUse (carrying the recovered "before") + the PostToolUse.
function fileEdit(base, tool, args, resp) {
  const abs0 = pathOf(args);
  if (!abs0) return [{ ...base, hook_event_name: 'PostToolUse', tool_name: tool, tool_input: {}, tool_response: resp }];
  const abs = path.isAbsolute(abs0) ? abs0 : path.resolve(base.cwd || process.cwd(), abs0);
  const create = tool === 'Write';
  const oldStr = [args.old_str, args.old_string].find((v) => typeof v === 'string');
  const newStr = [args.new_str, args.new_string].find((v) => typeof v === 'string');
  const content = [args.file_text, args.content, args.text].find((v) => typeof v === 'string');
  let edits = null;
  if (create && content !== undefined) edits = [{ old_string: '', new_string: content }];
  else if (!create && oldStr !== undefined && newStr !== undefined) edits = [{ old_string: oldStr, new_string: newStr }];
  const before = beforeContent(base.cwd || path.dirname(abs), abs, edits);
  const tool_use_id = `copilot-${str(base.session_id) || 'sess'}-${++seq}`;
  const pre = { ...base, hook_event_name: 'PreToolUse', tool_name: tool, tool_use_id, tool_input: { file_path: abs } };
  if (before.unknown) pre.stepwise_before_unknown = [abs];
  else pre.stepwise_before = { [abs]: before.text };
  return [pre, { ...base, hook_event_name: 'PostToolUse', tool_name: tool, tool_use_id, tool_input: { file_path: abs }, tool_response: resp }];
}

export function normalize(raw) {
  const rawName = raw.hook_event_name ?? raw.hookEventName ?? raw.event;
  if (typeof rawName !== 'string') return [];
  const name = Object.hasOwn(EVENT_NAMES, rawName) ? EVENT_NAMES[rawName] : rawName;
  if (!PASS.has(name)) return []; // incl. PreToolUse / PermissionRequest, which are never registered
  const base = { session_id: str(raw.session_id) || str(raw.sessionId) || 'copilot', cwd: str(raw.cwd) || undefined };
  const transcript = str(raw.transcript_path) || str(raw.transcriptPath);

  switch (name) {
    case 'UserPromptSubmit':
      return [{ ...base, hook_event_name: name, prompt: str(raw.prompt) }];

    case 'PostToolUse':
    case 'PostToolUseFailure': {
      const rawTool = str(raw.tool_name) || str(raw.toolName);
      const tool = Object.hasOwn(TOOLS, rawTool) ? TOOLS[rawTool] : rawTool || 'unknown';
      const args = parseArgs(raw.tool_input ?? raw.toolArgs);
      const resp = toolResponse(raw.tool_result ?? raw.toolResult ?? (raw.error ? { stdout: str(raw.error?.message ?? raw.error) } : null));
      if (name === 'PostToolUse' && (tool === 'Edit' || tool === 'Write')) return fileEdit(base, tool, args, resp);
      const input = tool === 'Read' && pathOf(args) ? { ...args, file_path: pathOf(args) } : args;
      return [{ ...base, hook_event_name: name, tool_name: tool, tool_input: input, tool_response: resp }];
    }

    case 'Stop': {
      const ev = { ...base, hook_event_name: 'Stop', last_assistant_message: str(raw.last_assistant_message) || str(raw.lastAssistantMessage) };
      if (transcript) ev.transcript_path = transcript;
      return [ev];
    }

    case 'SessionEnd':
      // A normal end is already covered by Stop; an abort/error/timeout may have no Stop at all.
      // (A Stop with no open request is a no-op.)
      return ['abort', 'error', 'timeout'].includes(str(raw.reason))
        ? [{ ...base, hook_event_name: 'Stop', last_assistant_message: '', stepwise_interrupted: true }]
        : [];

    case 'Notification':
      return [{ ...base, hook_event_name: name, message: str(raw.message), notification_type: str(raw.notification_type) }];

    default:
      return [];
  }
}
