import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadServer, tempProject, lastRequest } from './helpers.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { handleHook, store } = await loadServer();
const agents = await import(pathToFileURL(path.join(ROOT, 'server/agents/index.js')).href);

let n = 0;
const sid = () => `grok-s-${++n}`;
const send = (raw) => { for (const ev of agents.normalizeEvent('grok', raw)) handleHook(ev, 'grok'); };
// A Grok payload: Claude's snake_case aliases plus Grok's own camelCase keys.
const SNAKE = {
  SessionStart: 'session_start', UserPromptSubmit: 'user_prompt_submit', PreToolUse: 'pre_tool_use',
  PostToolUse: 'post_tool_use', Stop: 'stop', StopCancelled: 'stop_cancelled'
};
const ev = (name, extra = {}) => ({ hook_event_name: name, hookEventName: SNAKE[name] || name, ...extra });
const norm = (raw) => agents.normalizeEvent('grok', raw);

test('grok is registered', () => {
  assert.ok(agents.AGENT_IDS.includes('grok'));
});

test('grok tool names map to canonical names', () => {
  const map = {
    search_replace: 'Edit', hashline_edit: 'Edit', write: 'Write', read_file: 'Read',
    run_terminal_command: 'Bash', grep: 'Grep', list_dir: 'Glob', web_search: 'WebSearch',
    web_fetch: 'WebFetch', spawn_subagent: 'Task', Edit: 'Edit', foo: 'foo'
  };
  for (const [raw, want] of Object.entries(map)) {
    const out = norm(ev('PostToolUse', { session_id: 's', cwd: '/tmp', tool_name: raw, tool_input: {} }));
    assert.equal(out[0].tool_name, want, raw);
  }
});

// One request: prompt, an edit of src/a.js (Pre, disk change, Post), stop.
function editFlow(input, { create = false } = {}) {
  const cwd = tempProject(create ? {} : { 'src/a.js': 'a\n' });
  const id = sid();
  const base = { session_id: id, sessionId: id, cwd };
  const tool = create ? 'write' : 'search_replace';
  const inp = typeof input === 'function' ? input(cwd) : input;
  send(ev('UserPromptSubmit', { ...base, prompt: 'change a' }));
  send(ev('PreToolUse', { ...base, tool_name: tool, tool_use_id: 't1', tool_input: inp }));
  const target = path.join(cwd, create ? 'src/new.js' : 'src/a.js');
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, create ? 'x\n' : 'b\n');
  send(ev('PostToolUse', { ...base, tool_name: tool, tool_use_id: 't1', tool_input: inp, tool_response: 'ok' }));
  send(ev('Stop', { ...base, reason: 'end_turn', last_assistant_message: 'done' }));
  return { cwd, abs: target, r: lastRequest(store, cwd) };
}

test('an edit naming the file as path shows a diff', () => {
  const { abs, r } = editFlow({ path: 'src/a.js', old_string: 'a', new_string: 'b' });
  assert.equal(r.prompt, 'change a');
  assert.equal(r.files[abs].change, 'Modified');
  assert.equal(r.files[abs].add, 1);
  assert.equal(r.files[abs].del, 1);
  assert.ok(r.files[abs].lines.includes('-a') && r.files[abs].lines.includes('+b'));
  assert.notEqual(r.status, 'running');
  assert.equal(r.summary, 'done');
});

test('target_file and absolute file_path are found too', () => {
  const a = editFlow({ target_file: 'src/a.js', old_string: 'a', new_string: 'b' });
  assert.equal(a.r.files[a.abs].change, 'Modified');
  const b = editFlow((cwd) => ({ file_path: path.join(cwd, 'src/a.js'), old_string: 'a', new_string: 'b' }));
  assert.equal(b.r.files[b.abs].change, 'Modified');
});

test('relative paths resolve against the event cwd', () => {
  const out = norm(ev('PreToolUse', { session_id: 's', cwd: '/proj', tool_name: 'search_replace', tool_input: { path: 'src/a.js' } }));
  assert.equal(out[0].tool_input.file_path, '/proj/src/a.js');
});

