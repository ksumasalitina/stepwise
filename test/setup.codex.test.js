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

const run = (project, opts = {}) => runSetup({ project, agents: ['codex'], shared: false, port: 4317, force: false, uninstall: false, root: ROOT, ...opts });
const hooksFile = (d) => path.join(d, '.codex', 'hooks.json');
const ours = (s) => Object.values(s.hooks || {}).flat().flatMap((g) => g.hooks).filter((h) => /\.stepwise\/hook\.mjs"? codex/.test(h.command));
const USER = { hooks: { PostToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo user-hook' }] }] }, other: 1 };

test('codex install twice keeps one entry per event and the foreign hook', async () => {
  const dir = tempProject({ '.codex/hooks.json': JSON.stringify(USER, null, 2) + '\n' });
  await run(dir); await run(dir);
  const s = JSON.parse(fs.readFileSync(hooksFile(dir), 'utf8'));
  assert.equal(s.other, 1);
  assert.ok(s.hooks.PostToolUse.some((g) => g.hooks.some((h) => h.command === 'echo user-hook')));
  assert.deepEqual(Object.keys(s.hooks).sort(), ['PermissionRequest', 'PostToolUse', 'PreToolUse', 'SessionStart', 'Stop', 'UserPromptSubmit']);
  assert.equal(ours(s).length, 6);
  assert.ok(ours(s).every((h) => h.command === 'node "$([ -f .stepwise/hook.mjs ] && echo . || git rev-parse --show-toplevel 2>/dev/null || echo .)/.stepwise/hook.mjs" codex' && h.type === 'command'));
  assert.ok(fs.existsSync(path.join(dir, '.stepwise', 'hook.mjs')), 'forwarder installed');
});

test('codex uninstall removes only Stepwise entries', async () => {
  const dir = tempProject({ '.codex/hooks.json': JSON.stringify(USER, null, 2) + '\n' });
  await run(dir);
  await run(dir, { uninstall: true });
  assert.equal(fs.readFileSync(hooksFile(dir), 'utf8'), JSON.stringify(USER, null, 2) + '\n');
});

test('codex uninstall is a no-op without a config', async () => {
  const dir = tempProject();
  await run(dir, { uninstall: true });
  assert.equal(fs.existsSync(path.join(dir, '.codex')), false);
});

test('codex logs the trust message', async () => {
  const dir = tempProject();
  const lines = await run(dir);
  assert.ok(lines.includes('Open Codex and run /hooks to trust the Stepwise hooks.'), lines.join('\n'));
});

test('codex has no command dir', async () => {
  const dir = tempProject();
  await run(dir);
  assert.equal(fs.existsSync(path.join(dir, '.codex', 'commands')), false);
});

test('foreign group with empty hooks survives install and uninstall byte-for-byte', async () => {
  const user = { hooks: { Stop: [{ hooks: [] }, { matcher: 'x' }], Custom: [{ hooks: [{ type: 'command', command: 'k' }] }] }, z: 1 };
  const text = JSON.stringify(user, null, 2) + '\n';
  const dir = tempProject({ '.codex/hooks.json': text });
  await run(dir);
  const s = JSON.parse(fs.readFileSync(hooksFile(dir), 'utf8'));
  assert.deepEqual(s.hooks.Stop.slice(0, 2), user.hooks.Stop);
  assert.deepEqual(s.hooks.Custom, user.hooks.Custom);
  await run(dir, { uninstall: true });
  assert.equal(fs.readFileSync(hooksFile(dir), 'utf8'), text);
});

test('unexpected shape throws a clear error and leaves the file unchanged', async () => {
  for (const bad of [{ hooks: { Stop: 'nope' } }, { hooks: [] }]) {
    const text = JSON.stringify(bad) + '\n';
    const dir = tempProject({ '.codex/hooks.json': text });
    await assert.rejects(run(dir), /Unexpected format in \.codex\/hooks\.json; fix it and re-run\./);
    assert.equal(fs.readFileSync(hooksFile(dir), 'utf8'), text);
  }
});
