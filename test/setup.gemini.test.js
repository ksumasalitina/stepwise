import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { tempProject } from './helpers.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.env.STEPWISE_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'stepwise-data-'));
const { runSetup } = await import(pathToFileURL(path.join(ROOT, 'scripts/setup/run.js')).href);

const run = (project, opts = {}) => runSetup({ project, agents: ['gemini'], shared: false, port: 4317, force: false, uninstall: false, root: ROOT, ...opts });
const settingsFile = (d) => path.join(d, '.gemini', 'settings.json');
const cmdDir = (d) => path.join(d, '.gemini', 'commands');
const CMD = 'node .stepwise/hook.mjs gemini';
const EVENTS = ['AfterAgent', 'AfterTool', 'BeforeAgent', 'Notification', 'SessionStart'];
const read = (d) => JSON.parse(fs.readFileSync(settingsFile(d), 'utf8'));
const ours = (g) => g.hooks.filter((h) => h.command === CMD);

test('gemini install merges hook groups into settings.json; twice keeps one entry per event', async () => {
  const dir = tempProject();
  await run(dir); await run(dir);
  const s = read(dir);
  assert.deepEqual(Object.keys(s.hooks).sort(), EVENTS);
  for (const ev of EVENTS) {
    assert.equal(s.hooks[ev].length, 1, ev);
    assert.deepEqual(s.hooks[ev][0].hooks, [{ name: 'stepwise', type: 'command', command: CMD, timeout: 5000 }]);
  }
  assert.equal(s.hooks.AfterTool[0].matcher, '*');
  assert.ok(fs.existsSync(path.join(dir, '.stepwise', 'hook.mjs')), 'forwarder installed');
});

test('BeforeTool (a permission-capable hook) is never registered; no flags are written', async () => {
  const dir = tempProject();
  await run(dir);
  const s = read(dir);
  assert.ok(!Object.keys(s.hooks).some((k) => /^beforetool/i.test(k)));
  assert.deepEqual(Object.keys(s), ['hooks']);
});

test('user settings keep every other key and the key order; foreign groups survive', async () => {
  const user = { theme: 'dark', hooks: { AfterTool: [{ matcher: 'x', hooks: [{ type: 'command', command: './mine.sh' }] }, { hooks: [] }], Custom: [] }, mcpServers: { a: { command: 'b' } } };
  const text = JSON.stringify(user, null, 2) + '\n';
  const dir = tempProject({ '.gemini/settings.json': text });
  await run(dir);
  const s = read(dir);
  assert.deepEqual(Object.keys(s), ['theme', 'hooks', 'mcpServers']);
  assert.deepEqual(s.hooks.AfterTool.slice(0, 2), user.hooks.AfterTool);
  assert.equal(s.hooks.AfterTool.length, 3);
  assert.deepEqual(s.hooks.Custom, []);
  await run(dir, { uninstall: true });
  assert.equal(fs.readFileSync(settingsFile(dir), 'utf8'), text);
});

test('uninstall of a settings file we created removes it and empty dirs', async () => {
  const dir = tempProject();
  await run(dir);
  await run(dir, { uninstall: true });
  assert.equal(fs.existsSync(path.join(dir, '.gemini')), false);
});

test('uninstall keeps a settings.json that has no hooks key we added (user created it)', async () => {
  const text = JSON.stringify({ theme: 'dark' }) + '\n';
  const dir = tempProject({ '.gemini/settings.json': text });
  await run(dir);
  await run(dir, { uninstall: true });
  assert.equal(fs.readFileSync(settingsFile(dir), 'utf8'), JSON.stringify({ theme: 'dark' }, null, 2) + '\n');
  assert.ok(!('hooks' in read(dir)));
});

test('a mixed group (ours + foreign hook) keeps the foreign hook on uninstall', async () => {
  const user = { hooks: { AfterTool: [{ matcher: '*', hooks: [{ type: 'command', command: './mine.sh' }, { name: 'stepwise', type: 'command', command: CMD }] }] } };
  const dir = tempProject({ '.gemini/settings.json': JSON.stringify(user) + '\n' });
  await run(dir, { uninstall: true });
  assert.deepEqual(read(dir), { hooks: { AfterTool: [{ matcher: '*', hooks: [{ type: 'command', command: './mine.sh' }] }] } });
});

test('gemini uninstall is a no-op without a config', async () => {
  const dir = tempProject();
  await run(dir, { uninstall: true });
  assert.equal(fs.existsSync(path.join(dir, '.gemini')), false);
});

test('unexpected shape throws a clear error and leaves the file unchanged', async () => {
  for (const bad of [{ hooks: { Stop: 'nope' } }, { hooks: [] }, [], { hooks: { AfterTool: [{ hooks: 'x' }] } }]) {
    const text = JSON.stringify(bad) + '\n';
    const dir = tempProject({ '.gemini/settings.json': text });
    await assert.rejects(run(dir), /Unexpected format in \.gemini\/settings\.json; fix it and re-run\./);
    assert.equal(fs.readFileSync(settingsFile(dir), 'utf8'), text);
  }
});

test('commands land in .gemini/commands as TOML with {{args}}', async () => {
  const dir = tempProject();
  await run(dir);
  const step = fs.readFileSync(path.join(cmdDir(dir), 'step.toml'), 'utf8');
  assert.match(step, /^description = "Implement one step of PLAN\.md"\nprompt = """\n/);
  assert.match(step, /Implement step \{\{args\}\} of `PLAN\.md`/);
  assert.ok(!step.includes('{{ARGS}}') && !step.includes('argument-hint'));
  for (const n of ['adr', 'interview', 'plan', 'progress', 'spec', 'step']) assert.ok(fs.existsSync(path.join(cmdDir(dir), `${n}.toml`)), n);
});

test('uninstall removes our command files only', async () => {
  const dir = tempProject({ '.gemini/commands/mine.toml': 'prompt = "x"\n', '.gemini/commands/plan.toml': 'prompt = "my plan"\n' });
  await run(dir);
  assert.equal(fs.readFileSync(path.join(cmdDir(dir), 'plan.toml'), 'utf8'), 'prompt = "my plan"\n');
  await run(dir, { uninstall: true });
  assert.deepEqual(fs.readdirSync(cmdDir(dir)).sort(), ['mine.toml', 'plan.toml']);
});
