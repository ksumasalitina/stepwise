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

const run = (project, opts = {}) => runSetup({ project, agents: ['cursor'], shared: false, port: 4317, force: false, uninstall: false, root: ROOT, ...opts });
const hooksFile = (d) => path.join(d, '.cursor', 'hooks.json');
const cmdDir = (d) => path.join(d, '.cursor', 'commands');
const ours = (s) => Object.values(s.hooks || {}).flat().filter((h) => /\.stepwise\/hook\.mjs cursor/.test(h.command));
const EVENTS = ['afterAgentResponse', 'afterFileEdit', 'afterMCPExecution', 'afterShellExecution', 'beforeSubmitPrompt', 'stop'];
const USER = { version: 1, hooks: { afterFileEdit: [{ command: './hooks/format.sh' }], stop: [] } };

test('cursor install twice keeps one entry per event and the foreign hook', async () => {
  const dir = tempProject({ '.cursor/hooks.json': JSON.stringify(USER, null, 2) + '\n' });
  await run(dir); await run(dir);
  const s = JSON.parse(fs.readFileSync(hooksFile(dir), 'utf8'));
  assert.equal(s.version, 1);
  assert.deepEqual(s.hooks.afterFileEdit[0], { command: './hooks/format.sh' });
  assert.deepEqual(Object.keys(s.hooks).sort(), EVENTS);
  assert.equal(ours(s).length, EVENTS.length);
  assert.ok(ours(s).every((h) => h.command === `${process.execPath} .stepwise/hook.mjs cursor`), 'absolute node path');
  assert.ok(fs.existsSync(path.join(dir, '.stepwise', 'hook.mjs')), 'forwarder installed');
});

test('fresh install writes version 1 and no permission hooks', async () => {
  const dir = tempProject();
  await run(dir);
  const s = JSON.parse(fs.readFileSync(hooksFile(dir), 'utf8'));
  assert.equal(s.version, 1);
  assert.equal(ours(s).length, EVENTS.length);
  for (const ev of ['beforeMCPExecution', 'beforeReadFile', 'beforeShellExecution']) assert.ok(!(ev in s.hooks), ev);
});

test('cursor uninstall removes only Stepwise entries', async () => {
  const text = JSON.stringify(USER, null, 2) + '\n';
  const dir = tempProject({ '.cursor/hooks.json': text });
  await run(dir);
  await run(dir, { uninstall: true });
  assert.equal(fs.readFileSync(hooksFile(dir), 'utf8'), text);
});

test('uninstall of a fresh install removes the files it created', async () => {
  const dir = tempProject();
  await run(dir);
  await run(dir, { uninstall: true });
  assert.equal(fs.existsSync(path.join(dir, '.cursor')), false);
});

test('cursor uninstall is a no-op without a config', async () => {
  const dir = tempProject();
  await run(dir, { uninstall: true });
  assert.equal(fs.existsSync(path.join(dir, '.cursor')), false);
});

test('commands land in .cursor/commands with the Cursor args token', async () => {
  const dir = tempProject();
  await run(dir);
  const step = fs.readFileSync(path.join(cmdDir(dir), 'step.md'), 'utf8');
  assert.match(step, /Implement step the text after the command of `PLAN\.md`/);
  assert.ok(!step.includes('{{ARGS}}') && !step.includes('$ARGUMENTS'));
  assert.ok(!step.startsWith('---'), 'no Claude frontmatter');
  for (const n of ['adr', 'interview', 'plan', 'progress', 'spec', 'step']) assert.ok(fs.existsSync(path.join(cmdDir(dir), `${n}.md`)), n);
});

test('uninstall removes our command files only', async () => {
  const dir = tempProject({ '.cursor/commands/mine.md': 'my command\n', '.cursor/commands/plan.md': 'my own plan\n' });
  await run(dir);
  assert.equal(fs.readFileSync(path.join(cmdDir(dir), 'plan.md'), 'utf8'), 'my own plan\n', 'kept existing');
  await run(dir, { uninstall: true });
  assert.deepEqual(fs.readdirSync(cmdDir(dir)).sort(), ['mine.md', 'plan.md']);
  assert.equal(fs.readFileSync(path.join(cmdDir(dir), 'plan.md'), 'utf8'), 'my own plan\n');
});

