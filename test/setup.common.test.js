import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { tempProject } from './helpers.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'stepwise-data-'));
process.env.STEPWISE_DATA_DIR = DATA;
const common = await import(pathToFileURL(path.join(ROOT, 'scripts/setup/common.js')).href);
const { runSetup, listAgents } = await import(pathToFileURL(path.join(ROOT, 'scripts/setup/run.js')).href);

const ctxFor = (project, extra = {}) => ({ project, port: 4317, shared: false, force: false, root: ROOT, log() {}, ...extra });
const read = (dir, rel) => fs.readFileSync(path.join(dir, rel), 'utf8');
const watchList = () => JSON.parse(fs.readFileSync(path.join(DATA, 'watch-projects.json'), 'utf8'));

test('gitignore unless shared', () => {
  const a = tempProject({ '.gitignore': 'node_modules\n' });
  common.ensureGitignore(ctxFor(a));
  common.ensureGitignore(ctxFor(a));
  assert.equal(read(a, '.gitignore'), 'node_modules\n.stepwise/\n');
  const b = tempProject({ '.gitignore': 'node_modules\n' });
  common.ensureGitignore(ctxFor(b, { shared: true }));
  assert.ok(!read(b, '.gitignore').includes('.stepwise/'));
});

test('forwarder copied with port', () => {
  const dir = tempProject();
  common.installForwarder(ctxFor(dir, { port: 5123 }));
  const text = read(dir, '.stepwise/hook.mjs');
  assert.ok(text.includes('const PORT = 5123; // stepwise:port\n'));
  assert.ok(!text.includes('const PORT = 4317;'));
});

test('agents block upsert and remove round-trip', () => {
  const dir = tempProject({ 'AGENTS.md': '# Ours\nkeep me\n' });
  const ctx = ctxFor(dir);
  common.upsertAgentsBlock(ctx);
  common.upsertAgentsBlock(ctx);
  const text = read(dir, 'AGENTS.md');
  assert.equal(text.split('<!-- stepwise:start -->').length - 1, 1);
  assert.ok(text.trimEnd().endsWith('<!-- stepwise:end -->'));
  for (const w of ['interview', 'PLAN.md', 'INTERVIEW.md', 'docs/adr/', 'docs/specs/', 'docs/PROGRESS.md', 'Summary:', 'Decisions:', 'Files:']) {
    assert.ok(text.includes(w), `block mentions ${w}`);
  }
  common.removeAgentsBlock(ctx);
  assert.equal(read(dir, 'AGENTS.md'), '# Ours\nkeep me\n');
});

test('renderCommand and copyCommands', () => {
  assert.equal(common.renderCommand('Do {{ARGS}} now {{ARGS}}', '$ARGUMENTS'), 'Do $ARGUMENTS now $ARGUMENTS');
  const dir = tempProject({ 'cmds/step.toml': 'mine' });
  const lines = [];
  common.copyCommands(ctxFor(dir, { log: (m) => lines.push(m) }), path.join(dir, 'cmds'), {
    ext: '.toml', argsToken: '{{args}}', wrap: (name, text) => `name = "${name}"\n${text}`
  });
  assert.equal(read(dir, 'cmds/step.toml'), 'mine');
  assert.ok(lines.includes('Kept existing cmds/step.toml (use --force to replace)'));
  const plan = read(dir, 'cmds/plan.toml');
  assert.ok(plan.startsWith('name = "plan"\n---\n'));
  assert.ok(plan.includes('{{args}}') && !plan.includes('{{ARGS}}'));
});

test('templates are agent-neutral', () => {
  for (const f of fs.readdirSync(path.join(ROOT, 'templates/commands'))) {
    const t = read(ROOT, `templates/commands/${f}`);
    assert.ok(t.includes('{{ARGS}}'), f);
    assert.ok(!t.includes('$ARGUMENTS'), f);
    assert.ok(!/Claude/.test(t), f);
  }
});

