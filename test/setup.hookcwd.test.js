// Hooks must find the forwarder when the agent runs from a subdirectory of the project.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { tempProject } from './helpers.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.env.STEPWISE_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'stepwise-data-'));
const { runSetup } = await import(pathToFileURL(path.join(ROOT, 'scripts/setup/run.js')).href);

const run = (project, agents, opts = {}) => runSetup({ project, agents, shared: false, port: 4317, force: false, uninstall: false, root: ROOT, ...opts });
const json = (dir, rel) => JSON.parse(fs.readFileSync(path.join(dir, rel), 'utf8'));
const CODEX = 'node "$([ -f .stepwise/hook.mjs ] && echo . || git rev-parse --show-toplevel 2>/dev/null || echo .)/.stepwise/hook.mjs" codex';
const GEMINI = 'node .stepwise/hook.mjs gemini';

function git(cwd, ...args) { execFileSync('git', args, { cwd, stdio: 'ignore' }); }

// Replaces the forwarder with a stub that records its argv and cwd.
function stubForwarder(project) {
  const out = path.join(project, 'called.json');
  fs.writeFileSync(path.join(project, '.stepwise', 'hook.mjs'),
    `import fs from 'node:fs'; fs.writeFileSync(${JSON.stringify(out)}, JSON.stringify({ agent: process.argv[2], cwd: process.cwd() }));\n`);
  return out;
}
const sh = (cmd, cwd, env = {}) => spawnSync('/bin/sh', ['-c', cmd], { cwd, env: { ...process.env, ...env }, encoding: 'utf8', input: '{}' });

test('codex command resolves the forwarder from the git root, falls back to the relative path', async () => {
  const dir = tempProject({ 'src/deep/a.js': '' });
  git(dir, 'init', '-q');
  await run(dir, ['codex']);
  const cmds = Object.values(json(dir, '.codex/hooks.json').hooks).flat().flatMap((g) => g.hooks).map((h) => h.command);
  assert.equal(cmds.length, 6);
  assert.ok(cmds.every((c) => c === CODEX), cmds[0]);
  const out = stubForwarder(dir);
  const r = sh(CODEX, path.join(dir, 'src/deep'));
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(fs.readFileSync(out, 'utf8')).agent, 'codex');
  // not a git repo: the relative path from the project root still works
  const plain = tempProject();
  await run(plain, ['codex']);
  const out2 = stubForwarder(plain);
  const r2 = sh(CODEX, plain);
  assert.equal(r2.status, 0, r2.stderr);
  assert.equal(JSON.parse(fs.readFileSync(out2, 'utf8')).agent, 'codex');
});

test('codex command works for a project that is a subfolder of a git repo', async () => {
  const repo = tempProject({ 'apps/web/x.js': '' });
  git(repo, 'init', '-q');
  const dir = path.join(repo, 'apps/web');
  await run(dir, ['codex']);
  const out = stubForwarder(dir);
  const r = sh(CODEX, dir);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(fs.readFileSync(out, 'utf8')).agent, 'codex');
});

test('gemini command is the relative path; the earlier $GEMINI_PROJECT_DIR form is replaced on re-run and removed on uninstall', async () => {
  const PREV = 'node $GEMINI_PROJECT_DIR/.stepwise/hook.mjs gemini';
  const dir = tempProject({ '.gemini/settings.json': JSON.stringify({ hooks: { AfterAgent: [{ hooks: [{ name: 'stepwise', type: 'command', command: PREV }] }] }, theme: 'x' }) });
  await run(dir, ['gemini']);
  const cmds = Object.values(json(dir, '.gemini/settings.json').hooks).flat().flatMap((g) => g.hooks).map((h) => h.command);
  assert.ok(cmds.length === 5 && cmds.every((c) => c === GEMINI), cmds.join(' | '));
  const out = stubForwarder(dir);
  const r = sh(GEMINI, dir);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(fs.readFileSync(out, 'utf8')).agent, 'gemini');
  // a project that only has the earlier form is cleaned on uninstall
  const prev = tempProject({ '.gemini/settings.json': JSON.stringify({ hooks: { AfterAgent: [{ hooks: [{ type: 'command', command: PREV }] }] }, theme: 'x' }) });
  await run(prev, ['claude'], { uninstall: true });
  assert.deepEqual(json(prev, '.gemini/settings.json'), { hooks: {}, theme: 'x' });
});

test('copilot hooks set cwd to the project, relative to the repository root', async () => {
  const repo = tempProject({ 'apps/web/x.js': '' });
  git(repo, 'init', '-q');
  await run(repo, ['copilot']);
  const all = (d) => Object.values(json(d, '.github/hooks/stepwise.json').hooks).flat();
  assert.ok(all(repo).every((h) => h.cwd === '.'), JSON.stringify(all(repo)[0]));
  const sub = path.join(repo, 'apps/web');
  await run(sub, ['copilot']);
  assert.ok(all(sub).every((h) => h.cwd === 'apps/web'), JSON.stringify(all(sub)[0]));
  const plain = tempProject();
  await run(plain, ['copilot']);
  assert.ok(all(plain).every((h) => !('cwd' in h)), JSON.stringify(all(plain)[0]));
});

test('uninstall and re-install recognise the old relative commands and the new ones', async () => {
  const OLD = { codex: 'node .stepwise/hook.mjs codex', gemini: 'node $GEMINI_PROJECT_DIR/.stepwise/hook.mjs gemini', copilot: 'node .stepwise/hook.mjs copilot' };
  const dir = tempProject({
    '.codex/hooks.json': JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: OLD.codex }] }], X: [{ hooks: [{ type: 'command', command: 'mine' }] }] } }),
    '.gemini/settings.json': JSON.stringify({ hooks: { AfterAgent: [{ hooks: [{ name: 'stepwise', type: 'command', command: OLD.gemini }] }] }, theme: 'x' }),
    '.github/hooks/stepwise.json': JSON.stringify({ version: 1, hooks: { Stop: [{ type: 'command', bash: OLD.copilot, powershell: OLD.copilot }] } })
  });
  // re-install replaces the old entries instead of adding a second one
  await run(dir, ['codex', 'gemini', 'copilot']);
  const codexCmds = Object.values(json(dir, '.codex/hooks.json').hooks).flat().flatMap((g) => g.hooks).map((h) => h.command);
  assert.ok(!codexCmds.includes(OLD.codex));
  assert.equal(codexCmds.filter((c) => c === CODEX).length, 6);
  assert.ok(!JSON.stringify(json(dir, '.gemini/settings.json')).includes(OLD.gemini));
  assert.equal(json(dir, '.github/hooks/stepwise.json').hooks.Stop.length, 1);
  await run(dir, ['claude'], { uninstall: true });
  assert.deepEqual(json(dir, '.codex/hooks.json'), { hooks: { X: [{ hooks: [{ type: 'command', command: 'mine' }] }] } });
  assert.ok(!fs.readFileSync(path.join(dir, '.gemini/settings.json'), 'utf8').includes('.stepwise/hook.mjs'));
  assert.equal(fs.existsSync(path.join(dir, '.github/hooks/stepwise.json')), false);
  // the old form alone is also removed on uninstall
  const old = tempProject({ '.codex/hooks.json': JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: OLD.codex }] }] } }) });
  await run(old, ['claude'], { uninstall: true });
  assert.equal(fs.existsSync(path.join(old, '.codex/hooks.json')), false);
});
