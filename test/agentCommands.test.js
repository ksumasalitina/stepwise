import test from 'node:test';
import assert from 'node:assert/strict';
import { commandFor, primaryAgentName, agentName } from '../web/src/agents.js';

test('slash-command agents get /name with the argument', () => {
  assert.equal(commandFor('claude', 'interview', '<feature>'), '/interview <feature>');
  assert.equal(commandFor('cursor', 'step', '2'), '/step 2');
  assert.equal(commandFor('gemini', 'plan'), '/plan');
  assert.equal(commandFor('opencode', 'adr', '<decision>'), '/adr <decision>');
  assert.equal(commandFor('windsurf', 'progress'), '/progress');
  assert.equal(commandFor('copilot', 'spec', '<feature>'), '/spec <feature>');
  assert.equal(commandFor('grok', 'step', '1'), '/step 1');
});

test('Grok CLI has a display name', () => {
  assert.equal(agentName('grok'), 'Grok CLI');
});

test('Cline workflows are called by file name', () => {
  assert.equal(commandFor('cline', 'plan'), '/plan.md');
  assert.equal(commandFor('cline', 'step', '1'), '/step.md 1');
});

test('Codex, basic mode and unknown agents get plain words', () => {
  assert.equal(commandFor('codex', 'interview', '<feature>'), 'interview me about <feature>');
  assert.equal(commandFor('codex', 'plan'), 'plan it');
  assert.equal(commandFor('codex', 'step', '3'), 'do step 3');
  assert.equal(commandFor('watch', 'spec', '<feature>'), 'write a spec for <feature>');
  assert.equal(commandFor(undefined, 'adr', '<decision>'), 'record the decision <decision>');
  assert.equal(commandFor('codex', 'progress'), 'update progress');
});

test('primaryAgentName skips basic mode and defaults to Claude Code', () => {
  assert.equal(primaryAgentName({ agents: ['watch', 'codex'] }), 'Codex');
  assert.equal(primaryAgentName({ agents: [] }), 'Claude Code');
  assert.equal(primaryAgentName({ agents: ['watch'] }), 'your agent');
});