test('foreign entries with odd shapes survive install and uninstall byte-for-byte', async () => {
  const user = { version: 1, hooks: { stop: [], beforeReadFile: [{ command: 'x', timeout: 3 }, { notACommand: true }], custom: [{ command: 'k' }] }, z: 1 };
  const text = JSON.stringify(user, null, 2) + '\n';
  const dir = tempProject({ '.cursor/hooks.json': text });
  await run(dir);
  const s = JSON.parse(fs.readFileSync(hooksFile(dir), 'utf8'));
  assert.deepEqual(s.hooks.beforeReadFile.slice(0, 2), user.hooks.beforeReadFile);
  assert.deepEqual(s.hooks.custom, user.hooks.custom);
  await run(dir, { uninstall: true });
  assert.equal(fs.readFileSync(hooksFile(dir), 'utf8'), text);
});

test('unexpected shape throws a clear error and leaves the file unchanged', async () => {
  for (const bad of [{ version: 1, hooks: { stop: 'nope' } }, { version: 1, hooks: [] }]) {
    const text = JSON.stringify(bad) + '\n';
    const dir = tempProject({ '.cursor/hooks.json': text });
    await assert.rejects(run(dir), /Unexpected format in \.cursor\/hooks\.json; fix it and re-run\./);
    assert.equal(fs.readFileSync(hooksFile(dir), 'utf8'), text);
  }
});

test('a user hooks.json with empty hooks survives install and uninstall with its key order', async () => {
  const dir = tempProject({ '.cursor/hooks.json': '{"hooks":{},"version":1}\n' });
  await run(dir);
  const mid = JSON.parse(fs.readFileSync(hooksFile(dir), 'utf8'));
  assert.deepEqual(Object.keys(mid), ['hooks', 'version'], 'version not moved to the front');
  await run(dir, { uninstall: true });
  assert.ok(fs.existsSync(hooksFile(dir)), 'user file kept');
  const after = JSON.parse(fs.readFileSync(hooksFile(dir), 'utf8'));
  assert.deepEqual(after, { hooks: {}, version: 1 });
  assert.deepEqual(Object.keys(after), ['hooks', 'version']);
});

test('a user hooks.json with only version survives uninstall', async () => {
  const dir = tempProject({ '.cursor/hooks.json': '{"version":1}\n' });
  await run(dir);
  await run(dir, { uninstall: true });
  assert.deepEqual(JSON.parse(fs.readFileSync(hooksFile(dir), 'utf8')), { version: 1 });
});

test('a user hooks.json without version comes back without it', async () => {
  for (const text of ['{}\n', JSON.stringify({ hooks: { custom: [{ command: 'k' }] } }, null, 2) + '\n']) {
    const dir = tempProject({ '.cursor/hooks.json': text });
    await run(dir);
    assert.equal(JSON.parse(fs.readFileSync(hooksFile(dir), 'utf8')).version, 1);
    await run(dir, { uninstall: true });
    assert.equal(fs.readFileSync(hooksFile(dir), 'utf8'), text);
  }
});

test('without the install record, uninstall never deletes the file', async () => {
  const dir = tempProject();
  await run(dir);
  fs.rmSync(path.join(dir, '.stepwise', 'cursor-created.json'));
  await run(dir, { uninstall: true });
  assert.deepEqual(JSON.parse(fs.readFileSync(hooksFile(dir), 'utf8')), { version: 1, hooks: {} });
});

test('--shared keeps plain node; a later private install replaces it', async () => {
  const dir = tempProject();
  await run(dir, { shared: true });
  let s = JSON.parse(fs.readFileSync(hooksFile(dir), 'utf8'));
  assert.ok(ours(s).every((h) => h.command === 'node .stepwise/hook.mjs cursor'));
  await run(dir);
  s = JSON.parse(fs.readFileSync(hooksFile(dir), 'utf8'));
  assert.equal(ours(s).length, EVENTS.length);
  assert.ok(ours(s).every((h) => h.command.startsWith(process.execPath)));
});
