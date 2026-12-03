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

const run = (project, opts = {}) => runSetup({ project, agents: ['windsurf'], shared: false, port: 4317, force: false, uninstall: false, root: ROOT, ...opts });
const hooksFile = (d) => path.join(d, '.windsurf', 'hooks.json');
const wfDir = (d) => path.join(d, '.windsurf', 'workflows');
const ours = (s) => Object.values(s.hooks || {}).flat().filter((h) => /\.stepwise\/hook\.mjs windsurf/.test(h.command));
const EVENTS = ['post_cascade_response', 'post_mcp_tool_use', 'post_read_code', 'post_run_command', 'post_write_code', 'pre_user_prompt', 'pre_write_code'];
const USER = { hooks: { post_write_code: [{ command: './fmt.sh', show_output: true }], pre_run_command: [] } };

test('windsurf install twice keeps one entry per event and the foreign hook', async () => {
  const dir = tempProject({ '.windsurf/hooks.json': JSON.stringify(USER, null, 2) + '\n' });
  await run(dir); await run(dir);
  const s = JSON.parse(fs.readFileSync(hooksFile(dir), 'utf8'));
  assert.deepEqual(s.hooks.post_write_code[0], { command: './fmt.sh', show_output: true });
  assert.deepEqual(s.hooks.pre_run_command, []);
  assert.equal(ours(s).length, EVENTS.length);
  assert.ok(ours(s).every((h) => h.command === 'node .stepwise/hook.mjs windsurf' && !('show_output' in h)));
  assert.ok(fs.existsSync(path.join(dir, '.stepwise', 'hook.mjs')), 'forwarder installed');
});

test('fresh install registers no blocking pre hook except prompt and write snapshots', async () => {
  const dir = tempProject();
  await run(dir);
  const s = JSON.parse(fs.readFileSync(hooksFile(dir), 'utf8'));
  assert.deepEqual(Object.keys(s.hooks).sort(), EVENTS);
  for (const ev of ['pre_read_code', 'pre_run_command', 'pre_mcp_tool_use', 'post_cascade_response_with_transcript']) assert.ok(!(ev in s.hooks), ev);
});

test('windsurf uninstall removes only Stepwise entries', async () => {
  const text = JSON.stringify(USER, null, 2) + '\n';
  const dir = tempProject({ '.windsurf/hooks.json': text });
  await run(dir);
  await run(dir, { uninstall: true });
  assert.equal(fs.readFileSync(hooksFile(dir), 'utf8'), text);
});

test('uninstall of a fresh install removes the files it created', async () => {
  const dir = tempProject();
  await run(dir);
  await run(dir, { uninstall: true });
  assert.equal(fs.existsSync(path.join(dir, '.windsurf')), false);
});

test('windsurf uninstall is a no-op without a config', async () => {
  const dir = tempProject();
  await run(dir, { uninstall: true });
  assert.equal(fs.existsSync(path.join(dir, '.windsurf')), false);
});

test('workflows land in .windsurf/workflows with the args wording and a description', async () => {
  const dir = tempProject();
  await run(dir);
  const step = fs.readFileSync(path.join(wfDir(dir), 'step.md'), 'utf8');
  assert.match(step, /^---\ndescription: Implement one step of PLAN\.md\n---\n/);
  assert.ok(!step.includes('argument-hint'));
  assert.match(step, /Implement step the text after the command of `PLAN\.md`/);
  assert.ok(!step.includes('{{ARGS}}') && !step.includes('$ARGUMENTS'));
  assert.ok(step.length < 12000);
  for (const n of ['adr', 'interview', 'plan', 'progress', 'spec', 'step']) assert.ok(fs.existsSync(path.join(wfDir(dir), `${n}.md`)), n);
});

test('uninstall removes our workflow files only', async () => {
  const dir = tempProject({ '.windsurf/workflows/mine.md': 'my workflow\n', '.windsurf/workflows/plan.md': 'my own plan\n' });
  await run(dir);
  assert.equal(fs.readFileSync(path.join(wfDir(dir), 'plan.md'), 'utf8'), 'my own plan\n', 'kept existing');
  await run(dir, { uninstall: true });
  assert.deepEqual(fs.readdirSync(wfDir(dir)).sort(), ['mine.md', 'plan.md']);
});

test('foreign entries with odd shapes survive install and uninstall byte-for-byte', async () => {
  const user = { hooks: { pre_run_command: [{ command: 'x', working_directory: '/t' }, { notACommand: true }], custom: [{ command: 'k' }], post_read_code: [] }, z: 1 };
  const text = JSON.stringify(user, null, 2) + '\n';
  const dir = tempProject({ '.windsurf/hooks.json': text });
  await run(dir);
  const s = JSON.parse(fs.readFileSync(hooksFile(dir), 'utf8'));
  assert.deepEqual(s.hooks.pre_run_command, user.hooks.pre_run_command);
  assert.deepEqual(s.hooks.custom, user.hooks.custom);
  assert.deepEqual(Object.keys(s), ['hooks', 'z'], 'key order kept');
  await run(dir, { uninstall: true });
  assert.equal(fs.readFileSync(hooksFile(dir), 'utf8'), text);
});

test('unexpected shape throws a clear error and leaves the file unchanged', async () => {
  for (const bad of [{ hooks: { pre_user_prompt: 'nope' } }, { hooks: [] }, []]) {
    const text = JSON.stringify(bad) + '\n';
    const dir = tempProject({ '.windsurf/hooks.json': text });
    await assert.rejects(run(dir), /Unexpected format in \.windsurf\/hooks\.json; fix it and re-run\./);
    assert.equal(fs.readFileSync(hooksFile(dir), 'utf8'), text);
  }
});

test('a user file with empty hooks survives install and uninstall', async () => {
  const dir = tempProject({ '.windsurf/hooks.json': '{"hooks":{}}\n' });
  await run(dir);
  await run(dir, { uninstall: true });
  assert.deepEqual(JSON.parse(fs.readFileSync(hooksFile(dir), 'utf8')), { hooks: {} });
});

test('without the install record, uninstall never deletes the file', async () => {
  const dir = tempProject();
  await run(dir);
  fs.rmSync(path.join(dir, '.stepwise', 'windsurf-created.json'));
  await run(dir, { uninstall: true });
  assert.deepEqual(JSON.parse(fs.readFileSync(hooksFile(dir), 'utf8')), { hooks: {} });
});