test('mergeJsonHooks writes two-space JSON and refuses garbage', () => {
  const dir = tempProject({ 'bad.json': 'nope' });
  const file = path.join(dir, 'sub/x.json');
  common.mergeJsonHooks(file, (o) => { o.a = [1]; });
  assert.equal(read(dir, 'sub/x.json'), '{\n  "a": [\n    1\n  ]\n}\n');
  assert.throws(() => common.mergeJsonHooks(path.join(dir, 'bad.json'), () => {}), /Couldn't parse .*bad\.json/);
  assert.equal(read(dir, 'bad.json'), 'nope');
});

test('isStepwiseCommand', () => {
  assert.equal(common.isStepwiseCommand('node .stepwise/hook.mjs codex'), true);
  assert.equal(common.isStepwiseCommand('echo hi'), false);
  assert.equal(common.isStepwiseCommand(undefined), false);
});

test('ensureStepwiseConfig guesses tests then merges patch', () => {
  const dir = tempProject({ 'package.json': '{"scripts":{"test":"node --test"}}', 'yarn.lock': '' });
  common.ensureStepwiseConfig(ctxFor(dir));
  assert.deepEqual(JSON.parse(read(dir, '.stepwise.json')), { testCommand: 'yarn test', runTestsAfterEachRequest: true, testTimeoutSeconds: 600 });
  common.ensureStepwiseConfig(ctxFor(dir), { watch: true });
  assert.deepEqual(JSON.parse(read(dir, '.stepwise.json')), { testCommand: 'yarn test', runTestsAfterEachRequest: true, testTimeoutSeconds: 600, watch: true });
});

test('other enables watch', async () => {
  const dir = tempProject();
  await runSetup({ project: dir, agents: ['other'], shared: false, port: 4317, force: false, uninstall: false, root: ROOT });
  assert.equal(JSON.parse(read(dir, '.stepwise.json')).watch, true);
  assert.ok(watchList().includes(dir));
  assert.equal(fs.existsSync(path.join(dir, '.claude')), false);
  await runSetup({ project: dir, agents: ['other'], shared: false, port: 4317, force: false, uninstall: true, root: ROOT });
  assert.equal(JSON.parse(read(dir, '.stepwise.json')).watch, undefined);
  assert.ok(!watchList().includes(dir));
});

test('registerWatch is idempotent', () => {
  const dir = tempProject();
  common.registerWatch(ctxFor(dir), true);
  common.registerWatch(ctxFor(dir), true);
  assert.equal(watchList().filter((p) => p === dir).length, 1);
  common.registerWatch(ctxFor(dir), false);
  assert.ok(!watchList().includes(dir));
});

test('listAgents finds every module', async () => {
  const ids = await listAgents();
  assert.ok(ids.includes('claude') && ids.includes('other'));
});

test('readConfig defaults watch settings', async () => {
  const { readConfig } = await import(pathToFileURL(path.join(ROOT, 'server/projectFiles.js')).href);
  const dir = tempProject();
  const cfg = readConfig(dir);
  assert.equal(cfg.watch, false);
  assert.equal(cfg.watchIdleSeconds, 30);
  const dir2 = tempProject({ '.stepwise.json': '{"watch":true,"watchIdleSeconds":5}' });
  assert.equal(readConfig(dir2).watch, true);
  assert.equal(readConfig(dir2).watchIdleSeconds, 5);
});

test('store ignores watch-projects.json', async () => {
  common.registerWatch(ctxFor(tempProject()), true);
  const store = await import(pathToFileURL(path.join(ROOT, 'server/store.js')).href);
  assert.ok(store.listProjects().every((p) => p && typeof p.id === 'string'));
});

test('registerWatch stores the real path', () => {
  const real = tempProject();
  const link = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'stepwise-link-')), 'p');
  fs.symlinkSync(real, link);
  common.registerWatch(ctxFor(link), true);
  assert.ok(watchList().includes(real));
  common.registerWatch(ctxFor(link), false);
  assert.ok(!watchList().includes(real));
});

test('uninstall with default agent removes every agent, including other', async () => {
  const dir = tempProject();
  const base = { project: dir, shared: false, port: 4317, force: false, root: ROOT };
  await runSetup({ ...base, agents: ['other'], uninstall: false });
  assert.ok(watchList().includes(dir));
  await runSetup({ ...base, agents: ['claude'], uninstall: true });
  assert.ok(!watchList().includes(dir));
  assert.equal(JSON.parse(read(dir, '.stepwise.json')).watch, undefined);
});

test('uninstall creates no .claude files in a project without .claude', async () => {
  const dir = tempProject();
  await runSetup({ project: dir, agents: ['claude'], shared: false, port: 4317, force: false, uninstall: true, root: ROOT });
  assert.equal(fs.existsSync(path.join(dir, '.claude')), false);
});

test('a stray start marker keeps all user text across install, install, uninstall', () => {
  const original = '# Ours\n<!-- stepwise:start -->\nuser notes\n';
  const dir = tempProject({ 'AGENTS.md': original });
  const ctx = ctxFor(dir);
  common.upsertAgentsBlock(ctx);
  common.upsertAgentsBlock(ctx);
  const mid = read(dir, 'AGENTS.md');
  assert.ok(mid.startsWith(original));
  assert.equal(mid.split('<!-- stepwise:end -->').length - 1, 1);
  common.removeAgentsBlock(ctx);
  assert.equal(read(dir, 'AGENTS.md'), original);
});