test('write of a new file is Added', () => {
  const { abs, r } = editFlow({ file_path: 'src/new.js', content: 'x\n' }, { create: true });
  assert.equal(r.files[abs].change, 'Added');
});

test('tool_response falls back to toolResult; strings become stdout', () => {
  const a = norm(ev('PostToolUse', { session_id: 's', cwd: '/p', tool_name: 'run_terminal_command', tool_input: { command: 'ls' }, toolResult: 'out' }));
  assert.deepEqual(a[0].tool_response, { stdout: 'out' });
  const b = norm(ev('PostToolUse', { session_id: 's', cwd: '/p', tool_name: 'run_terminal_command', tool_input: {}, tool_response: 'x' }));
  assert.deepEqual(b[0].tool_response, { stdout: 'x' });
});

test('end_turn or no reason is a normal Stop', () => {
  assert.equal(norm(ev('Stop', { session_id: 's', reason: 'end_turn' })).length, 1);
  assert.equal(norm(ev('Stop', { session_id: 's' })).length, 1);
});

test('StopCancelled becomes an interrupted Stop', () => {
  const out = norm(ev('StopCancelled', { session_id: 's' }));
  assert.equal(out.length, 1);
  assert.equal(out[0].hook_event_name, 'Stop');
  assert.equal(out[0].stepwise_interrupted, true);
});

test('events Stepwise does not use are dropped', () => {
  assert.deepEqual(norm(ev('PreCompact', { session_id: 's' })), []);
  assert.deepEqual(norm(ev('SubagentStart', { session_id: 's' })), []);
});

test('sessionId and workspaceRoot are used when the snake_case keys are missing', () => {
  const out = norm({ hook_event_name: 'UserPromptSubmit', hookEventName: 'user_prompt_submit', sessionId: 'abc', workspaceRoot: '/w', prompt: 'p' });
  assert.equal(out[0].session_id, 'abc');
  assert.equal(out[0].cwd, '/w');
});

test('the claude adapter ignores Grok payloads read from .claude/settings', () => {
  assert.deepEqual(agents.normalizeEvent('claude', { hook_event_name: 'Stop', hookEventName: 'stop', session_id: 's' }), []);
  const claude = { hook_event_name: 'Stop', session_id: 's' };
  assert.deepEqual(agents.normalizeEvent('claude', claude), [claude]);
});

test('a relative path edit shows once on the timeline with its line counts', () => {
  const { r } = editFlow({ path: 'src/a.js', old_string: 'a', new_string: 'b' });
  const edit = r.timeline.find((t) => t.k === 'EDIT');
  assert.equal(edit.target, 'src/a.js');
  assert.equal(edit.note, '+1 −1');
});

test('a late StopCancelled from an earlier turn does not end the next request', () => {
  const cwd = tempProject();
  const id = sid();
  const base = { session_id: id, sessionId: id, cwd };
  send(ev('UserPromptSubmit', { ...base, promptId: 'p1', prompt: 'first' }));
  send(ev('UserPromptSubmit', { ...base, promptId: 'p2', prompt: 'second' }));
  send(ev('StopCancelled', { ...base, promptId: 'p1' }));
  const r = lastRequest(store, cwd);
  assert.equal(r.prompt, 'second');
  assert.equal(r.status, 'running');
  send(ev('StopCancelled', { ...base, promptId: 'p2' }));
  assert.equal(lastRequest(store, cwd).status, 'interrupted');
});

test('subagent prompts and stops do not touch the main request', () => {
  const sub = { session_id: 's', subagentType: 'explore' };
  assert.deepEqual(norm(ev('UserPromptSubmit', { ...sub, prompt: 'x' })), []);
  assert.deepEqual(norm(ev('Stop', { ...sub, reason: 'end_turn' })), []);
  assert.deepEqual(norm(ev('StopCancelled', sub)), []);
  assert.deepEqual(norm(ev('Notification', sub)), []);
});

test('session-end Stop closes a still-running request as interrupted, without a reply', () => {
  const out = norm(ev('Stop', { session_id: 's', reason: 'shutdown', last_assistant_message: 'old' }));
  assert.equal(out.length, 1);
  assert.equal(out[0].stepwise_interrupted, true);
  assert.equal(out[0].last_assistant_message, '');
});
