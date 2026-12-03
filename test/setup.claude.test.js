import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { tempProject } from './helpers.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.env.STEPWISE_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'stepwise-data-'));
const { runSetup } = await import(pathToFileURL(path.join(ROOT, 'scripts/setup/run.js')).href);
const { installForwarder, isStepwiseCommand } = await import(pathToFileURL(path.join(ROOT, 'scripts/setup/common.js')).href);

const fixture = (n) => fs.readFileSync(path.join(ROOT, 'test/fixtures/setup', n), 'utf8');
const read = (dir, rel) => fs.readFileSync(path.join(dir, rel), 'utf8');
const START = '<!-- stepwise:start -->';
const setup = (project, opts = {}) => runSetup({ project, agents: ['claude'], shared: false, port: 4317, force: false, uninstall: false, root: ROOT, ...opts });

function stepwiseHooks(settings) {
  const out = [];
  for (const groups of Object.values(settings.hooks || {})) {
    for (const g of groups) for (const h of g.hooks || []) {
      if ((h.type === 'http' && /\/hooks$/.test(h.url)) || isStepwiseCommand(h.command || '')) out.push(h);
    }
  }
  return out;
}

const cli = (args) => spawnSync(process.execPath, [path.join(ROOT, 'scripts/setup.js'), ...args], {
  encoding: 'utf8', env: { ...process.env, STEPWISE_DATA_DIR: process.env.STEPWISE_DATA_DIR }
});

test('claude settings.local.json is byte-identical to pre-refactor output', async () => {
  const dir = tempProject();
  await setup(dir);
  assert.equal(read(dir, '.claude/settings.local.json'), fixture('claude-fresh.settings.local.json'));
});

test('claude --shared --port writes settings.json like before', async () => {
  const dir = tempProject();
  await setup(dir, { shared: true, port: 5000 });
  assert.equal(read(dir, '.claude/settings.json'), fixture('claude-shared-5000.settings.json'));
  assert.equal(fs.existsSync(path.join(dir, '.claude/settings.local.json')), false);
});

test('install twice keeps foreign hooks and one AGENTS block', async () => {
  const dir = tempProject({ '.claude/settings.local.json': fixture('claude-user.before.json'), 'AGENTS.md': '# Ours\nkeep me\n' });
  await setup(dir);
  await setup(dir);
  const settingsText = read(dir, '.claude/settings.local.json');
  assert.equal(settingsText, fixture('claude-user.after.json'));
  const settings = JSON.parse(settingsText);
  assert.ok(settings.hooks.PostToolUse.some((g) => g.hooks.some((h) => h.command === 'echo user-hook')), 'user hook kept');
  assert.equal(stepwiseHooks(settings).length, 7);
  const agentsMd = read(dir, 'AGENTS.md');
  assert.ok(agentsMd.startsWith('# Ours\nkeep me\n'));
  assert.equal(agentsMd.split(START).length - 1, 1);
});

test('uninstall leaves user AGENTS.md text', async () => {
  const dir = tempProject({ '.claude/settings.local.json': fixture('claude-user.before.json'), 'AGENTS.md': '# Ours\nkeep me\n' });
  await setup(dir);
  installForwarder({ project: dir, port: 4317, shared: false, force: false, root: ROOT, log() {} });
  assert.ok(fs.existsSync(path.join(dir, '.stepwise/hook.mjs')));
  await setup(dir, { uninstall: true });
  assert.equal(read(dir, 'AGENTS.md'), '# Ours\nkeep me\n');
  assert.equal(fs.existsSync(path.join(dir, '.stepwise')), false);
  const settingsText = read(dir, '.claude/settings.local.json');
  assert.equal(stepwiseHooks(JSON.parse(settingsText)).length, 0);
  assert.equal(settingsText, fixture('claude-user.before.json'));
});

test('uninstall removes an AGENTS.md that only held our block', async () => {
  const dir = tempProject();
  await setup(dir);
  assert.ok(read(dir, 'AGENTS.md').startsWith(START));
  await setup(dir, { uninstall: true });
  assert.equal(fs.existsSync(path.join(dir, 'AGENTS.md')), false);
  assert.equal(read(dir, '.claude/settings.local.json'), '{}\n');
});

test('claude commands keep $ARGUMENTS', async () => {
  const dir = tempProject();
  await setup(dir);
  for (const f of ['adr', 'interview', 'plan', 'progress', 'spec', 'step']) {
    const text = read(dir, `.claude/commands/${f}.md`);
    assert.ok(text.includes('$ARGUMENTS'), f);
    assert.ok(!text.includes('{{ARGS}}'), f);
    assert.ok(text.startsWith('---\ndescription: '), `${f} keeps frontmatter`);
  }
});

test('claude-only setup adds no forwarder and no .gitignore line', async () => {
  const dir = tempProject();
  await setup(dir);
  assert.equal(fs.existsSync(path.join(dir, '.stepwise')), false);
  assert.equal(fs.existsSync(path.join(dir, '.gitignore')), false);
});

test('unparseable settings fails and leaves the file alone', async () => {
  const dir = tempProject({ '.claude/settings.local.json': '{ nope' });
  await assert.rejects(setup(dir), /Couldn't parse .*settings\.local\.json/);
  assert.equal(read(dir, '.claude/settings.local.json'), '{ nope');
});

test('cli keeps the claude console output', () => {
  const dir = tempProject();
  const r = cli([dir]);
  assert.equal(r.status, 0, r.stderr);
  const lines = r.stdout.split('\n');
  assert.equal(lines.filter((l) => /AGENTS\.md/.test(l)).length, 1);
  const expected = fixture('claude-fresh.stdout.txt').replace('$PROJECT', dir);
  assert.equal(lines.filter((l) => !/AGENTS\.md/.test(l)).join('\n'), expected);
});

test('unknown agent rejected', () => {
  const dir = tempProject();
  const r = cli([dir, '--agent', 'nope']);
  assert.equal(r.status, 1);
  assert.match(r.stderr + r.stdout, /claude/);
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('cli reports unparseable settings and exits 1', () => {
  const dir = tempProject({ '.claude/settings.local.json': '{ nope' });
  const r = cli([dir]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /Couldn't parse .*settings\.local\.json; fix it and re-run\./);
});

test('claude uninstall cleans settings.json and settings.local.json', async () => {
  const dir = tempProject();
  await setup(dir);
  await setup(dir, { shared: true });
  await setup(dir, { uninstall: true });
  assert.equal(stepwiseHooks(JSON.parse(read(dir, '.claude/settings.json'))).length, 0);
  assert.equal(stepwiseHooks(JSON.parse(read(dir, '.claude/settings.local.json'))).length, 0);
});

test('claude uninstall leaves a settings.json without Stepwise hooks byte-for-byte', async () => {
  const text = '{\n    "permissions": { "allow": ["Bash(ls)"] },\n    "hooks": { "Stop": [ { "hooks": [ { "type": "command", "command": "echo mine" } ] } ] }\n}';
  const dir = tempProject({ '.claude/settings.json': text });
  const lines = await setup(dir, { uninstall: true });
  assert.equal(read(dir, '.claude/settings.json'), text);
  assert.ok(!lines.some((l) => /Removed Stepwise hooks/.test(l)), lines.join('\n'));
});
