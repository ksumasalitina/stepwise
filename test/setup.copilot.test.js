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

const run = (project, opts = {}) => runSetup({ project, agents: ['copilot'], shared: false, port: 4317, force: false, uninstall: false, root: ROOT, ...opts });
const hooksFile = (d) => path.join(d, '.github', 'hooks', 'stepwise.json');
const promptDir = (d) => path.join(d, '.github', 'prompts');
const CMD = 'node .stepwise/hook.mjs copilot';
const EVENTS = ['PostToolUse', 'PostToolUseFailure', 'SessionEnd', 'Stop', 'UserPromptSubmit', 'notification'];
const read = (d) => JSON.parse(fs.readFileSync(hooksFile(d), 'utf8'));

test('copilot install writes our own hooks file; twice keeps one entry per event', async () => {
  const dir = tempProject();
  await run(dir); await run(dir);
  const s = read(dir);
  assert.equal(s.version, 1);
  assert.deepEqual(Object.keys(s.hooks).sort(), EVENTS);
  for (const ev of EVENTS) {
    assert.equal(s.hooks[ev].length, 1, ev);
    assert.equal(s.hooks[ev][0].type, 'command');
    assert.equal(s.hooks[ev][0].bash, CMD);
    assert.equal(s.hooks[ev][0].powershell, CMD);
    assert.equal(typeof s.hooks[ev][0].timeoutSec, 'number');
  }
  assert.ok(fs.existsSync(path.join(dir, '.stepwise', 'hook.mjs')), 'forwarder installed');
});

test('no permission-bearing hooks are registered', async () => {
  const dir = tempProject();
  await run(dir);
  const keys = Object.keys(read(dir).hooks).map((k) => k.toLowerCase());
  assert.ok(!keys.includes('pretooluse') && !keys.includes('permissionrequest'));
});

test('uninstall deletes our file and empty dirs', async () => {
  const dir = tempProject();
  await run(dir);
  await run(dir, { uninstall: true });
  assert.equal(fs.existsSync(path.join(dir, '.github')), false);
});

test('uninstall keeps a stepwise.json that is not ours, and other .github files', async () => {
  const text = JSON.stringify({ version: 1, hooks: { postToolUse: [{ type: 'command', bash: './mine.sh' }] } }) + '\n';
  const dir = tempProject({ '.github/hooks/stepwise.json': text, '.github/hooks/other.json': '{"version":1,"hooks":{}}\n', '.github/workflows/ci.yml': 'x\n' });
  await run(dir, { uninstall: true });
  assert.equal(fs.readFileSync(hooksFile(dir), 'utf8'), text);
  assert.ok(fs.existsSync(path.join(dir, '.github/workflows/ci.yml')));
  assert.ok(fs.existsSync(path.join(dir, '.github/hooks/other.json')));
});

test('a foreign entry in our file survives install and uninstall; only ours is removed', async () => {
  const user = { version: 1, hooks: { PostToolUse: [{ type: 'command', bash: './mine.sh' }], custom: [] } };
  const dir = tempProject({ '.github/hooks/stepwise.json': JSON.stringify(user, null, 2) + '\n' });
  await run(dir);
  assert.deepEqual(read(dir).hooks.PostToolUse[0], user.hooks.PostToolUse[0]);
  assert.equal(read(dir).hooks.PostToolUse.length, 2);
  await run(dir, { uninstall: true });
  assert.deepEqual(read(dir), user);
});

test('copilot uninstall is a no-op without a config', async () => {
  const dir = tempProject();
  await run(dir, { uninstall: true });
  assert.equal(fs.existsSync(path.join(dir, '.github')), false);
});

test('unexpected shape throws a clear error and leaves the file unchanged', async () => {
  for (const bad of [{ version: 1, hooks: { Stop: 'nope' } }, { version: 1, hooks: [] }, []]) {
    const text = JSON.stringify(bad) + '\n';
    const dir = tempProject({ '.github/hooks/stepwise.json': text });
    await assert.rejects(run(dir), /Unexpected format in \.github\/hooks\/stepwise\.json; fix it and re-run\./);
    assert.equal(fs.readFileSync(hooksFile(dir), 'utf8'), text);
  }
});

test('commands land in .github/prompts as .prompt.md with the Copilot args token', async () => {
  const dir = tempProject();
  await run(dir);
  const step = fs.readFileSync(path.join(promptDir(dir), 'step.prompt.md'), 'utf8');
  assert.match(step, /^---\ndescription: Implement one step of PLAN\.md\nagent: agent\n---\n/);
  assert.match(step, /Implement step the text after the command of `PLAN\.md`/);
  assert.ok(!step.includes('{{ARGS}}') && !step.includes('$ARGUMENTS') && !step.includes('argument-hint: <'));
  for (const n of ['adr', 'interview', 'plan', 'progress', 'spec', 'step']) assert.ok(fs.existsSync(path.join(promptDir(dir), `${n}.prompt.md`)), n);
});

test('uninstall removes our prompt files only', async () => {
  const dir = tempProject({ '.github/prompts/mine.prompt.md': 'mine\n', '.github/prompts/plan.prompt.md': 'my own plan\n' });
  await run(dir);
  assert.equal(fs.readFileSync(path.join(promptDir(dir), 'plan.prompt.md'), 'utf8'), 'my own plan\n');
  await run(dir, { uninstall: true });
  assert.deepEqual(fs.readdirSync(promptDir(dir)).sort(), ['mine.prompt.md', 'plan.prompt.md']);
  assert.equal(fs.readFileSync(path.join(promptDir(dir), 'plan.prompt.md'), 'utf8'), 'my own plan\n');
});
