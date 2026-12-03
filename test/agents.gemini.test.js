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
const gemini = await import(pathToFileURL(path.join(ROOT, 'server/agents/gemini.js')).href);
const TEMPLATE = path.join(ROOT, 'templates/hook/stepwise-hook.mjs');
const events = JSON.parse(fs.readFileSync(path.join(ROOT, 'test/fixtures/gemini/session.json'), 'utf8')).events;

const withCwd = (v, cwd) => (typeof v === 'string' ? v.replaceAll('$CWD', cwd)
  : Array.isArray(v) ? v.map((x) => withCwd(x, cwd))
  : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, withCwd(x, cwd)])) : v);

let n = 0;
const sid = () => `gemini-s-${++n}`;
const send = (raw) => { for (const ev of agents.normalizeEvent('gemini', raw)) handleHook(ev, 'gemini'); };

test('gemini is registered', () => {
  assert.ok(agents.AGENT_IDS.includes('gemini'));
});

test('gemini session replays through normalizeEvent and handleHook', () => {
  const cwd = tempProject({ 'src/a.js': 'a\n' });
  const a = path.join(cwd, 'src/a.js'), nw = path.join(cwd, 'src/new.js');
  const id = sid();
  for (const e of events) {
    const raw = { ...withCwd(e, cwd), session_id: id };
    // Gemini tools are reported after they ran: put the file in its "after" state first.
    if (raw.tool_name === 'replace') fs.writeFileSync(a, 'b\n');
    if (raw.tool_name === 'write_file') fs.writeFileSync(nw, 'export const n = 1;\n');
    send(raw);
  }
  const r = lastRequest(store, cwd);
  assert.equal(r.agent, 'gemini');
  assert.equal(r.sessionId, id);
  assert.equal(r.prompt, 'add codes to src/a.js and create src/new.js');
  assert.deepEqual(r.timeline.map((t) => t.k), ['READ', 'EDIT', 'CREATE', 'RUN']);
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

test('tool names map to Claude names; already-Claude names and unknown pass through', () => {
  const t = (tool_name, tool_input = {}) => gemini.normalize({ session_id: 's', cwd: '/w', hook_event_name: 'AfterTool', tool_name, tool_input })[0];
  assert.equal(t('run_shell_command').tool_name, 'Bash');
  const r = t('read_file', { absolute_path: '/w/a.js' });
  assert.deepEqual([r.tool_name, r.tool_input.file_path], ['Read', '/w/a.js']);
  assert.equal(t('read_many_files', { paths: ['/w/a.js'] }).tool_name, 'Read');
  assert.equal(t('glob').tool_name, 'Glob');
  assert.equal(t('search_file_content').tool_name, 'Grep');
  assert.equal(t('web_fetch').tool_name, 'WebFetch');
  assert.equal(t('google_web_search').tool_name, 'WebSearch');
  assert.equal(t('Bash').tool_name, 'Bash');
  assert.equal(t('brand_new_tool').tool_name, 'brand_new_tool');
});

test('replace and write_file recover the before side (undo the edit, git HEAD, else unknown)', () => {
  const cwd = tempProject({ 'a.js': 'b\n', 'c.js': 'zzz\n' });
  const a = path.join(cwd, 'a.js'), c = path.join(cwd, 'c.js'), nw = path.join(cwd, 'n.js');
  const base = { session_id: 's-before', cwd, hook_event_name: 'AfterTool' };
  const [pre, post] = gemini.normalize({ ...base, tool_name: 'replace', tool_input: { file_path: a, old_string: 'a', new_string: 'b' } });
  assert.deepEqual([pre.hook_event_name, post.hook_event_name], ['PreToolUse', 'PostToolUse']);
  assert.deepEqual(pre.stepwise_before, { [a]: 'a\n' });
  assert.deepEqual([pre.tool_name, post.tool_name], ['Edit', 'Edit']);
  assert.equal(pre.tool_use_id, post.tool_use_id);
  fs.writeFileSync(nw, 'x\n');
  const [p2] = gemini.normalize({ ...base, tool_name: 'write_file', tool_input: { file_path: nw, content: 'x\n' } });
  assert.equal(p2.tool_name, 'Write');
  assert.deepEqual(p2.stepwise_before, { [nw]: null });
  const [p3] = gemini.normalize({ ...base, tool_name: 'replace', tool_input: { file_path: c, old_string: 'q', new_string: 'not-there' } });
  assert.deepEqual(p3.stepwise_before_unknown, [c]);
  assert.equal(p3.stepwise_before, undefined);
});

test('a failed tool (tool_response.error) shows as failed', () => {
  const cwd = tempProject();
  const id = sid();
  send({ hook_event_name: 'BeforeAgent', session_id: id, cwd, prompt: 'p' });
  send({ hook_event_name: 'AfterTool', session_id: id, cwd, tool_name: 'run_shell_command', tool_input: { command: 'false' }, tool_response: { error: 'exit 1' } });
  assert.equal(lastRequest(store, cwd).timeline.at(-1).failed, true);
});

test('BeforeTool is never registered and is dropped if it arrives (no permission semantics)', () => {
  assert.deepEqual(agents.normalizeEvent('gemini', { ...events[3], hook_event_name: 'BeforeTool' }), []);
});

test('Notification passes through for waiting alerts', () => {
  const [e] = gemini.normalize({ hook_event_name: 'Notification', session_id: 's', cwd: '/w', message: 'needs you', notification_type: 'ToolPermission' });
  assert.deepEqual([e.hook_event_name, e.message, e.notification_type], ['Notification', 'needs you', 'ToolPermission']);
});

test('AfterAgent maps to Stop with the response; an error ends it interrupted without a test run', () => {
  const [s] = gemini.normalize({ hook_event_name: 'AfterAgent', session_id: 's', cwd: '/w', prompt: 'p', prompt_response: 'hi' });
  assert.deepEqual([s.hook_event_name, s.last_assistant_message, s.stepwise_interrupted], ['Stop', 'hi', undefined]);
  const cwd = tempProject({ '.stepwise.json': JSON.stringify({ testCommand: 'node -e 0', runTestsAfterEachRequest: true }), 'a.js': 'b\n' });
  const id = sid();
  send({ hook_event_name: 'BeforeAgent', session_id: id, cwd, prompt: 'p' });
  send({ hook_event_name: 'AfterTool', session_id: id, cwd, tool_name: 'replace', tool_input: { file_path: path.join(cwd, 'a.js'), old_string: 'a', new_string: 'b' } });
  const [stop] = agents.normalizeEvent('gemini', { hook_event_name: 'AfterAgent', session_id: id, cwd, error: 'cancelled' });
  assert.equal(stop.stepwise_interrupted, true);
  handleHook(stop, 'gemini');
  const r = lastRequest(store, cwd);
  assert.equal(r.status, 'interrupted');
  assert.equal(r.testRunId, null);
});

test('SessionStart maps through; SessionEnd and model events are dropped', () => {
  assert.equal(gemini.normalize({ hook_event_name: 'SessionStart', session_id: 's', cwd: '/w' })[0].hook_event_name, 'SessionStart');
  for (const ev of ['SessionEnd', 'BeforeModel', 'AfterModel', 'BeforeToolSelection', 'PreCompress']) {
    assert.deepEqual(gemini.normalize({ hook_event_name: ev, session_id: 's', cwd: '/w' }), [], ev);
  }
});

test('unknown event is dropped', () => {
  assert.deepEqual(agents.normalizeEvent('gemini', { ...events[2], hook_event_name: 'SomethingNew' }), []);
});

test('malformed payloads degrade without throwing', () => {
  const base = { session_id: 's-bad', cwd: '/w' };
  const [b] = agents.normalizeEvent('gemini', { ...base, hook_event_name: 'AfterTool' });
  assert.equal(b.tool_name, 'unknown');
  assert.deepEqual(b.tool_input, {});
  const [b2] = agents.normalizeEvent('gemini', { ...base, hook_event_name: 'AfterTool', tool_name: 'run_shell_command', tool_input: null });
  assert.deepEqual(b2.tool_input, {});
  assert.doesNotThrow(() => agents.normalizeEvent('gemini', { ...base, hook_event_name: 'AfterTool', tool_name: 'replace', tool_input: { file_path: 42, old_string: {}, new_string: null } }));
  assert.doesNotThrow(() => agents.normalizeEvent('gemini', { ...base, hook_event_name: 'AfterTool', tool_name: 'write_file', tool_input: 'str', tool_response: 7 }));
  assert.deepEqual(agents.normalizeEvent('gemini', { hook_event_name: null }), []);
  assert.deepEqual(agents.normalizeEvent('gemini', {}), []);
});

// ---- forwarder responses: Gemini parses stdout as JSON, so print nothing ----
function closedPort() {
  return new Promise((resolve) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });
}
async function forward(stdin) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stepwise-fwd-'));
  const file = path.join(dir, 'hook.mjs');
  fs.writeFileSync(file, fs.readFileSync(TEMPLATE, 'utf8').replace(/^const PORT = \d+;/m, `const PORT = ${await closedPort()};`));
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [file, 'gemini'], { stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.on('exit', (code) => resolve({ code, stdout }));
    child.stdin.end(stdin);
  });
}

test('forwarder prints nothing and exits 0, even with garbage stdin', async () => {
  for (const stdin of [JSON.stringify({ hook_event_name: 'AfterTool' }), '', 'not json']) {
    const r = await forward(stdin);
    assert.equal(r.code, 0);
    assert.equal(r.stdout, '');
  }
});

test('RESPONSES.gemini never answers with a decision', async () => {
  const { responseFor } = await import(pathToFileURL(TEMPLATE).href);
  for (const raw of ['BeforeTool', 'BeforeAgent', 'AfterTool', 'AfterAgent', 'SomethingNew'].map((e) => JSON.stringify({ hook_event_name: e })).concat(['', 'garbage', 'null'])) {
    assert.equal(responseFor('gemini', raw), '', raw);
  }
});
