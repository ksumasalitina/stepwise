import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadServer, tempProject, lastRequest } from './helpers.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { handleHook, store } = await loadServer();
const hooks = await import(pathToFileURL(path.join(ROOT, 'server/hooks.js')).href);
const agents = await import(pathToFileURL(path.join(ROOT, 'server/agents/index.js')).href);
const cline = await import(pathToFileURL(path.join(ROOT, 'server/agents/cline.js')).href);
const events = JSON.parse(fs.readFileSync(path.join(ROOT, 'test/fixtures/cline/session.json'), 'utf8')).events;

const withCwd = (v, cwd) => (typeof v === 'string' ? v.replaceAll('$CWD', cwd)
  : Array.isArray(v) ? v.map((x) => withCwd(x, cwd))
  : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, withCwd(x, cwd)])) : v);
const send = (raw) => { for (const ev of agents.normalizeEvent('cline', raw)) handleHook(ev, 'cline'); };
const post = (cwd, taskId, toolName, parameters, extra = {}) => ({ hookName: 'PostToolUse', taskId, workspaceRoots: [cwd], postToolUse: { toolName, parameters, success: true, ...extra } });

test('cline is registered', () => {
  assert.ok(agents.AGENT_IDS.includes('cline'));
});

test('cline closes a stale request after 10 minutes idle', () => {
  assert.equal(agents.idleCloseMinutes('cline'), 10);
  const cwd = tempProject();
  send({ hookName: 'UserPromptSubmit', taskId: 'idle', workspaceRoots: [cwd], userPromptSubmit: { prompt: 'go' } });
  const r = lastRequest(store, cwd);
  assert.equal(r.status, 'running');
  hooks.closeIdleRequests(r.lastEventAt + 10 * 60e3 + 1);
  assert.equal(r.status, 'interrupted');
});

test('cline session replays through normalizeEvent and handleHook', () => {
  const cwd = tempProject({ 'src/a.js': 'a\n' });
  const a = path.join(cwd, 'src/a.js'), nw = path.join(cwd, 'src/new.js');
  for (const e of events) {
    const raw = withCwd(e, cwd);
    const t = raw.postToolUse;
    if (t?.toolName === 'replace_in_file') fs.writeFileSync(a, 'b\n');
    if (t?.toolName === 'write_to_file') fs.writeFileSync(nw, 'export const n = 1;\n');
    send(raw);
  }
  const r = lastRequest(store, cwd);
  assert.equal(r.agent, 'cline');
  assert.equal(r.sessionId, 'task-1');
  assert.equal(r.prompt, 'add codes to src/a.js and create src/new.js');
  assert.deepEqual(r.timeline.map((t) => t.k), ['READ', 'EDIT', 'CREATE', 'RUN']);
  assert.equal(Object.keys(r.files).length, 2);
  assert.equal(r.files[a].change, 'Modified');
  assert.ok(r.files[a].add > 0 && r.files[a].del > 0);
  assert.equal(r.files[nw].change, 'Added');
  assert.equal(r.status, 'done');
  assert.equal(r.summary, 'Done.');
  assert.deepEqual(r.decisions, ['Used b']);
});

test('event names map to canonical ones', () => {
  const base = { taskId: 't', workspaceRoots: ['/w'] };
  const map = (hookName, extra = {}) => cline.normalize({ ...base, hookName, ...extra })[0];
  assert.equal(map('TaskStart').hook_event_name, 'SessionStart');
  assert.equal(map('TaskResume').hook_event_name, 'SessionStart');
  const p = map('UserPromptSubmit', { userPromptSubmit: { prompt: 'hi' } });
  assert.deepEqual([p.hook_event_name, p.prompt, p.session_id, p.cwd], ['UserPromptSubmit', 'hi', 't', '/w']);
  const s = map('TaskComplete', { taskComplete: { result: 'Summary: x' } });
  assert.deepEqual([s.hook_event_name, s.last_assistant_message, s.stepwise_interrupted], ['Stop', 'Summary: x', undefined]);
});

test('TaskCancel ends the request interrupted', () => {
  const cwd = tempProject();
  send({ hookName: 'UserPromptSubmit', taskId: 'tc', workspaceRoots: [cwd], userPromptSubmit: { prompt: 'go' } });
  send({ hookName: 'TaskCancel', taskId: 'tc', workspaceRoots: [cwd], taskCancel: {} });
  assert.equal(lastRequest(store, cwd).status, 'interrupted');
  assert.equal(cline.normalize({ hookName: 'TaskCancel', taskId: 'tc' })[0].stepwise_interrupted, true);
});

test('both tool payload shapes are read', () => {
  const nested = cline.normalize({ hookName: 'PostToolUse', taskId: 't', workspaceRoots: ['/w'], postToolUse: { toolName: 'execute_command', parameters: { command: 'ls' } } });
  const flat = cline.normalize({ hookName: 'PostToolUse', taskId: 't', workspaceRoots: ['/w'], toolName: 'execute_command', parameters: { command: 'ls' } });
  const alt = cline.normalize({ hookName: 'PostToolUse', taskId: 't', workspaceRoots: ['/w'], postToolUse: { tool: 'execute_command', parameters: { command: 'ls' } } });
  for (const [e] of [nested, flat, alt]) assert.deepEqual([e.tool_name, e.tool_input.command], ['Bash', 'ls']);
});

