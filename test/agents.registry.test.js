import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadServer, tempProject, replay, lastRequest } from './helpers.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { handleHook, store } = await loadServer();
const agents = await import(pathToFileURL(path.join(ROOT, 'server/agents/index.js')).href);
const hooks = await import(pathToFileURL(path.join(ROOT, 'server/hooks.js')).href);
const fixture = (n) => JSON.parse(fs.readFileSync(path.join(ROOT, 'test/fixtures', n), 'utf8')).events;

test('claude passthrough', () => {
  const x = { hook_event_name: 'Stop', session_id: 's', cwd: '/x' };
  assert.deepEqual(agents.normalizeEvent('claude', x), [x]);
  assert.ok(agents.AGENT_IDS.includes('claude'));
  assert.ok(!agents.AGENT_IDS.includes('watch'));
  assert.equal(agents.idleCloseMinutes('claude'), null);
});

test('request records agent', () => {
  const cwd = tempProject({ 'src/a.js': 'a\n' });
  replay(handleHook, fixture('claude/basic-session.json'), { cwd, agent: 'codex' });
  assert.equal(lastRequest(store, cwd).agent, 'codex');
});

test('request without agent defaults to claude', () => {
  const cwd = tempProject({});
  handleHook({ cwd, session_id: 'def-1', hook_event_name: 'UserPromptSubmit', prompt: 'hi' });
  assert.equal(lastRequest(store, cwd).agent, 'claude');
});

function post(port, urlPath, body) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: urlPath, method: 'POST' }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
    req.on('error', reject);
    req.end(body);
  });
}

test('unknown agent and garbage payload are ignored', async () => {
  assert.deepEqual(agents.normalizeEvent('nope', {}), []);
  assert.deepEqual(agents.normalizeEvent('claude', null), []);
  assert.deepEqual(agents.normalizeEvent('claude', 'str'), []);
  assert.deepEqual(agents.normalizeEvent('claude', [1]), []);

  const port = await new Promise((resolve) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stepwise-http-'));
  const child = spawn(process.execPath, [path.join(ROOT, 'server/index.js')], { env: { ...process.env, STEPWISE_PORT: String(port), STEPWISE_DATA_DIR: dataDir }, stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('server did not start')), 10000);
      child.stdout.on('data', (d) => { if (String(d).includes('Stepwise server on')) { clearTimeout(t); resolve(); } });
      child.on('exit', () => reject(new Error('server exited')));
    });
    assert.equal(await post(port, '/hooks', '{not json'), 200);
    assert.equal(await post(port, '/hooks?agent=nope', JSON.stringify({ hook_event_name: 'Stop', session_id: 'x', cwd: '/tmp' })), 200);
    assert.equal(await post(port, '/hooks?agent=claude', 'null'), 200);
  } finally {
    const exited = new Promise((resolve) => (child.exitCode !== null || child.signalCode ? resolve() : child.once('exit', resolve)));
    child.kill();
    await exited;
  }
});

test('multi-file edit', () => {
  const cwd = tempProject({ 'a.txt': 'a\n', 'b.txt': 'b\n' });
  const a = path.join(cwd, 'a.txt'), b = path.join(cwd, 'b.txt');
  const base = { cwd, session_id: 'multi-1' };
  const input = { file_paths: [a, b] };
  handleHook({ ...base, hook_event_name: 'UserPromptSubmit', prompt: 'edit two' });
  handleHook({ ...base, hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_use_id: 'm1', tool_input: input });
  fs.writeFileSync(a, 'a2\n'); fs.writeFileSync(b, 'b2\n');
  handleHook({ ...base, hook_event_name: 'PostToolUse', tool_name: 'Edit', tool_use_id: 'm1', tool_input: input, tool_response: {} });
  const r = lastRequest(store, cwd);
  assert.equal(Object.keys(r.files).length, 2);
  assert.equal(r.files[a].add, 1);
  assert.equal(r.files[b].del, 1);
});

test('supplied before content', () => {
  const cwd = tempProject({ 'f.txt': 'new\n' });
  const abs = path.join(cwd, 'f.txt');
  const base = { cwd, session_id: 'before-1' };
  handleHook({ ...base, hook_event_name: 'UserPromptSubmit', prompt: 'x' });
  handleHook({ ...base, hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: { file_path: abs }, stepwise_before: { [abs]: 'old\n' } });
  handleHook({ ...base, hook_event_name: 'Stop' });
  const f = lastRequest(store, cwd).files[abs];
  assert.equal(f.del, 1);
  assert.equal(f.add, 1);
});

