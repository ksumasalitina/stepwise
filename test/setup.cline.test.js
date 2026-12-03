import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { tempProject } from './helpers.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.env.STEPWISE_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'stepwise-data-'));
const { runSetup } = await import(pathToFileURL(path.join(ROOT, 'scripts/setup/run.js')).href);

const run = (project, opts = {}) => runSetup({ project, agents: ['cline'], shared: false, port: 4317, force: false, uninstall: false, root: ROOT, ...opts });
const hooks = (d) => path.join(d, '.clinerules', 'hooks');
const wf = (d) => path.join(d, '.clinerules', 'workflows');
const EVENTS = ['PostToolUse', 'TaskCancel', 'TaskComplete', 'TaskResume', 'TaskStart', 'UserPromptSubmit'];

test('cline install writes one executable script per event, without PreToolUse', async () => {
  const dir = tempProject();
  await run(dir); await run(dir);
  assert.deepEqual(fs.readdirSync(hooks(dir)).sort(), EVENTS);
  for (const ev of EVENTS) {
    const f = path.join(hooks(dir), ev);
    const text = fs.readFileSync(f, 'utf8');
    assert.ok(text.includes('# stepwise:hook') && text.includes('node .stepwise/hook.mjs cline'));
    assert.equal(fs.statSync(f).mode & 0o777, 0o755, `${ev} mode`);
  }
  assert.ok(fs.existsSync(path.join(dir, '.stepwise', 'hook.mjs')));
});

test('the hook script exits 0 with empty stdout even without node on PATH', async () => {
  const dir = tempProject();
  await run(dir);
  const out = execFileSync('/bin/sh', [path.join(hooks(dir), 'TaskStart')], { input: '{"hookName":"TaskStart"}', env: { PATH: '/nonexistent' }, encoding: 'utf8' });
  assert.equal(out, '');
});

test('an existing user hook with the same name is not overwritten, and survives uninstall', async () => {
  const mine = '#!/bin/sh\necho mine\n';
  const dir = tempProject({ '.clinerules/hooks/TaskStart': mine });
  const lines = await run(dir);
  assert.equal(fs.readFileSync(path.join(hooks(dir), 'TaskStart'), 'utf8'), mine);
  assert.ok(lines.some((l) => /Skipped .*TaskStart/.test(l)));
  assert.ok(fs.existsSync(path.join(hooks(dir), 'TaskComplete')));
  await run(dir, { uninstall: true });
  assert.deepEqual(fs.readdirSync(hooks(dir)), ['TaskStart']);
  assert.equal(fs.readFileSync(path.join(hooks(dir), 'TaskStart'), 'utf8'), mine);
});

test('uninstall removes only our scripts, and the dirs it created', async () => {
  const dir = tempProject();
  await run(dir);
  await run(dir, { uninstall: true });
  assert.equal(fs.existsSync(path.join(dir, '.clinerules')), false);
  const dir2 = tempProject({ '.clinerules/hooks/PreToolUse': '#!/bin/sh\n', '.clinerules/rules.md': 'r\n' });
  await run(dir2);
  await run(dir2, { uninstall: true });
  assert.deepEqual(fs.readdirSync(hooks(dir2)), ['PreToolUse']);
  assert.ok(fs.existsSync(path.join(dir2, '.clinerules', 'rules.md')));
});

test('a user hook that only mentions our path without the marker is kept', async () => {
  const dir = tempProject({ '.clinerules/hooks/TaskResume': '#!/bin/sh\n# calls .stepwise/hook.mjs\n' });
  await run(dir, { uninstall: true });
  assert.ok(fs.existsSync(path.join(hooks(dir), 'TaskResume')));
});

test('cline uninstall is a no-op without a config', async () => {
  const dir = tempProject();
  await run(dir, { uninstall: true });
  assert.equal(fs.existsSync(path.join(dir, '.clinerules')), false);
});

test('workflows land in .clinerules/workflows with the args wording', async () => {
  const dir = tempProject({ '.clinerules/workflows/plan.md': 'my own plan\n' });
  await run(dir);
  const step = fs.readFileSync(path.join(wf(dir), 'step.md'), 'utf8');
  assert.match(step, /Implement step the text after the command of `PLAN\.md`/);
  assert.ok(!step.includes('{{ARGS}}') && !step.startsWith('---'));
  assert.equal(fs.readFileSync(path.join(wf(dir), 'plan.md'), 'utf8'), 'my own plan\n');
  for (const n of ['adr', 'interview', 'progress', 'spec', 'step']) assert.ok(fs.existsSync(path.join(wf(dir), `${n}.md`)), n);
  await run(dir, { uninstall: true });
  assert.deepEqual(fs.readdirSync(wf(dir)), ['plan.md']);
});

test('on Windows no hooks are written and the message is logged', async () => {
  const dir = tempProject();
  const desc = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { value: 'win32' });
  let lines;
  try { lines = await run(dir); } finally { Object.defineProperty(process, 'platform', desc); }
  assert.ok(lines.includes("Cline hooks don't run on Windows; use --agent other."));
  assert.equal(fs.existsSync(hooks(dir)), false);
});
