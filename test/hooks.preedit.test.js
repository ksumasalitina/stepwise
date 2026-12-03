import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadServer, tempProject, lastRequest } from './helpers.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { handleHook, store } = await loadServer();
const hooks = await import(pathToFileURL(path.join(ROOT, 'server/hooks.js')).href);

const pre = (cwd, sid, id, file) => handleHook({ hook_event_name: 'PreToolUse', session_id: sid, cwd, tool_name: 'Edit', tool_use_id: id, tool_input: { file_path: path.join(cwd, file) } });

test('a request that ends drops its pending pre-edit snapshots (Stop)', () => {
  const cwd = tempProject({ 'a.js': 'x\n' });
  const base = hooks._preEditSize();
  handleHook({ hook_event_name: 'UserPromptSubmit', session_id: 'p1', cwd, prompt: 'go' });
  pre(cwd, 'p1', 'orphan-1', 'a.js');
  assert.equal(hooks._preEditSize(), base + 1);
  handleHook({ hook_event_name: 'Stop', session_id: 'p1', cwd });
  assert.equal(hooks._preEditSize(), base);
});

test('an interrupted close (idle sweep) drops them too', () => {
  const cwd = tempProject({ 'a.js': 'x\n' });
  const base = hooks._preEditSize();
  handleHook({ hook_event_name: 'UserPromptSubmit', session_id: 'p2', cwd, prompt: 'go' }, 'cline');
  pre(cwd, 'p2', 'orphan-2', 'a.js');
  assert.equal(hooks._preEditSize(), base + 1);
  const r = lastRequest(store, cwd);
  hooks.closeIdleRequests(r.lastEventAt + 10 * 60e3 + 1);
  assert.equal(r.status, 'interrupted');
  assert.equal(hooks._preEditSize(), base);
});

test('the pre-edit map is capped (oldest dropped first)', () => {
  const cwd = tempProject({ 'a.js': 'x\n' });
  handleHook({ hook_event_name: 'UserPromptSubmit', session_id: 'p3', cwd, prompt: 'go' });
  for (let i = 0; i < 600; i++) pre(cwd, 'p3', `many-${i}`, 'a.js');
  assert.ok(hooks._preEditSize() <= 200, `size ${hooks._preEditSize()}`);
});
