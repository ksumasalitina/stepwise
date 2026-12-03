import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { tempProject } from './helpers.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.env.STEPWISE_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'stepwise-data-'));
const { runSetup, loadAgent } = await import(pathToFileURL(path.join(ROOT, 'scripts/setup/run.js')).href);

const run = (project, opts = {}) => runSetup({ project, agents: ['grok'], shared: false, port: 4317, force: false, uninstall: false, root: ROOT, ...opts });
const hooksFile = (d) => path.join(d, '.grok', 'hooks', 'stepwise.json');
const cmd = (d, n) => path.join(d, '.grok', 'commands', `${n}.md`);
const read = (f) => fs.readFileSync(f, 'utf8');
const EVENTS = ['Notification', 'PostToolUse', 'PostToolUseFailure', 'PreToolUse', 'SessionStart', 'Stop', 'StopCancelled', 'UserPromptSubmit'];

test('install writes http hooks to .grok/hooks/stepwise.json', async () => {
  const dir = tempProject();
  await run(dir);
  const { hooks } = JSON.parse(read(hooksFile(dir)));
  assert.deepEqual(Object.keys(hooks).sort(), EVENTS);
  for (const groups of Object.values(hooks)) {
    for (const g of groups) assert.deepEqual(g.hooks, [{ type: 'http', url: 'http://127.0.0.1:4317/hooks?agent=grok', timeout: 5 }]);
  }
  assert.equal(hooks.PreToolUse[0].matcher, 'Edit|Write');
  assert.equal((await loadAgent('grok')).needsForwarder, false);
});

test('--port is used in the hook url', async () => {
  const dir = tempProject();
  await run(dir, { port: 5000 });
  assert.match(read(hooksFile(dir)), /http:\/\/127\.0\.0\.1:5000\/hooks\?agent=grok/);
});

test('install twice gives the same hooks file', async () => {
  const dir = tempProject();
  await run(dir);
  const first = read(hooksFile(dir));
  await run(dir);
  assert.equal(read(hooksFile(dir)), first);
});

test('commands use $ARGUMENTS and carry the marker; user files are kept', async () => {
  const dir = tempProject({ '.grok/commands/plan.md': 'my plan\n' });
  await run(dir);
  assert.equal(read(cmd(dir, 'plan')), 'my plan\n');
  assert.match(read(cmd(dir, 'interview')), /\$ARGUMENTS/);
  assert.match(read(cmd(dir, 'interview')), /<!-- stepwise:command -->/);
  await run(dir, { force: true });
  assert.match(read(cmd(dir, 'plan')), /<!-- stepwise:command -->/);
});

test('the hooks file is gitignored, except with --shared', async () => {
  const dir = tempProject();
  await run(dir); await run(dir);
  const lines = read(path.join(dir, '.gitignore')).split('\n');
  assert.equal(lines.filter((l) => l === '.grok/hooks/stepwise.json').length, 1);
  const shared = tempProject();
  await run(shared, { shared: true });
  const gi = path.join(shared, '.gitignore');
  assert.ok(!fs.existsSync(gi) || !read(gi).includes('.grok/hooks/stepwise.json'));
});

test('uninstall removes only Stepwise files', async () => {
  const dir = tempProject({ '.grok/hooks/mine.json': '{"hooks":{}}\n', '.grok/commands/mine.md': 'mine\n' });
  await run(dir);
  await run(dir, { uninstall: true });
  assert.ok(!fs.existsSync(hooksFile(dir)));
  assert.ok(!fs.existsSync(cmd(dir, 'plan')));
  assert.equal(read(path.join(dir, '.grok/hooks/mine.json')), '{"hooks":{}}\n');
  assert.equal(read(cmd(dir, 'mine')), 'mine\n');
});

test('uninstall removes an emptied .grok folder', async () => {
  const dir = tempProject();
  await run(dir);
  await run(dir, { uninstall: true });
  assert.ok(!fs.existsSync(path.join(dir, '.grok')));
});

test('uninstall leaves a stepwise.json that is not ours', async () => {
  const dir = tempProject({ '.grok/hooks/stepwise.json': '{"hooks":{"Stop":[]}}\n' });
  await run(dir, { uninstall: true });
  assert.equal(read(hooksFile(dir)), '{"hooks":{"Stop":[]}}\n');
});
