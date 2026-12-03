import test from 'node:test';
import assert from 'node:assert/strict';
import { visibleView } from '../web/src/agents.js';

test('setup view falls back to activity without Claude config', () => {
  assert.equal(visibleView('setup', { hasClaudeConfig: false }), 'activity');
  assert.equal(visibleView('setup', null), 'activity');
  assert.equal(visibleView('setup', { hasClaudeConfig: true }), 'setup');
  assert.equal(visibleView('plan', { hasClaudeConfig: false }), 'plan');
});
