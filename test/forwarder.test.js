import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TEMPLATE = path.join(ROOT, 'templates/hook/stepwise-hook.mjs');

function copyWithPort(port) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stepwise-fwd-'));
  const src = fs.readFileSync(TEMPLATE, 'utf8');
  const out = src.replace(/^const PORT = \d+; \/\/ stepwise:port$/m, `const PORT = ${port}; // stepwise:port`);
  assert.ok(src.includes('const PORT = 4317; // stepwise:port\n'), 'port line present');
  const file = path.join(dir, 'hook.mjs');
  fs.writeFileSync(file, out);
  return { dir, file };
}

function run(file, agent, stdin, env = {}) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const child = spawn(process.execPath, [file, agent], { env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('exit', (code) => resolve({ code, stdout, stderr, ms: Date.now() - t0 }));
    child.stdin.end(stdin);
  });
}

function closedPort() {
  return new Promise((resolve) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });
}

test('forwards body and agent', async () => {
  let got;
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => { got = { url: req.url, method: req.method, body: Buffer.concat(chunks).toString() }; res.end('{}'); });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const { file } = copyWithPort(server.address().port);
    const body = JSON.stringify({ hook_event_name: 'beforeSubmitPrompt', prompt: 'héllo' });
    const r = await run(file, 'cursor', body);
    assert.equal(r.code, 0);
    assert.equal(got.method, 'POST');
    assert.equal(got.url, '/hooks?agent=cursor');
    assert.equal(got.body, body);
  } finally {
    server.close();
  }
});

test('forwarder exits 0 fast when server is down', async () => {
  const { file } = copyWithPort(await closedPort());
  const r = await run(file, 'gemini', '{"a":1}');
  assert.equal(r.code, 0);
  assert.ok(r.ms < 2500, `took ${r.ms}ms`);
  assert.equal(r.stdout, '');
});

test('forwarder gives up on a hanging server', async () => {
  const server = http.createServer(() => {});
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const { file } = copyWithPort(server.address().port);
    const r = await run(file, 'gemini', '{"a":1}');
    assert.equal(r.code, 0);
    assert.ok(r.ms < 3500, `took ${r.ms}ms`);
    assert.equal(r.stdout, '');
  } finally {
    server.closeAllConnections?.();
    server.close();
  }
});

test('empty stdin exits 0 without posting', async () => {
  let hits = 0;
  const server = http.createServer((req, res) => { hits++; res.end(); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const { file } = copyWithPort(server.address().port);
    const r = await run(file, 'codex', '');
    assert.equal(r.code, 0);
    assert.equal(r.stdout, '');
    assert.equal(hits, 0);
  } finally {
    server.close();
  }
});

test('capture writes file', async () => {
  const capture = fs.mkdtempSync(path.join(os.tmpdir(), 'stepwise-cap-'));
  const { file } = copyWithPort(await closedPort());
  const body = '{"hook_event_name":"x"}';
  const r = await run(file, 'windsurf', body, { STEPWISE_CAPTURE_DIR: capture });
  assert.equal(r.code, 0);
  const files = fs.readdirSync(capture);
  assert.equal(files.length, 1);
  assert.match(files[0], /^windsurf-\d+-\d+-[0-9a-f]+\.json$/);
  assert.equal(fs.readFileSync(path.join(capture, files[0]), 'utf8'), body);
});

test('responseFor defaults to empty string', async () => {
  const mod = await import(pathToFileURL(TEMPLATE).href);
  for (const a of ['codex', 'copilot', 'gemini', 'windsurf', 'cline', 'unknown']) {
    assert.equal(mod.responseFor(a, '{}'), '');
  }
});

test('open stdin never blocks the agent', async () => {
  const { file } = copyWithPort(await closedPort());
  const t0 = Date.now();
  const child = spawn(process.execPath, [file, 'gemini'], { stdio: ['pipe', 'pipe', 'pipe'] });
  let stdout = '';
  child.stdout.on('data', (d) => (stdout += d));
  const code = await new Promise((resolve) => child.on('exit', resolve));
  const ms = Date.now() - t0;
  child.stdin.destroy();
  assert.equal(code, 0);
  assert.ok(ms < 3500, `took ${ms}ms`);
  assert.equal(stdout, '');
});

test('capture filenames do not collide and agent is sanitized', async () => {
  const capture = fs.mkdtempSync(path.join(os.tmpdir(), 'stepwise-cap-'));
  const { file } = copyWithPort(await closedPort());
  await Promise.all([1, 2, 3, 4].map((i) => run(file, '../evil/x', `{"i":${i}}`, { STEPWISE_CAPTURE_DIR: capture })));
  const files = fs.readdirSync(capture);
  assert.equal(files.length, 4);
  for (const f of files) assert.match(f, /^[\w.-]+$/);
});

test('large response is flushed intact through a pipe', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stepwise-fwd-'));
  const src = fs.readFileSync(TEMPLATE, 'utf8').replace('const RESPONSES = {};', "const RESPONSES = { big: () => 'x'.repeat(300000) };").replace(/^const PORT = \d+;/m, `const PORT = ${await closedPort()};`);
  const file = path.join(dir, 'hook.mjs');
  fs.writeFileSync(file, src);
  const r = await run(file, 'big', '{"a":1}');
  assert.equal(r.code, 0);
  assert.equal(r.stdout.length, 300000);
});

test('the response is written at most once when the deadline and the normal end race', async () => {
  const mod = await import(pathToFileURL(TEMPLATE).href);
  const raw = JSON.stringify({ hook_event_name: 'beforeSubmitPrompt' });
  for (const order of [['deadline', 'finish'], ['finish', 'deadline'], ['finish', 'finish']]) {
    const writes = [], exits = [];
    const f = mod.createFinisher('cursor', () => raw, {
      writeSync: (s) => writes.push(s),
      write: (s, cb) => { writes.push(s); cb(); },
      exit: (code) => exits.push(code)
    });
    for (const step of order) f[step]();
    assert.deepEqual(writes, ['{"continue":true}'], order.join(','));
    assert.ok(exits.length >= 1 && exits.every((c) => c === 0), order.join(','));
  }
});
