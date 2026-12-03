// Cline hooks -> canonical events.
// Docs: https://docs.cline.bot/customization/hooks (executable scripts named after the event in
// .clinerules/hooks/, JSON on stdin, JSON on stdout where empty stdout means "no control"),
// https://cline.bot/blog/cline-v3-36-hooks. Registered: TaskStart, TaskResume, UserPromptSubmit,
// PostToolUse, TaskComplete, TaskCancel. PreToolUse is never registered (it can cancel a tool
// call); the "before" side of an edit is recovered afterwards (undo the edit, else git HEAD,
// else "Before unknown").
// Payload: { hookName, taskId, workspaceRoots, <camelCaseEvent>: {...} }. The tool fields are
// read from both known shapes: postToolUse.{toolName|tool, parameters} or top-level
// {toolName|tool, parameters}.
import path from 'node:path';
import { beforeContent } from './before.js';

// TaskComplete is only named in third-party sources: close a request that never gets one.
export const idleCloseMinutes = 10;

const str = (x) => (typeof x === 'string' ? x : '');
const isObj = (x) => x && typeof x === 'object' && !Array.isArray(x);

const EVENTS = {
  TaskStart: 'SessionStart', TaskResume: 'SessionStart', UserPromptSubmit: 'UserPromptSubmit',
  PreToolUse: 'PreToolUse', PostToolUse: 'PostToolUse', TaskComplete: 'Stop', TaskCancel: 'Stop'
};
// PreToolUse is never registered; if a payload arrives anyway it is dropped (see normalize).
const TOOLS = {
  write_to_file: 'Write', replace_in_file: 'Edit', read_file: 'Read', execute_command: 'Bash',
  search_files: 'Grep', list_files: 'Glob'
};

const clean = (s) => str(s).replace(/[^\w.-]/g, '_') || 'unknown';

// replace_in_file diff: blocks of "------- SEARCH\n<old>\n=======\n<new>\n+++++++ REPLACE".
export function parseDiff(diff) {
  const edits = [];
  const re = /^-{3,} SEARCH\r?\n([\s\S]*?)\r?\n?^={3,}\r?\n([\s\S]*?)\r?\n?^\+{3,} REPLACE/gm;
  let m;
  while ((m = re.exec(diff))) {
    edits.push({ old_string: m[1] === '' ? '' : m[1] + '\n', new_string: m[2] === '' ? '' : m[2] + '\n' });
  }
  return edits;
}

function toolResponse(r) {
  if (r == null) return null;
  if (typeof r === 'string') return { stdout: r };
  if (!isObj(r)) return { stdout: String(r) };
  const out = [r.output, r.stdout, r.content].find((v) => typeof v === 'string');
  return out !== undefined ? { stdout: out } : {};
}

let seq = 0;

function fileEdit(base, tool, params, resp) {
  const abs0 = str(params.path) || str(params.file_path);
  if (!abs0) return [{ ...base, hook_event_name: 'PostToolUse', tool_name: tool, tool_input: {}, tool_response: resp }];
  const abs = path.isAbsolute(abs0) ? abs0 : path.resolve(base.cwd || process.cwd(), abs0);
  let edits = null;
  if (tool === 'Write' && typeof params.content === 'string') edits = [{ old_string: '', new_string: params.content }];
  else if (tool === 'Edit' && typeof params.diff === 'string') {
    const parsed = parseDiff(params.diff);
    if (parsed.length) edits = parsed;
  }
  const before = beforeContent(base.cwd || path.dirname(abs), abs, edits);
  const tool_use_id = `cline-${str(base.session_id) || 'task'}-${++seq}`;
  const pre = { ...base, hook_event_name: 'PreToolUse', tool_name: tool, tool_use_id, tool_input: { file_path: abs } };
  if (before.unknown) pre.stepwise_before_unknown = [abs];
  else {
    pre.stepwise_before = { [abs]: before.text };
  }
  return [pre, { ...base, hook_event_name: 'PostToolUse', tool_name: tool, tool_use_id, tool_input: { file_path: abs }, tool_response: resp }];
}

export function normalize(raw) {
  const name = str(raw.hookName) || str(raw.hook_event_name);
  if (!Object.hasOwn(EVENTS, name) || name === 'PreToolUse') return [];
  const roots = Array.isArray(raw.workspaceRoots) ? raw.workspaceRoots : [];
  const root = roots.map((r) => (isObj(r) ? str(r.path) : str(r))).find(Boolean);
  const base = { session_id: str(raw.taskId) || str(raw.session_id) || 'cline', cwd: root || str(raw.cwd) || undefined };

  switch (name) {
    case 'TaskStart':
    case 'TaskResume':
      return [{ ...base, hook_event_name: 'SessionStart' }];

    case 'UserPromptSubmit': {
      const o = isObj(raw.userPromptSubmit) ? raw.userPromptSubmit : {};
      return [{ ...base, hook_event_name: 'UserPromptSubmit', prompt: str(o.prompt) || str(raw.prompt) }];
    }

    case 'PostToolUse': {
      const o = isObj(raw.postToolUse) ? raw.postToolUse : raw;
      const rawTool = str(o.toolName) || str(o.tool) || str(raw.toolName) || str(raw.tool);
      const params = isObj(o.parameters) ? o.parameters : isObj(raw.parameters) ? raw.parameters : {};
      let tool;
      let input = params;
      if (rawTool === 'use_mcp_tool') {
        tool = `mcp__${clean(params.server_name)}__${clean(params.tool_name)}`;
        input = isObj(params.arguments) ? params.arguments : {};
      } else tool = Object.hasOwn(TOOLS, rawTool) ? TOOLS[rawTool] : rawTool || 'unknown';
      const failed = o.success === false;
      const resp = toolResponse(o.result);
      if (!failed && (tool === 'Edit' || tool === 'Write')) return fileEdit(base, tool, params, resp);
      if (tool === 'Read' || tool === 'Edit' || tool === 'Write') {
        const p = str(params.path) || str(params.file_path);
        if (p) input = { ...params, file_path: p };
      }
      return [{ ...base, hook_event_name: failed ? 'PostToolUseFailure' : 'PostToolUse', tool_name: tool, tool_input: input, tool_response: failed ? { ...(resp || {}), error: 'failed' } : resp }];
    }

    case 'TaskComplete': {
      const o = isObj(raw.taskComplete) ? raw.taskComplete : {};
      return [{ ...base, hook_event_name: 'Stop', last_assistant_message: str(o.result) || str(o.message) }];
    }

    case 'TaskCancel':
      return [{ ...base, hook_event_name: 'Stop', stepwise_interrupted: true }];

    default:
      return [];
  }
}
