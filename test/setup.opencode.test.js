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

const run = (project, opts = {}) => runSetup({ project, agents: ['opencode'], shared: false, port: 4317, force: false, uninstall: false, root: ROOT, ...opts });
const plugin = (d) => path.join(d, '.opencode', 'plugins', 'stepwise.js');
const cmds = (d) => path.join(d, '.opencode', 'commands');
const NAMES = ['adr', 'interview', 'plan', 'progress', 'spec', 'step'];

test('opencode install copies the plugin with the port rewritten; twice is the same', async () => {
  const dir = tempProject();
  await run(dir, { port: 5123 }); await run(dir, { port: 5123 });
  const text = fs.readFileSync(plugin(dir), 'utf8');
  assert.ok(text.startsWith('// stepwise:plugin'));
  assert.ok(text.includes('const PORT = 5123; // stepwise:port\n'));
  assert.equal(text.match(/stepwise:port/g).length, 1);
  assert.ok(!fs.existsSync(path.join(dir, '.stepwise', 'hook.mjs')), 'no forwarder');
});

test('commands land in .opencode/commands with $ARGUMENTS and a marker', async () => {
  const dir = tempProject();
  await run(dir);
  assert.deepEqual(fs.readdirSync(cmds(dir)).sort(), NAMES.map((n) => `${n}.md`));
  const step = fs.readFileSync(path.join(cmds(dir), 'step.md'), 'utf8');
  assert.ok(step.includes('$ARGUMENTS') && !step.includes('{{ARGS}}'));
  assert.ok(step.includes('<!-- stepwise:command -->'));
});

test('uninstall removes the plugin and our commands only', async () => {
  const dir = tempProject({ '.opencode/commands/mine.md': 'mine\n', '.opencode/plugins/other.js': '// other\n', '.opencode/opencode.json': '{}\n' });
  await run(dir);
  await run(dir, { uninstall: true });
  assert.ok(!fs.existsSync(plugin(dir)));
  assert.deepEqual(fs.readdirSync(cmds(dir)), ['mine.md']);
  assert.ok(fs.existsSync(path.join(dir, '.opencode/plugins/other.js')));
  assert.equal(fs.readFileSync(path.join(dir, '.opencode/opencode.json'), 'utf8'), '{}\n');
});

test('uninstall leaves nothing behind in a fresh project', async () => {
  const dir = tempProject();
  await run(dir);
  await run(dir, { uninstall: true });
  assert.ok(!fs.existsSync(path.join(dir, '.opencode')));
});

test('a plugin file without our marker is never overwritten or deleted', async () => {
  const mine = '// my own plugin\nexport const X = async () => ({});\n';
  const dir = tempProject({ '.opencode/plugins/stepwise.js': mine, '.opencode/commands/plan.md': 'my plan\n' });
  const lines = await run(dir);
  assert.equal(fs.readFileSync(plugin(dir), 'utf8'), mine);
  assert.ok(lines.some((l) => /Skipped .*stepwise\.js/.test(l)));
  assert.equal(fs.readFileSync(path.join(cmds(dir), 'plan.md'), 'utf8'), 'my plan\n');
  await run(dir, { uninstall: true });
  assert.equal(fs.readFileSync(plugin(dir), 'utf8'), mine);
  assert.equal(fs.readFileSync(path.join(cmds(dir), 'plan.md'), 'utf8'), 'my plan\n');
});

test('uninstall also removes a marked plugin and commands from the legacy singular dirs', async () => {
  const dir = tempProject();
  await run(dir);
  fs.mkdirSync(path.join(dir, '.opencode/plugin'), { recursive: true });
  fs.renameSync(plugin(dir), path.join(dir, '.opencode/plugin/stepwise.js'));
  fs.renameSync(cmds(dir), path.join(dir, '.opencode/command'));
  await run(dir, { uninstall: true });
  assert.ok(!fs.existsSync(path.join(dir, '.opencode')));
});

test('uninstall is a no-op when nothing is installed', async () => {
  const dir = tempProject({ 'a.txt': 'x\n' });
  await assert.doesNotReject(run(dir, { uninstall: true }));
  assert.ok(!fs.existsSync(path.join(dir, '.opencode')));
});
