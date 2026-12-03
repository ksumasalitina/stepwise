import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { agentsOf, hasClaudeConfig, attentionView } from '../server/agentsView.js';

const reqs = [{ sessionId: 'a' }, { agent: 'codex', sessionId: 'b' }, { sessionId: 'c' }, { agent: 'codex', sessionId: 'd' }];

test('agentsOf is distinct, most recent first, defaults to claude', () => {
  assert.deepEqual(agentsOf(reqs), ['codex', 'claude']);
  assert.deepEqual(agentsOf([]), []);
});

test('hasClaudeConfig checks agents then .claude dir', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-'));
  assert.equal(hasClaudeConfig(d, ['codex']), false);
  assert.equal(hasClaudeConfig(d, ['codex', 'claude']), true);
  fs.mkdirSync(path.join(d, '.claude'));
  assert.equal(hasClaudeConfig(d, []), true);
});

test('hasClaudeConfig is false for a project only other agents used, even with a .claude folder', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-'));
  fs.mkdirSync(path.join(d, '.claude'));
  assert.equal(hasClaudeConfig(d, ['codex']), false);
  assert.equal(hasClaudeConfig(d, ['codex', 'claude']), true);
});

test('attentionView names the session owner', () => {
  assert.equal(attentionView(null, reqs), null);
  assert.equal(attentionView({ sessionId: 'b' }, reqs).agent, 'codex');
  assert.equal(attentionView({ sessionId: 'zz' }, reqs).agent, 'codex');
});
