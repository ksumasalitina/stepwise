// Gemini CLI hooks -> canonical events.
// Docs: https://geminicli.com/docs/hooks/reference/
// Registered: SessionStart, BeforeAgent, AfterTool, AfterAgent, Notification. BeforeTool is
// never registered: the docs don't say what empty stdout means there (stdout is parsed as
// JSON and may carry a decision), so edits are seen after they ran and the "before" side is
// recovered (undo the edit, else git HEAD, else "Before unknown").
import path from 'node:path';
import { beforeContent } from './before.js';

const str = (x) => (typeof x === 'string' ? x : '');
const isObj = (x) => x && typeof x === 'object' && !Array.isArray(x);

const PASS = new Set(['SessionStart', 'BeforeAgent', 'AfterTool', 'AfterAgent', 'Notification']);

const TOOLS = {
  write_file: 'Write', replace: 'Edit', read_file: 'Read', read_many_files: 'Read', run_shell_command: 'Bash',
  glob: 'Glob', search_file_content: 'Grep', grep_search: 'Grep', web_fetch: 'WebFetch', google_web_search: 'WebSearch',
  write_todos: 'TodoWrite'
};

const pathOf = (a) => [a.file_path, a.absolute_path, a.path].find((v) => typeof v === 'string' && v) || '';

function toolResponse(r) {
  if (r == null) return null;
  if (typeof r === 'string') return { stdout: r };
  if (!isObj(r)) return { stdout: String(r) };
  const out = [r.llmContent, r.returnDisplay, r.stdout].find((v) => typeof v === 'string' && v);
  return { ...(out !== undefined ? { stdout: out } : {}), ...(r.error ? { error: str(r.error?.message ?? r.error) || 'error' } : {}) };
}

let seq = 0;

// An edit/write reported after it ran: a PreToolUse (carrying the recovered "before") + the PostToolUse.
function fileEdit(base, tool, args, resp) {
  const abs0 = pathOf(args);
  if (!abs0) return [{ ...base, hook_event_name: 'PostToolUse', tool_name: tool, tool_input: {}, tool_response: resp }];
  const abs = path.isAbsolute(abs0) ? abs0 : path.resolve(base.cwd || process.cwd(), abs0);
  const create = tool === 'Write';
  const { old_string: oldStr, new_string: newStr, content } = args;
  let edits = null;
  if (create && typeof content === 'string') edits = [{ old_string: '', new_string: content }];
  else if (!create && typeof oldStr === 'string' && typeof newStr === 'string') edits = [{ old_string: oldStr, new_string: newStr }];
  const before = beforeContent(base.cwd || path.dirname(abs), abs, edits);
  const tool_use_id = `gemini-${str(base.session_id) || 'sess'}-${++seq}`;
  const pre = { ...base, hook_event_name: 'PreToolUse', tool_name: tool, tool_use_id, tool_input: { file_path: abs } };
  if (before.unknown) pre.stepwise_before_unknown = [abs];
  else pre.stepwise_before = { [abs]: before.text };
  return [pre, { ...base, hook_event_name: 'PostToolUse', tool_name: tool, tool_use_id, tool_input: { file_path: abs }, tool_response: resp }];
}

export function normalize(raw) {
  const name = raw.hook_event_name;
  if (typeof name !== 'string' || !PASS.has(name)) return []; // incl. BeforeTool, which is never registered
  const base = { session_id: str(raw.session_id) || 'gemini', cwd: str(raw.cwd) || undefined };

  switch (name) {
    case 'SessionStart':
      return [{ ...base, hook_event_name: name }];

    case 'BeforeAgent':
      return [{ ...base, hook_event_name: 'UserPromptSubmit', prompt: str(raw.prompt) }];

    case 'AfterTool': {
      const rawTool = str(raw.tool_name);
      const tool = Object.hasOwn(TOOLS, rawTool) ? TOOLS[rawTool] : rawTool || 'unknown';
      const args = isObj(raw.tool_input) ? raw.tool_input : {};
      const resp = toolResponse(raw.tool_response);
      const failed = !!(isObj(raw.tool_response) && raw.tool_response.error);
      if (!failed && (tool === 'Edit' || tool === 'Write')) return fileEdit(base, tool, args, resp);
      let input = args;
      if (tool === 'Read' && !pathOf(args) && Array.isArray(args.paths) && typeof args.paths[0] === 'string') input = { ...args, file_path: args.paths[0] };
      else if (tool === 'Read' && pathOf(args)) input = { ...args, file_path: pathOf(args) };
      return [{ ...base, hook_event_name: failed ? 'PostToolUseFailure' : 'PostToolUse', tool_name: tool, tool_input: input, tool_response: resp }];
    }

    case 'AfterAgent': {
      const ev = { ...base, hook_event_name: 'Stop', last_assistant_message: str(raw.prompt_response) };
      // The docs name no abort signal on AfterAgent; an error/interrupted flag is accepted if one is sent.
      if (raw.error || raw.interrupted === true) ev.stepwise_interrupted = true;
      if (str(raw.transcript_path)) ev.transcript_path = str(raw.transcript_path);
      return [ev];
    }

    case 'Notification':
      return [{ ...base, hook_event_name: name, message: str(raw.message), notification_type: str(raw.notification_type) }];

    default:
      return [];
  }
}