test('tool names map', () => {
  const m = (tool, params = {}) => cline.normalize(post('/w', 't', tool, params, { success: true })).at(-1);
  assert.equal(m('read_file', { path: 'a.js' }).tool_name, 'Read');
  assert.equal(m('read_file', { path: 'a.js' }).tool_input.file_path, 'a.js');
  assert.equal(m('search_files', { path: '.', regex: 'x' }).tool_name, 'Grep');
  assert.equal(m('list_files', { path: '.' }).tool_name, 'Glob');
  const mcp = m('use_mcp_tool', { server_name: 'git hub', tool_name: 'list', arguments: { n: 1 } });
  assert.equal(mcp.tool_name, 'mcp__git_hub__list');
  assert.deepEqual(mcp.tool_input, { n: 1 });
  assert.equal(m('brand_new_tool').tool_name, 'brand_new_tool');
});

test('replace_in_file supplies the before side from the diff', () => {
  const cwd = tempProject({ 'a.js': 'one\nb\nthree\n' });
  const abs = path.join(cwd, 'a.js');
  const out = cline.normalize(post(cwd, 't', 'replace_in_file', { path: 'a.js', diff: '------- SEARCH\ntwo\n=======\nb\n+++++++ REPLACE' }));
  assert.deepEqual(out.map((e) => e.hook_event_name), ['PreToolUse', 'PostToolUse']);
  assert.deepEqual(out[0].stepwise_before, { [abs]: 'one\ntwo\nthree\n' });
  assert.equal(out[0].tool_use_id, out[1].tool_use_id);
  assert.equal(out[1].tool_input.file_path, abs);
});

test('parseDiff handles several blocks', () => {
  assert.deepEqual(cline.parseDiff('------- SEARCH\na\n=======\nb\n+++++++ REPLACE\n\n------- SEARCH\nc\n=======\nd\ne\n+++++++ REPLACE'),
    [{ old_string: 'a\n', new_string: 'b\n' }, { old_string: 'c\n', new_string: 'd\ne\n' }]);
  assert.deepEqual(cline.parseDiff('nonsense'), []);
});

test('unknown before side gives Before unknown, never a guessed diff', () => {
  const cwd = tempProject({ 'x.js': 'now\n' });
  const abs = path.join(cwd, 'x.js');
  send({ hookName: 'UserPromptSubmit', taskId: 'tu', workspaceRoots: [cwd], userPromptSubmit: { prompt: 'p' } });
  send(post(cwd, 'tu', 'replace_in_file', { path: 'x.js', diff: '------- SEARCH\nold\n=======\nnot-there\n+++++++ REPLACE' }));
  send({ hookName: 'TaskComplete', taskId: 'tu', workspaceRoots: [cwd], taskComplete: {} });
  const f = lastRequest(store, cwd).files[abs];
  assert.equal(f.note, 'Before unknown');
  assert.deepEqual(f.lines, []);
});

test('binary file edit shows note', () => {
  const cwd = tempProject({ 'img.png': Buffer.from([0x89, 0x50, 0x00, 0x01, 0x62]) });
  const abs = path.join(cwd, 'img.png');
  send({ hookName: 'UserPromptSubmit', taskId: 'tb', workspaceRoots: [cwd], userPromptSubmit: { prompt: 'edit image' } });
  assert.doesNotThrow(() => send(post(cwd, 'tb', 'replace_in_file', { path: 'img.png', diff: '------- SEARCH\na\n=======\nb\n+++++++ REPLACE' })));
  send({ hookName: 'TaskComplete', taskId: 'tb', workspaceRoots: [cwd], taskComplete: {} });
  assert.equal(lastRequest(store, cwd).files[abs].note, 'Binary or large file — no diff');
});

test('a failed tool is a PostToolUseFailure', () => {
  const [e] = cline.normalize(post('/w', 't', 'execute_command', { command: 'x' }, { success: false }));
  assert.equal(e.hook_event_name, 'PostToolUseFailure');
});

test('unknown event is dropped', () => {
  assert.deepEqual(agents.normalizeEvent('cline', { ...events[1], hookName: 'SomethingNew' }), []);
});

test('PreToolUse is dropped (never registered)', () => {
  assert.deepEqual(cline.normalize({ hookName: 'PreToolUse', taskId: 't', preToolUse: { toolName: 'write_to_file', parameters: { path: 'a' } } }), []);
});

test('malformed payloads degrade without throwing', () => {
  assert.deepEqual(agents.normalizeEvent('cline', { hookName: null }), []);
  assert.deepEqual(agents.normalizeEvent('cline', {}), []);
  const [m] = agents.normalizeEvent('cline', { hookName: 'PostToolUse', taskId: 't' });
  assert.equal(m.tool_name, 'unknown');
  const [n] = agents.normalizeEvent('cline', { hookName: 'PostToolUse', taskId: 't', postToolUse: { toolName: 'write_to_file', parameters: null } });
  assert.equal(n.tool_name, 'Write');
  assert.deepEqual(n.tool_input, {});
  const [x] = agents.normalizeEvent('cline', { hookName: 'PostToolUse', taskId: 't', workspaceRoots: 'nope', postToolUse: { toolName: 'use_mcp_tool', parameters: { arguments: 'x' } } });
  assert.equal(x.tool_name, 'mcp__unknown__unknown');
  assert.deepEqual(x.tool_input, {});
  const [p] = agents.normalizeEvent('cline', { hookName: 'UserPromptSubmit', userPromptSubmit: null });
  assert.equal(p.prompt, '');
  const [s] = agents.normalizeEvent('cline', { hookName: 'TaskComplete', taskComplete: null });
  assert.equal(s.last_assistant_message, '');
});