test('unknown before', () => {
  const cwd = tempProject({ 'f.txt': 'new\n' });
  const abs = path.join(cwd, 'f.txt');
  const base = { cwd, session_id: 'before-2' };
  handleHook({ ...base, hook_event_name: 'UserPromptSubmit', prompt: 'x' });
  handleHook({ ...base, hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: { file_path: abs }, stepwise_before_unknown: [abs] });
  handleHook({ ...base, hook_event_name: 'Stop' });
  const f = lastRequest(store, cwd).files[abs];
  assert.equal(f.note, 'Before unknown');
  assert.equal(f.lines.length, 0);
});

test('idle close', () => {
  agents.registerAdapter('idle-test', { normalize: (raw) => [raw], idleCloseMinutes: 10 });
  assert.equal(agents.idleCloseMinutes('idle-test'), 10);
  const cwd = tempProject({});
  handleHook({ cwd, session_id: 'idle-1', hook_event_name: 'UserPromptSubmit', prompt: 'a' }, 'idle-test');
  const r = lastRequest(store, cwd);
  assert.equal(r.status, 'running');
  hooks.closeIdleRequests(r.lastEventAt + 10 * 60e3);
  assert.equal(r.status, 'running');
  hooks.closeIdleRequests(r.lastEventAt + 10 * 60e3 + 1);
  assert.equal(r.status, 'interrupted');

  const cwd2 = tempProject({});
  handleHook({ cwd: cwd2, session_id: 'idle-2', hook_event_name: 'UserPromptSubmit', prompt: 'a' });
  const c = lastRequest(store, cwd2);
  hooks.closeIdleRequests(c.lastEventAt + 24 * 3600e3);
  assert.equal(c.status, 'running');
});

test('idle sweep survives a request that fails to close', () => {
  agents.registerAdapter('idle-test', { normalize: (raw) => [raw], idleCloseMinutes: 10 });
  const cwd = tempProject({});
  handleHook({ cwd, session_id: 'idle-bad', hook_event_name: 'UserPromptSubmit', prompt: 'a' }, 'idle-test');
  const bad = lastRequest(store, cwd);
  bad.files = { x: { get abs() { throw new Error('boom'); } } };
  const cwd2 = tempProject({});
  handleHook({ cwd: cwd2, session_id: 'idle-good', hook_event_name: 'UserPromptSubmit', prompt: 'b' }, 'idle-test');
  const good = lastRequest(store, cwd2);
  const t = Math.max(bad.lastEventAt, good.lastEventAt) + 10 * 60e3 + 1;
  assert.doesNotThrow(() => hooks.closeIdleRequests(t));
  assert.equal(good.status, 'interrupted');
  bad.files = {}; bad.status = 'interrupted';
});

test('supplied null before on an existing file is Added', () => {
  const cwd = tempProject({ 'f.txt': 'new\n' });
  const abs = path.join(cwd, 'f.txt');
  const base = { cwd, session_id: 'before-3' };
  handleHook({ ...base, hook_event_name: 'UserPromptSubmit', prompt: 'x' });
  handleHook({ ...base, hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: { file_path: abs }, stepwise_before: { [abs]: null } });
  handleHook({ ...base, hook_event_name: 'Stop' });
  const f = lastRequest(store, cwd).files[abs];
  assert.equal(f.change, 'Added');
  assert.equal(f.add, 1);
});

test('supplied binary before text is binary', () => {
  const cwd = tempProject({ 'f.txt': 'new\n' });
  const abs = path.join(cwd, 'f.txt');
  const base = { cwd, session_id: 'before-4' };
  handleHook({ ...base, hook_event_name: 'UserPromptSubmit', prompt: 'x' });
  handleHook({ ...base, hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: { file_path: abs }, stepwise_before: { [abs]: 'a\0b' } });
  handleHook({ ...base, hook_event_name: 'Stop' });
  const f = lastRequest(store, cwd).files[abs];
  assert.match(f.note, /Binary/);
  assert.equal(f.lines.length, 0);
});

test('unknown before keeps disk existence', () => {
  const cwd = tempProject({});
  const abs = path.join(cwd, 'gone.txt');
  const base = { cwd, session_id: 'before-5' };
  handleHook({ ...base, hook_event_name: 'UserPromptSubmit', prompt: 'x' });
  handleHook({ ...base, hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: { file_path: abs }, stepwise_before_unknown: [abs] });
  fs.writeFileSync(abs, 'n\n');
  handleHook({ ...base, hook_event_name: 'Stop' });
  const f = lastRequest(store, cwd).files[abs];
  assert.equal(f.change, 'Added');
  assert.equal(f.note, 'Before unknown');
});
