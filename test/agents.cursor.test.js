import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadServer, tempProject, lastRequest } from './helpers.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { handleHook, store } = await loadServer();
const agents = await import(pathToFileURL(path.join(ROOT, 'server/agents/index.js')).href);
const cursor = await import(pathToFileURL(path.join(ROOT, 'server/agents/cursor.js')).href);
const TEMPLATE = path.join(ROOT, 'templates/hook/stepwise-hook.mjs');
const events = JSON.parse(fs.readFileSync(path.join(ROOT, 'test/fixtures/cursor/session.json'), 'utf8')).events;

// Replaces "$CWD" in every string of a fixture event.
const withCwd = (v, cwd) => (typeof v === 'string' ? v.replaceAll('$CWD', cwd)
  : Array.isArray(v) ? v.map((x) => withCwd(x, cwd))
  : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, withCwd(x, cwd)])) : v);

let n = 0;
const conv = () => `cursor-conv-${++n}`;
const send = (raw) => { for (const ev of agents.normalizeEvent('cursor', raw)) handleHook(ev, 'cursor'); };

test('cursor is registered with a 10 minute idle close', () => {
  assert.ok(agents.AGENT_IDS.includes('cursor'));
  assert.equal(agents.idleCloseMinutes('cursor'), 10);
});

test('cursor session replays through normalizeEvent and handleHook', () => {
  const cwd = tempProject({ 'src/a.js': 'a\n' });
  const a = path.join(cwd, 'src/a.js'), nw = path.join(cwd, 'src/new.js');
  const id = conv();
  for (const e of events) {
    const raw = { ...withCwd(e, cwd), conversation_id: id };
    // Cursor reports edits after they land: put the file in its "after" state first.
    if (raw.hook_event_name === 'afterFileEdit' && raw.file_path === a) fs.writeFileSync(a, 'b\n');
    if (raw.hook_event_name === 'afterFileEdit' && raw.file_path === nw) fs.writeFileSync(nw, 'export const n = 1;\n');
    send(raw);
  }
  const r = lastRequest(store, cwd);
  assert.equal(r.agent, 'cursor');
  assert.equal(r.sessionId, id);
  assert.equal(r.prompt, 'add codes to src/a.js and create src/new.js');
  assert.deepEqual(r.timeline.map((t) => t.k), ['MCP', 'EDIT', 'CREATE', 'RUN']);
  assert.equal(r.timeline[0].tool, 'mcp__linear__list_issues');
  assert.equal(r.timeline[1].note, '+1 −1');
  assert.equal(r.timeline[3].note, 'Tests: 3 passed, 0 failed');
  assert.equal(Object.keys(r.files).length, 2);
  assert.equal(r.files[a].change, 'Modified');
  assert.ok(r.files[a].add > 0 && r.files[a].del > 0);
  assert.equal(r.files[nw].change, 'Added');
  assert.equal(r.status, 'done');
  assert.equal(r.summary, 'Done.');
  assert.deepEqual(r.decisions, ['Used b']);
});

test('stop carries last response', () => {
  const cwd = tempProject();
  const id = conv();
  const base = { conversation_id: id, generation_id: 'g', workspace_roots: [cwd] };
  send({ ...base, hook_event_name: 'beforeSubmitPrompt', prompt: 'hi' });
  assert.deepEqual(agents.normalizeEvent('cursor', { ...base, hook_event_name: 'afterAgentResponse', text: 'Summary: all good\n\nDecisions:\n- kept it simple' }), []);
  const [stop] = agents.normalizeEvent('cursor', { ...base, hook_event_name: 'stop', status: 'completed' });
  assert.equal(stop.hook_event_name, 'Stop');
  assert.match(stop.last_assistant_message, /kept it simple/);
  handleHook(stop, 'cursor');
  const r = lastRequest(store, cwd);
  assert.equal(r.status, 'done');
  assert.deepEqual(r.decisions, ['kept it simple']);
  // state is cleared on stop: a second stop has no message
  const [again] = agents.normalizeEvent('cursor', { ...base, hook_event_name: 'stop', status: 'completed' });
  assert.equal(again.last_assistant_message, '');
});

test('binary file edit shows note', () => {
  const cwd = tempProject({ 'img.png': Buffer.from([0x89, 0x50, 0x00, 0x01, 0x62]) });
  const abs = path.join(cwd, 'img.png');
  const base = { conversation_id: conv(), generation_id: 'g', workspace_roots: [cwd] };
  send({ ...base, hook_event_name: 'beforeSubmitPrompt', prompt: 'edit image' });
  assert.doesNotThrow(() => send({ ...base, hook_event_name: 'afterFileEdit', file_path: abs, edits: [{ old_string: 'a', new_string: 'b' }] }));
  send({ ...base, hook_event_name: 'stop', status: 'completed' });
  const r = lastRequest(store, cwd);
  assert.equal(r.files[abs].note, 'Binary or large file — no diff');
  assert.equal(r.files[abs].lines.length, 0);
});

