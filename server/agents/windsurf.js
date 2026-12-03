// Windsurf (Cascade) hooks -> canonical events.
// Docs: https://docs.windsurf.com/windsurf/cascade/hooks (hooks.json, event in `agent_action_name`,
// payload in `tool_info`). Exit 0 always means "proceed": Stepwise's forwarder exits 0 and prints
// nothing. Only pre_user_prompt and pre_write_code are registered as pre hooks (prompt text and a
// disk snapshot before an edit); pre_read_code, pre_run_command and pre_mcp_tool_use can block, so
// their post_* twins are used instead.
// Payloads carry no workspace path: the Stepwise forwarder adds `stepwise_cwd` (its working
// directory, which Windsurf sets to the workspace root).
// post_cascade_response is the only end-of-turn signal and it has no abort/error field, so a
// cancelled turn is only closed by idleCloseMinutes.
import path from 'node:path';
import fs from 'node:fs';
import { beforeContent } from './before.js';

export const idleCloseMinutes = 10;
export const MAX_TRAJECTORIES = 200;

const pending = new Map(); // trajectory\0abs -> [{ id, tool }]: pre_write_code seen, post not yet
const cwds = new Map(); // trajectory -> workspace cwd
let seq = 0;

function put(map, key, value) {
  map.delete(key);
  map.set(key, value);
  while (map.size > MAX_TRAJECTORIES * 4) map.delete(map.keys().next().value);
}
export const stateSize = () => Math.max(Math.ceil(pending.size / 4), cwds.size);

const str = (x) => (typeof x === 'string' ? x : '');
const obj = (x) => (x && typeof x === 'object' && !Array.isArray(x) ? x : {});

function mcpName(info) {
  const clean = (s) => str(s).replace(/[^\w.-]/g, '_') || 'unknown';
  return `mcp__${clean(info.mcp_server_name)}__${clean(info.mcp_tool_name)}`;
}

const validEdits = (info) => (Array.isArray(info.edits) ? info.edits : [])
  .filter((e) => e && typeof e.old_string === 'string' && typeof e.new_string === 'string');

function dropPending(traj) {
  const prefix = `${traj}\0`;
  for (const k of [...pending.keys()]) if (k.startsWith(prefix)) pending.delete(k);
}

export function normalize(raw) {
  const name = raw.agent_action_name;
  const traj = str(raw.trajectory_id) || str(raw.execution_id) || 'windsurf';
  const info = obj(raw.tool_info);
  const cwd = str(raw.stepwise_cwd) || cwds.get(traj) || str(info.cwd) || undefined;
  const base = { session_id: traj, cwd };
  if (str(raw.stepwise_cwd)) put(cwds, traj, raw.stepwise_cwd);
  const exec = str(raw.execution_id) || 'exec';

  switch (name) {
    case 'pre_user_prompt':
      // A new prompt is a new request: forget unmatched pre hooks of the previous one.
      dropPending(traj);
      return [{ ...base, hook_event_name: 'UserPromptSubmit', prompt: str(info.user_prompt) }];

    case 'pre_write_code': {
      const fp = str(info.file_path);
      if (!fp) return [];
      const abs = cwd ? path.resolve(cwd, fp) : path.resolve(fp);
      const id = `windsurf-${exec}-${++seq}`;
      // A file that doesn't exist yet is a creation (Write shows as CREATE).
      const tool = fs.existsSync(abs) ? 'Edit' : 'Write';
      const key = `${traj}\0${abs}`;
      put(pending, key, [...(pending.get(key) || []), { id, tool }]);
      return [{ ...base, hook_event_name: 'PreToolUse', tool_name: tool, tool_use_id: id, tool_input: { file_path: abs } }];
    }

    case 'post_write_code': {
      const fp = str(info.file_path);
      if (!fp) return [];
      const abs = cwd ? path.resolve(cwd, fp) : path.resolve(fp);
      const key = `${traj}\0${abs}`;
      const queue = pending.get(key) || [];
      const seen = queue.shift();
      if (queue.length) pending.set(key, queue); else pending.delete(key);
      if (seen) {
        return [{ ...base, hook_event_name: 'PostToolUse', tool_name: seen.tool, tool_use_id: seen.id, tool_input: { file_path: abs }, tool_response: { success: true } }];
      }
      // No pre_write_code for this edit: recover the "before" side (undo the edits, else git HEAD).
      const id = `windsurf-${exec}-${++seq}`;
      const before = beforeContent(cwd || path.dirname(abs), abs, validEdits(info));
      let tool = 'Edit';
      const pre = { ...base, hook_event_name: 'PreToolUse', tool_use_id: id, tool_input: { file_path: abs } };
      if (before.unknown) pre.stepwise_before_unknown = [abs];
      else {
        pre.stepwise_before = { [abs]: before.text };
        if (before.text === null) tool = 'Write';
      }
      pre.tool_name = tool;
      return [pre, { ...base, hook_event_name: 'PostToolUse', tool_name: tool, tool_use_id: id, tool_input: { file_path: abs }, tool_response: { success: true } }];
    }

    case 'post_read_code': {
      const fp = str(info.file_path);
      if (!fp) return [];
      return [{ ...base, hook_event_name: 'PostToolUse', tool_name: 'Read', tool_input: { file_path: fp }, tool_response: null }];
    }

    case 'post_run_command':
      // The docs list no output for commands, so the RUN row has no test summary.
      return [{ ...base, hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: str(info.command_line) }, tool_response: {} }];

    case 'post_mcp_tool_use':
      return [{ ...base, hook_event_name: 'PostToolUse', tool_name: mcpName(info), tool_input: obj(info.mcp_tool_arguments), tool_response: null }];

    case 'post_cascade_response':
      dropPending(traj);
      return [{ ...base, hook_event_name: 'Stop', last_assistant_message: str(info.response) }];

    default:
      return [];
  }
}
