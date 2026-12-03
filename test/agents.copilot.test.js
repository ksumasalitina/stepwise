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
const copilot = await import(pathToFileURL(path.join(ROOT, 'server/agents/copilot.js')).href);
const TEMPLATE = path.join(ROOT, 'templates/hook/stepwise-hook.mjs');
const events = JSON.parse(fs.readFileSync(path.join(ROOT, 'test/fixtures/copilot/session.json'), 'utf8')).events;

const withCwd = (v, cwd) => (typeof v === 'string' ? v.replaceAll('$CWD', cwd)
  : Array.isArray(v) ? v.map((x) => withCwd(x, cwd))
  : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, withCwd(x, cwd)])) : v);

let n = 0;
const sid = () => `copilot-s-${++n}`;
const send = (raw) => { for (const ev of agents.normalizeEvent('copilot', raw)) handleHook(ev, 'copilot'); };

test('copilot is registered', () => {
  assert.ok(agents.AGENT_IDS.includes('copilot'));
});

test('copilot session replays through normalizeEvent and handleHook', () => {
  const cwd = tempProject({ 'src/a.js': 'a\n' });
  const a = path.join(cwd, 'src/a.js'), nw = path.join(cwd, 'src/new.js');
  const id = sid();
  for (const e of events) {
    const raw = { ...withCwd(e, cwd), session_id: id };
    // Copilot reports tools after they ran: put the file in its "after" state first.
    if (raw.tool_name === 'edit') fs.writeFileSync(a, 'b\n');
    if (raw.tool_name === 'create') fs.writeFileSync(nw, 'export const n = 1;\n');
    send(raw);
  }
  const r = lastRequest(store, cwd);
  assert.equal(r.agent, 'copilot');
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

test('camelCase events and fields map to the PascalCase canonical form', () => {
  const [p] = copilot.normalize({ sessionId: 's', cwd: '/w', prompt: 'x', hook_event_name: 'userPromptSubmitted' });
  assert.deepEqual([p.hook_event_name, p.session_id, p.prompt, p.cwd], ['UserPromptSubmit', 's', 'x', '/w']);
  const [b] = copilot.normalize({ sessionId: 's', cwd: '/w', hook_event_name: 'postToolUse', toolName: 'bash', toolArgs: { command: 'ls' }, toolResult: { resultType: 'success', textResultForLlm: 'x' } });
  assert.deepEqual([b.hook_event_name, b.tool_name, b.tool_input.command], ['PostToolUse', 'Bash', 'ls']);
  assert.equal(b.tool_response.stdout, 'x');
  // the hook name can also come from the registered event key via `event`
  const [s] = copilot.normalize({ sessionId: 's', cwd: '/w', event: 'agentStop' });
  assert.equal(s.hook_event_name, 'Stop');
  // toolArgs as a JSON string
  const [c] = copilot.normalize({ sessionId: 's', cwd: '/w', hook_event_name: 'postToolUse', toolName: 'bash', toolArgs: '{"command":"pwd"}' });
  assert.equal(c.tool_input.command, 'pwd');
});

test('tool names map to Claude names; already-Claude names and unknown pass through', () => {
  const t = (tool_name, tool_input = {}) => copilot.normalize({ session_id: 's', cwd: '/w', hook_event_name: 'PostToolUse', tool_name, tool_input })[0];
  assert.equal(t('bash').tool_name, 'Bash');
  assert.equal(t('powershell').tool_name, 'Bash');
  assert.equal(t('Bash').tool_name, 'Bash');
  const v = t('view', { path: '/w/a.js' });
  assert.deepEqual([v.tool_name, v.tool_input.file_path], ['Read', '/w/a.js']);
  assert.equal(t('Read', { file_path: '/w/a.js' }).tool_name, 'Read');
  assert.equal(t('grep').tool_name, 'Grep');
  assert.equal(t('web_fetch').tool_name, 'WebFetch');
  assert.equal(t('brand_new_tool').tool_name, 'brand_new_tool');
});

test('edit and create recover the before side (undo the edit, git HEAD, else unknown)', () => {
  const cwd = tempProject({ 'a.js': 'b\n', 'c.js': 'zzz\n' });
  const a = path.join(cwd, 'a.js'), c = path.join(cwd, 'c.js'), nw = path.join(cwd, 'n.js');
  const base = { session_id: 's-before', cwd, hook_event_name: 'PostToolUse' };
  const [pre, post] = copilot.normalize({ ...base, tool_name: 'edit', tool_input: { path: a, old_str: 'a', new_str: 'b' } });
  assert.deepEqual([pre.hook_event_name, post.hook_event_name], ['PreToolUse', 'PostToolUse']);
  assert.deepEqual(pre.stepwise_before, { [a]: 'a\n' });
  assert.equal(pre.tool_name, 'Edit');
  assert.equal(post.tool_name, 'Edit');
  assert.equal(pre.tool_use_id, post.tool_use_id);
  // new file: Write, before null
  fs.writeFileSync(nw, 'x\n');
  const [p2] = copilot.normalize({ ...base, tool_name: 'create', tool_input: { path: nw, file_text: 'x\n' } });
  assert.equal(p2.tool_name, 'Write');
  assert.deepEqual(p2.stepwise_before, { [nw]: null });
  // edit that can't be undone and no git: unknown
  const [p3] = copilot.normalize({ ...base, tool_name: 'edit', tool_input: { path: c, old_str: 'q', new_str: 'not-there' } });
  assert.deepEqual(p3.stepwise_before_unknown, [c]);
  assert.equal(p3.stepwise_before, undefined);
});

test('Claude-style names and file_path fields are accepted for edits', () => {
  const cwd = tempProject({ 'a.js': 'b\n' });
  const a = path.join(cwd, 'a.js');
  const out = copilot.normalize({ session_id: 's', cwd, hook_event_name: 'PostToolUse', tool_name: 'Edit', tool_input: { file_path: a, old_string: 'a', new_string: 'b' } });
  assert.deepEqual(out[0].stepwise_before, { [a]: 'a\n' });
});

test('postToolUseFailure shows as a failed tool', () => {
  const cwd = tempProject();
  const id = sid();
  send({ hook_event_name: 'UserPromptSubmit', session_id: id, cwd, prompt: 'p' });
  send({ hook_event_name: 'PostToolUseFailure', session_id: id, cwd, tool_name: 'bash', tool_input: { command: 'false' }, error: 'Command exited with status 1' });
  const r = lastRequest(store, cwd);
  assert.equal(r.timeline.at(-1).failed, true);
});

test('Notification passes through for waiting alerts', () => {
  const [e] = copilot.normalize({ hook_event_name: 'Notification', session_id: 's', cwd: '/w', message: 'needs you', notification_type: 'permission_prompt' });
  assert.deepEqual([e.hook_event_name, e.message, e.notification_type], ['Notification', 'needs you', 'permission_prompt']);
});

for (const reason of ['abort', 'error', 'timeout']) {
  test(`sessionEnd with reason ${reason} ends the request as interrupted without a test run`, () => {
    const cwd = tempProject({ '.stepwise.json': JSON.stringify({ testCommand: 'node -e 0', runTestsAfterEachRequest: true }), 'a.js': 'b\n' });
    const id = sid();
    send({ hook_event_name: 'UserPromptSubmit', session_id: id, cwd, prompt: 'p' });
    send({ hook_event_name: 'PostToolUse', session_id: id, cwd, tool_name: 'edit', tool_input: { path: path.join(cwd, 'a.js'), old_str: 'a', new_str: 'b' } });
    const [stop] = agents.normalizeEvent('copilot', { hook_event_name: 'SessionEnd', session_id: id, cwd, reason });
    assert.equal(stop.hook_event_name, 'Stop');
    assert.equal(stop.stepwise_interrupted, true);
    handleHook(stop, 'copilot');
    const r = lastRequest(store, cwd);
    assert.equal(r.status, 'interrupted');
    assert.equal(r.testRunId, null);
    assert.equal(store.getOrCreateProject(cwd).testRuns.length, 0);
  });
}

test('sessionEnd complete or user_exit adds nothing; a normal Stop is not interrupted', () => {
  for (const reason of ['complete', 'user_exit', undefined]) assert.deepEqual(copilot.normalize({ hook_event_name: 'SessionEnd', session_id: 's', cwd: '/w', reason }), []);
  const [s] = copilot.normalize({ hook_event_name: 'Stop', session_id: 's', cwd: '/w', stop_reason: 'end_turn' });
  assert.equal(s.stepwise_interrupted, undefined);
  assert.equal(s.last_assistant_message, '');
});

test('unknown event is dropped', () => {
  assert.deepEqual(agents.normalizeEvent('copilot', { ...events[1], hook_event_name: 'SomethingNew' }), []);
  // pre-tool and permission events are never registered, and are dropped if they arrive
  for (const ev of ['PreToolUse', 'preToolUse', 'PermissionRequest', 'permissionRequest']) {
    assert.deepEqual(agents.normalizeEvent('copilot', { ...events[1], hook_event_name: ev }), [], ev);
  }
});

test('malformed payloads degrade without throwing', () => {
  const base = { session_id: 's-bad', cwd: '/w' };
  const [b] = agents.normalizeEvent('copilot', { ...base, hook_event_name: 'PostToolUse' });
  assert.equal(b.tool_name, 'unknown');
  assert.deepEqual(b.tool_input, {});
  const [b2] = agents.normalizeEvent('copilot', { ...base, hook_event_name: 'PostToolUse', tool_name: 'bash', tool_input: null });
  assert.deepEqual(b2.tool_input, {});
  assert.doesNotThrow(() => agents.normalizeEvent('copilot', { ...base, hook_event_name: 'PostToolUse', tool_name: 'edit', tool_input: { path: 42, old_str: {}, new_str: null } }));
  assert.doesNotThrow(() => agents.normalizeEvent('copilot', { ...base, hook_event_name: 'PostToolUse', tool_name: 'create', tool_input: 'str' }));
  assert.doesNotThrow(() => agents.normalizeEvent('copilot', { ...base, hook_event_name: 'PostToolUse', tool_name: 'edit', tool_result: 7 }));
  assert.deepEqual(agents.normalizeEvent('copilot', { hook_event_name: null }), []);
  assert.deepEqual(agents.normalizeEvent('copilot', {}), []);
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
    const child = spawn(process.execPath, [file, 'copilot'], { stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.on('exit', (code) => resolve({ code, stdout }));
    child.stdin.end(stdin);
  });
}

test('forwarder prints nothing (no permission) and exits 0, even with garbage stdin', async () => {
  for (const stdin of [JSON.stringify({ hook_event_name: 'PostToolUse' }), '', 'not json']) {
    const r = await forward(stdin);
    assert.equal(r.code, 0);
    assert.equal(r.stdout, '');
  }
});

test('RESPONSES.copilot never answers with a permission', async () => {
  const { responseFor } = await import(pathToFileURL(TEMPLATE).href);
  const evs = ['sessionStart', 'userPromptSubmitted', 'preToolUse', 'PreToolUse', 'permissionRequest', 'postToolUse', 'agentStop', 'Stop', 'notification', 'SomethingNew'];
  for (const raw of [...evs.map((e) => JSON.stringify({ hook_event_name: e })), '', 'garbage', 'null']) {
    const out = responseFor('copilot', raw);
    assert.ok(!/permission|allow|approve/i.test(out), raw);
  }
});
