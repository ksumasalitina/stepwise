import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadServer, tempProject, replay, lastRequest } from './helpers.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { handleHook, store } = await loadServer();
const agents = await import(pathToFileURL(path.join(ROOT, 'server/agents/index.js')).href);
const codex = await import(pathToFileURL(path.join(ROOT, 'server/agents/codex.js')).href);
const events = JSON.parse(fs.readFileSync(path.join(ROOT, 'test/fixtures/codex/session.json'), 'utf8')).events;

test('codex is registered without idle close', () => {
  assert.ok(agents.AGENT_IDS.includes('codex'));
  assert.equal(agents.idleCloseMinutes('codex'), null);
});

test('patchPaths reads Update, Add and Delete headers', () => {
  const patch = '*** Begin Patch\n*** Update File: a.js\n@@\n-x\n+y\n*** Add File: b/c.js\n+z\n*** Delete File: d.txt\n*** End Patch';
  assert.deepEqual(codex.patchPaths(patch), ['a.js', 'b/c.js', 'd.txt']);
  assert.deepEqual(codex.patchPaths(null), []);
});

test('codex session replays through normalizeEvent and handleHook', () => {
  const cwd = tempProject({ 'src/a.js': 'a\n' });
  const a = path.join(cwd, 'src/a.js'), n = path.join(cwd, 'src/new.js');
  const sid = 'codex-1';
  events.forEach((raw, i) => {
    // simulate the patch landing between Pre and Post
    if (raw.hook_event_name === 'PostToolUse' && raw.tool_use_id === 'c2') fs.writeFileSync(a, 'b\n');
    if (raw.hook_event_name === 'PostToolUse' && raw.tool_use_id === 'c3') fs.writeFileSync(n, 'export const n = 1;\n');
    for (const ev of agents.normalizeEvent('codex', { ...raw, session_id: sid, cwd })) handleHook(ev, 'codex');
  });
  const r = lastRequest(store, cwd);
  assert.equal(r.agent, 'codex');
  assert.equal(r.prompt, 'add codes to src/a.js and create src/new.js');
  assert.deepEqual(r.timeline.map((t) => t.k), ['READ', 'EDIT', 'EDIT', 'RUN']);
  assert.equal(Object.keys(r.files).length, 2);
  assert.equal(r.files[a].change, 'Modified');
  assert.ok(r.files[a].add > 0 && r.files[a].del > 0);
  assert.equal(r.files[n].change, 'Added');
  assert.equal(r.status, 'done');
  assert.equal(r.summary, 'Done.');
  assert.deepEqual(r.decisions, ['Used b']);
});

test('shell mapping: array command, string response, non-read stays Bash', () => {
  const [e] = codex.normalize({ hook_event_name: 'PostToolUse', session_id: 's', cwd: '/x', tool_name: 'Bash', tool_input: { command: ['bash', '-lc', 'npm test'] }, tool_response: 'out' });
  assert.equal(e.tool_name, 'Bash');
  assert.equal(e.tool_input.command, 'npm test');
  assert.equal(e.tool_response.stdout, 'out');
});

test('PermissionRequest becomes a permission Notification', () => {
  const [e] = codex.normalize({ hook_event_name: 'PermissionRequest', session_id: 's', cwd: '/x', tool_name: 'Bash', tool_input: { command: 'rm -rf x', description: 'Delete x' } });
  assert.equal(e.hook_event_name, 'Notification');
  assert.equal(e.notification_type, 'permission');
  assert.match(e.message, /Delete x/);
});

test('unknown event is dropped', () => {
  assert.deepEqual(agents.normalizeEvent('codex', { ...events[1], hook_event_name: 'SomethingNew' }), []);
});

test('patchPaths includes Move to targets', () => {
  const patch = '*** Begin Patch\n*** Update File: old.js\n*** Move to: new.js\n@@\n-a\n+b\n*** End Patch';
  assert.deepEqual(codex.patchPaths(patch), ['old.js', 'new.js']);
});

function runPatch(files, patch, act) {
  const cwd = tempProject(files);
  const base = { cwd, session_id: `p-${Math.random()}`, tool_name: 'apply_patch', tool_use_id: 'x', tool_input: { command: patch } };
  const send = (ev) => { for (const e of agents.normalizeEvent('codex', { ...base, ...ev })) handleHook(e, 'codex'); };
  send({ hook_event_name: 'UserPromptSubmit', prompt: 'p', tool_name: undefined, tool_input: undefined });
  send({ hook_event_name: 'PreToolUse' });
  act(cwd);
  send({ hook_event_name: 'PostToolUse', tool_response: 'ok' });
  send({ hook_event_name: 'Stop', tool_name: undefined, tool_input: undefined });
  return { cwd, r: lastRequest(store, cwd) };
}

test('rename patch: old path Deleted, new path Added', () => {
  const patch = '*** Begin Patch\n*** Update File: old.js\n*** Move to: new.js\n*** End Patch';
  const { cwd, r } = runPatch({ 'old.js': 'a\n' }, patch, (d) => fs.renameSync(path.join(d, 'old.js'), path.join(d, 'new.js')));
  assert.equal(r.files[path.join(cwd, 'old.js')].change, 'Deleted');
  assert.equal(r.files[path.join(cwd, 'new.js')].change, 'Added');
});

test('delete patch: Pre snapshots content, change is Deleted', () => {
  const patch = '*** Begin Patch\n*** Delete File: gone.js\n*** End Patch';
  const { cwd, r } = runPatch({ 'gone.js': 'a\nb\n' }, patch, (d) => fs.rmSync(path.join(d, 'gone.js')));
  const f = r.files[path.join(cwd, 'gone.js')];
  assert.equal(f.change, 'Deleted');
  assert.equal(f.del, 2);
});

test('bash -lc array uses the inner command', () => {
  const [e] = codex.normalize({ hook_event_name: 'PreToolUse', session_id: 's', cwd: '/x', tool_name: 'Bash', tool_input: { command: ['bash', '-lc', 'npm test'] } });
  assert.equal(e.tool_input.command, 'npm test');
});
