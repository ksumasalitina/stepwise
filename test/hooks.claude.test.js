import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadServer, tempProject, replay, lastRequest } from './helpers.js';

const { handleHook, store } = await loadServer();
const fixture = (n) => JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', n), 'utf8')).events;

test('claude basic session', () => {
  const cwd = tempProject({ 'src/a.js': 'a\n' });
  const abs = path.join(cwd, 'src/a.js');
  const events = fixture('claude/basic-session.json');
  // simulate the edit actually happening between Pre and Post
  const edit = events.findIndex((e) => e.hook_event_name === 'PostToolUse');
  replay(handleHook, events.slice(0, edit).map((e) => ({ ...e, session_id: 'claude-1' })), { cwd });
  fs.writeFileSync(abs, 'b\n');
  replay(handleHook, events.slice(edit).map((e) => ({ ...e, session_id: 'claude-1' })), { cwd });
  const r = lastRequest(store, cwd);
  assert.equal(r.prompt, 'step 2 add codes');
  assert.equal(r.step, 2);
  assert.equal(r.status, 'done');
  assert.deepEqual(r.timeline.map((t) => t.k), ['EDIT', 'RUN']);
  assert.equal(r.files[abs].change, 'Modified');
  assert.equal(r.files[abs].add, 1);
  assert.equal(r.summary, 'Did it.');
  assert.deepEqual(r.decisions, ['Used X']);
});

test('edit then delete in one request reports Deleted', () => {
  const cwd = tempProject({});
  const abs = path.join(cwd, 'new.txt');
  const base = { cwd, session_id: 'claude-2' };
  const input = { file_path: abs, content: 'hi\n' };
  handleHook({ ...base, hook_event_name: 'UserPromptSubmit', prompt: 'make file' });
  handleHook({ ...base, hook_event_name: 'PreToolUse', tool_name: 'Write', tool_use_id: 'w1', tool_input: input });
  fs.writeFileSync(abs, 'hi\n');
  handleHook({ ...base, hook_event_name: 'PostToolUse', tool_name: 'Write', tool_use_id: 'w1', tool_input: input, tool_response: {} });
  fs.rmSync(abs);
  assert.doesNotThrow(() => handleHook({ ...base, hook_event_name: 'Stop', last_assistant_message: 'done' }));
  assert.equal(lastRequest(store, cwd).files[abs].change, 'Deleted');
});