test('block uses the file CRLF line endings', () => {
  const dir = tempProject({ 'AGENTS.md': '# Ours\r\nkeep me\r\n' });
  const ctx = ctxFor(dir);
  common.upsertAgentsBlock(ctx);
  const text = read(dir, 'AGENTS.md');
  assert.ok(!/[^\r]\n/.test(text), 'no bare LF');
  common.removeAgentsBlock(ctx);
  assert.equal(read(dir, 'AGENTS.md'), '# Ours\r\nkeep me\r\n');
});

// ---- uninstall touches only what Stepwise added; one module's failure doesn't stop the rest ----
const cliRun = (args) => spawnSync(process.execPath, [path.join(ROOT, 'scripts/setup.js'), ...args], {
  encoding: 'utf8', env: { ...process.env, STEPWISE_DATA_DIR: DATA }
});
const JSONC = '{\n  // my settings\n  "theme": "dark",\n}\n';

test('uninstall of a claude-only setup leaves other agents\' user files byte-for-byte', () => {
  const dir = tempProject({ '.codex/hooks.json': '{}', '.gemini/settings.json': JSONC, 'AGENTS.md': '# Ours\n' });
  assert.equal(cliRun([dir]).status, 0);
  common.installForwarder(ctxFor(dir));
  const r = cliRun([dir, '--uninstall']);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.equal(read(dir, '.codex/hooks.json'), '{}');
  assert.equal(read(dir, '.gemini/settings.json'), JSONC);
  assert.equal(read(dir, 'AGENTS.md'), '# Ours\n');
  assert.equal(fs.existsSync(path.join(dir, '.stepwise')), false);
  assert.ok(!/codex|gemini/i.test(r.stdout), r.stdout);
});

test('codex uninstall never rewrites a hooks.json without Stepwise hooks', async () => {
  for (const text of ['{}', '{"hooks":{}}', '{\n    "hooks": { "Stop": [] }\n}\n']) {
    const dir = tempProject({ '.codex/hooks.json': text });
    const lines = await runSetup({ project: dir, agents: ['claude'], shared: false, port: 4317, force: false, uninstall: true, root: ROOT });
    assert.equal(read(dir, '.codex/hooks.json'), text);
    assert.ok(!lines.some((l) => /codex/.test(l)), lines.join('\n'));
  }
});

test('cursor uninstall never rewrites a hooks.json without Stepwise hooks', async () => {
  const text = '{"version":1,"hooks":{"stop":[{"command":"echo mine"}]}}';
  const dir = tempProject({ '.cursor/hooks.json': text });
  const lines = await runSetup({ project: dir, agents: ['claude'], shared: false, port: 4317, force: false, uninstall: true, root: ROOT });
  assert.equal(read(dir, '.cursor/hooks.json'), text);
  assert.ok(!lines.some((l) => /cursor/.test(l)), lines.join('\n'));
});

test('one failing module doesn\'t stop the others; exit code is 1', () => {
  const dir = tempProject({ 'AGENTS.md': '# Ours\n' });
  assert.equal(cliRun([dir, '--agent', 'codex,gemini']).status, 0);
  // break the codex file while it still holds our hooks
  fs.appendFileSync(path.join(dir, '.codex/hooks.json'), '{ broken');
  const r = cliRun([dir, '--uninstall']);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /codex/);
  const gem = path.join(dir, '.gemini/settings.json');
  assert.ok(!fs.existsSync(gem) || !read(dir, '.gemini/settings.json').includes('.stepwise/hook.mjs'), 'gemini still cleaned');
  assert.ok(read(dir, '.codex/hooks.json').includes('{ broken'), 'broken codex file left alone');
  assert.equal(read(dir, 'AGENTS.md'), '# Ours\n');
  assert.equal(fs.existsSync(path.join(dir, '.stepwise')), false);
});

test('--agent all excludes basic mode', async () => {
  const { expandAgents } = await import(pathToFileURL(path.join(ROOT, 'scripts/setup/run.js')).href);
  const all = await expandAgents(['all']);
  assert.ok(!all.includes('other'));
  assert.ok(all.includes('claude') && all.includes('codex'));
  assert.deepEqual(await expandAgents(['all', 'other']), [...all, 'other']);
});

test('setup ends with how to ask for the workflows in each chosen agent and points to the guide', async () => {
  const dir = tempProject();
  const lines = await runSetup({ project: dir, agents: ['codex', 'cursor'], shared: false, port: 4317, force: false, uninstall: false, root: ROOT, log: () => {} });
  const text = lines.join('\n');
  assert.match(text, /Codex: ask in plain words: "interview me about <feature>", then "plan it", then "do step 1"/);
  assert.match(text, /Cursor: \/interview <feature>, then \/plan, then \/step 1/);
  assert.match(text, /restart it/);
  assert.match(text, /docs\/using-agents\.md/);
});