test('unknown before side gives Before unknown, never a guessed diff', () => {
  const cwd = tempProject({ 'x.js': 'now\n' });
  const abs = path.join(cwd, 'x.js');
  const base = { conversation_id: conv(), generation_id: 'g', workspace_roots: [cwd] };
  send({ ...base, hook_event_name: 'beforeSubmitPrompt', prompt: 'p' });
  send({ ...base, hook_event_name: 'afterFileEdit', file_path: abs, edits: [{ old_string: 'old', new_string: 'not-there' }] });
  send({ ...base, hook_event_name: 'stop', status: 'completed' });
  const f = lastRequest(store, cwd).files[abs];
  assert.equal(f.note, 'Before unknown');
  assert.deepEqual(f.lines, []);
});

test('only the first edit of a file per prompt carries stepwise_before', () => {
  const cwd = tempProject({ 'a.js': 'b\n' });
  const abs = path.join(cwd, 'a.js');
  const base = { conversation_id: conv(), generation_id: 'g', workspace_roots: [cwd] };
  cursor.normalize({ ...base, hook_event_name: 'beforeSubmitPrompt', prompt: 'p' });
  const edit = { ...base, hook_event_name: 'afterFileEdit', file_path: abs, edits: [{ old_string: 'a', new_string: 'b' }] };
  const first = cursor.normalize(edit);
  assert.deepEqual(first.map((e) => e.hook_event_name), ['PreToolUse', 'PostToolUse']);
  assert.deepEqual(first[0].stepwise_before, { [abs]: 'a\n' });
  const second = cursor.normalize(edit);
  assert.deepEqual(second.map((e) => e.hook_event_name), ['PostToolUse']);
  // a new prompt in the same conversation starts a new request: first edit again
  cursor.normalize({ ...base, hook_event_name: 'beforeSubmitPrompt', prompt: 'p2' });
  assert.equal(cursor.normalize(edit)[0].hook_event_name, 'PreToolUse');
});

test('field mapping: session_id, cwd and MCP', () => {
  const base = { conversation_id: 'c-map', generation_id: 'g', workspace_roots: ['/w', '/v'] };
  const [p] = cursor.normalize({ ...base, hook_event_name: 'beforeSubmitPrompt', prompt: 'x' });
  assert.equal(p.hook_event_name, 'UserPromptSubmit');
  assert.equal(p.session_id, 'c-map');
  assert.equal(p.cwd, '/w');
  const [m] = cursor.normalize({ ...base, hook_event_name: 'afterMCPExecution', mcp_server_name: 'linear', tool_name: 'list_issues', tool_input: '{"q":1}', result_json: '{}' });
  assert.equal(m.hook_event_name, 'PostToolUse');
  assert.equal(m.tool_name, 'mcp__linear__list_issues');
  assert.deepEqual(m.tool_input, { q: 1 });
  const [m2] = cursor.normalize({ ...base, hook_event_name: 'afterMCPExecution', tool_name: 'MCP:github:get_pr', tool_input: { n: 2 } });
  assert.equal(m2.tool_name, 'mcp__github__get_pr');
  // permission hooks are never registered; their payloads are dropped
  for (const ev of ['beforeReadFile', 'beforeMCPExecution', 'beforeShellExecution']) {
    assert.deepEqual(cursor.normalize({ ...base, hook_event_name: ev, file_path: '/w/a.js', command: 'ls', tool_name: 't' }), [], ev);
  }
});

for (const status of ['aborted', 'error']) {
  test(`stop with status ${status} ends the request as interrupted without a test run`, () => {
    const cwd = tempProject({ '.stepwise.json': JSON.stringify({ testCommand: 'node -e 0', runTestsAfterEachRequest: true }), 'a.js': 'b\n' });
    const base = { conversation_id: conv(), generation_id: 'g', workspace_roots: [cwd] };
    send({ ...base, hook_event_name: 'beforeSubmitPrompt', prompt: 'p' });
    send({ ...base, hook_event_name: 'afterFileEdit', file_path: path.join(cwd, 'a.js'), edits: [{ old_string: 'a', new_string: 'b' }] });
    const [stop] = agents.normalizeEvent('cursor', { ...base, hook_event_name: 'stop', status });
    assert.equal(stop.stepwise_interrupted, true);
    handleHook(stop, 'cursor');
    const r = lastRequest(store, cwd);
    assert.equal(r.status, 'interrupted');
    assert.equal(r.testRunId, null);
    assert.equal(store.getOrCreateProject(cwd).testRuns.length, 0);
  });
}

