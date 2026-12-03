// OpenCode -> canonical events. OpenCode has no command hooks: Stepwise installs a plugin
// (templates/opencode/stepwise.js) that POSTs { event, sessionID, cwd, ... } to /hooks?agent=opencode.
// Docs: https://opencode.ai/docs/plugins/ , https://opencode.ai/docs/build/plugins/server
//   chat.message          -> UserPromptSubmit  (prompt text)
//   tool.execute.before   -> PreToolUse for edit/write only, carrying the file text the plugin read just
//                            before the edit ("before"; before_missing = the file didn't exist)
//   tool.execute.after    -> PostToolUse (args from the event, else the ones stored from `before` by callID)
//   session.idle          -> Stop;  session.error -> Stop interrupted;  permission.* -> Notification
// The plugin never answers anything and OpenCode needs no response, so nothing can be granted here.
import path from 'node:path';
import { beforeContent } from './before.js';

const str = (x) => (typeof x === 'string' ? x : '');
const isObj = (x) => x && typeof x === 'object' && !Array.isArray(x);

const TOOLS = {
  bash: 'Bash', edit: 'Edit', write: 'Write', read: 'Read', grep: 'Grep', glob: 'Glob',
  webfetch: 'WebFetch', websearch: 'WebSearch', task: 'Task', todowrite: 'TodoWrite'
};
const EVENTS = {
  'chat.message': 'chat', 'message.user': 'chat', prompt: 'chat',
  'tool.execute.before': 'before', 'tool.execute.after': 'after',
  'session.idle': 'idle', idle: 'idle', 'session.error': 'error',
  'permission.updated': 'permission', 'permission.asked': 'permission'
};

// callID -> args seen at `before` (the after event may not carry them). Bounded.
const argsByCall = new Map();
const preSeen = new Map(); // callIDs for which a PreToolUse with the "before" side was emitted
const remember = (map, k, v) => {
  map.set(k, v);
  if (map.size > 500) map.delete(map.keys().next().value);
};

const pathOf = (a) => [a.filePath, a.file_path, a.path, a.file].find((v) => typeof v === 'string' && v) || '';
const mapTool = (t) => (Object.hasOwn(TOOLS, t) ? TOOLS[t] : t || 'unknown');

function canonicalInput(tool, args) {
  const p = pathOf(args);
  return (tool === 'Read' || tool === 'Edit' || tool === 'Write') && p ? { ...args, file_path: p } : args;
}

function editsFor(tool, args) {
  const content = [args.content, args.text].find((v) => typeof v === 'string');
  if (tool === 'Write') return content !== undefined ? [{ old_string: '', new_string: content }] : null;
  const oldS = [args.oldString, args.old_string].find((v) => typeof v === 'string');
  const newS = [args.newString, args.new_string].find((v) => typeof v === 'string');
  return oldS !== undefined && newS !== undefined && oldS !== '' ? [{ old_string: oldS, new_string: newS }] : null;
}

export function normalize(raw) {
  const rawName = str(raw.event) || str(raw.type);
  const kind = Object.hasOwn(EVENTS, rawName) ? EVENTS[rawName] : null;
  if (!kind) return [];
  const props = isObj(raw.properties) ? raw.properties : {};
  const base = {
    session_id: str(raw.sessionID) || str(raw.session_id) || str(props.sessionID) || 'opencode',
    cwd: str(raw.cwd) || undefined
  };
  const callID = str(raw.callID) || str(raw.callId);
  const rawArgs = isObj(raw.args) ? raw.args : null;

  switch (kind) {
    case 'chat': {
      const parts = Array.isArray(raw.parts) ? raw.parts : [];
      const prompt = str(raw.prompt) || parts.filter((p) => isObj(p) && p.type === 'text' && !p.synthetic).map((p) => str(p.text)).join('\n');
      return [{ ...base, hook_event_name: 'UserPromptSubmit', prompt }];
    }

    case 'before': {
      if (callID && rawArgs) remember(argsByCall, callID, rawArgs);
      const tool = mapTool(str(raw.tool));
      const p = rawArgs ? pathOf(rawArgs) : '';
      if ((tool !== 'Edit' && tool !== 'Write') || !p) return [];
      let before;
      if (typeof raw.before === 'string') before = raw.before;
      else if (raw.before_missing === true) before = null;
      else return []; // no snapshot from the plugin: recovered at `after` instead
      const abs = path.isAbsolute(p) ? p : path.resolve(base.cwd || process.cwd(), p);
      if (callID) remember(preSeen, callID, true);
      return [{ ...base, hook_event_name: 'PreToolUse', tool_name: tool, tool_use_id: callID || undefined, tool_input: { file_path: abs }, stepwise_before: { [abs]: before } }];
    }

    case 'after': {
      const tool = mapTool(str(raw.tool));
      const args = rawArgs || (callID && argsByCall.get(callID)) || {};
      if (callID) argsByCall.delete(callID);
      const had = callID ? preSeen.delete(callID) : false;
      const out = raw.output;
      const resp = out == null ? null : { stdout: typeof out === 'string' ? out : isObj(out) && typeof out.output === 'string' ? out.output : String(out) };
      const failed = raw.status === 'error';
      const post = { ...base, hook_event_name: failed ? 'PostToolUseFailure' : 'PostToolUse', tool_name: tool, tool_use_id: callID || undefined, tool_input: canonicalInput(tool, args), tool_response: failed ? { ...(resp || {}), error: 'failed' } : resp };
      const p = pathOf(args);
      if (!failed && (tool === 'Edit' || tool === 'Write') && p) {
        const abs = path.isAbsolute(p) ? p : path.resolve(base.cwd || process.cwd(), p);
        post.tool_input = { ...args, file_path: abs };
        if (had) return [post];
        // No "before" snapshot arrived: undo the edit on the current file, else git HEAD, else unknown.
        const before = beforeContent(base.cwd || path.dirname(abs), abs, editsFor(tool, args));
        const id = callID || `opencode-${base.session_id}-${Date.now()}`;
        post.tool_use_id = id;
        const pre = { ...base, hook_event_name: 'PreToolUse', tool_name: tool, tool_use_id: id, tool_input: { file_path: abs } };
        if (before.unknown) pre.stepwise_before_unknown = [abs];
        else pre.stepwise_before = { [abs]: before.text };
        return [pre, post];
      }
      return [post];
    }

    case 'idle':
      return [{ ...base, hook_event_name: 'Stop', last_assistant_message: str(raw.last_assistant_message) }];

    case 'error':
      return [{ ...base, hook_event_name: 'Stop', last_assistant_message: '', stepwise_interrupted: true }];

    case 'permission':
      return [{ ...base, hook_event_name: 'Notification', message: str(raw.title) || 'OpenCode is waiting for permission', notification_type: 'permission_prompt' }];

    default:
      return [];
  }
}