test('stop completed is not interrupted', () => {
  const [stop] = cursor.normalize({ conversation_id: conv(), workspace_roots: ['/w'], hook_event_name: 'stop', status: 'completed' });
  assert.equal(stop.stepwise_interrupted, undefined);
});

test('unknown event is dropped', () => {
  assert.deepEqual(agents.normalizeEvent('cursor', { ...events[1], hook_event_name: 'SomethingNew' }), []);
});

test('malformed payloads degrade without throwing', () => {
  const base = { conversation_id: 'c-bad', workspace_roots: null };
  assert.deepEqual(agents.normalizeEvent('cursor', { ...base, hook_event_name: 'afterFileEdit' }), []);
  assert.deepEqual(agents.normalizeEvent('cursor', { ...base, hook_event_name: 'afterFileEdit', file_path: 42, edits: 'x' }), []);
  const [m] = agents.normalizeEvent('cursor', { ...base, hook_event_name: 'afterMCPExecution', tool_input: null });
  assert.equal(m.tool_name, 'mcp__unknown__unknown');
  assert.deepEqual(m.tool_input, {});
  const [s] = agents.normalizeEvent('cursor', { ...base, hook_event_name: 'afterShellExecution' });
  assert.equal(s.tool_name, 'Bash');
  assert.equal(s.tool_input.command, '');
  assert.deepEqual(agents.normalizeEvent('cursor', { hook_event_name: null }), []);
});

test('per-conversation state is bounded', () => {
  for (let i = 0; i < cursor.MAX_CONVERSATIONS + 50; i++) cursor.normalize({ conversation_id: `bulk-${i}`, hook_event_name: 'afterAgentResponse', text: 't' });
  assert.ok(cursor.stateSize() <= cursor.MAX_CONVERSATIONS * 2);
});

// ---- forwarder responses ----------------------------------------------------
function closedPort() {
  return new Promise((resolve) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });
}
async function forward(stdin) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stepwise-fwd-'));
  const file = path.join(dir, 'hook.mjs');
  fs.writeFileSync(file, fs.readFileSync(TEMPLATE, 'utf8').replace(/^const PORT = \d+;/m, `const PORT = ${await closedPort()};`));
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [file, 'cursor'], { stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.on('exit', (code) => resolve({ code, stdout }));
    child.stdin.end(stdin);
  });
}

// Every event in the Cursor hooks docs, plus an unknown one.
const DOC_EVENTS = ['sessionStart', 'sessionEnd', 'preToolUse', 'postToolUse', 'postToolUseFailure', 'subagentStart', 'subagentStop',
  'beforeShellExecution', 'afterShellExecution', 'beforeMCPExecution', 'afterMCPExecution', 'beforeReadFile', 'afterFileEdit',
  'beforeSubmitPrompt', 'preCompact', 'stop', 'afterAgentResponse', 'afterAgentThought', 'beforeTabFileRead', 'afterTabFileEdit',
  'workspaceOpen', 'SomethingNew'];

test('forwarder stdout for beforeSubmitPrompt is valid JSON that continues', async () => {
  const r = await forward(JSON.stringify({ hook_event_name: 'beforeSubmitPrompt', prompt: 'hi' }));
  assert.equal(r.code, 0);
  assert.deepEqual(JSON.parse(r.stdout), { continue: true });
});

test('forwarder continues on empty or garbage stdin, with no permission', async () => {
  for (const stdin of ['', 'not json']) {
    const r = await forward(stdin);
    assert.equal(r.code, 0);
    assert.deepEqual(JSON.parse(r.stdout), { continue: true });
  }
});

test('RESPONSES.cursor never answers with a permission', async () => {
  const { responseFor } = await import(pathToFileURL(TEMPLATE).href);
  const inputs = [...DOC_EVENTS.map((ev) => JSON.stringify({ hook_event_name: ev })), '', 'garbage', 'null', '{}'];
  for (const raw of inputs) assert.ok(!responseFor('cursor', raw).includes('permission'), raw);
  assert.deepEqual(JSON.parse(responseFor('cursor', JSON.stringify({ hook_event_name: 'beforeSubmitPrompt' }))), { continue: true });
  assert.equal(responseFor('cursor', JSON.stringify({ hook_event_name: 'afterFileEdit' })), '');
});
