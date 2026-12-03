import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { tempProject } from './helpers.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { reverseEdits, gitHeadContent, beforeContent } = await import(pathToFileURL(path.join(ROOT, 'server/agents/before.js')).href);

// A temp git repo with local identity; never touches the real repo.
function gitRepo(files) {
  const dir = tempProject(files);
  const git = (...a) => execFileSync('git', a, { cwd: dir, stdio: 'ignore' });
  git('init', '-q');
  git('config', 'user.name', 'Stepwise Test');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'commit.gpgsign', 'false');
  git('add', '-A');
  git('commit', '-q', '-m', 'init');
  return dir;
}

test('reverseEdits round trip: two edits recover the original', () => {
  const original = 'one\ntwo\nthree\n';
  const edits = [{ old_string: 'one', new_string: 'ONE' }, { old_string: 'three', new_string: 'THREE' }];
  let after = original;
  for (const e of edits) after = after.replace(e.old_string, e.new_string);
  assert.equal(reverseEdits(after, edits), original);
});

test('reverseEdits returns null when new_string occurs more than once (ambiguous)', () => {
  // original "x = bar;\ny = foo;\n", edit bar -> foo on line 1
  assert.equal(reverseEdits('x = foo;\ny = foo;\n', [{ old_string: 'bar', new_string: 'foo' }]), null);
  assert.equal(reverseEdits('x\nx\n', [{ old_string: 'y', new_string: 'x' }]), null);
});

test('reverseEdits: empty new_string on non-empty text is ambiguous', () => {
  assert.equal(reverseEdits('abc', [{ old_string: '', new_string: '' }]), null);
  // deleting the whole content is unambiguous
  assert.equal(reverseEdits('', [{ old_string: 'gone', new_string: '' }]), 'gone');
});

test('beforeContent falls back to git HEAD for an ambiguous edit', () => {
  const dir = gitRepo({ 'a.js': 'x = bar;\ny = foo;\n' });
  fs.writeFileSync(path.join(dir, 'a.js'), 'x = foo;\ny = foo;\n');
  assert.deepEqual(beforeContent(dir, path.join(dir, 'a.js'), [{ old_string: 'bar', new_string: 'foo' }]), { text: 'x = bar;\ny = foo;\n' });
});

test('reverseEdits returns null when a new_string is missing', () => {
  assert.equal(reverseEdits('abc', [{ old_string: 'q', new_string: 'zzz' }]), null);
  assert.equal(reverseEdits('abc', null), null);
});

test('gitHeadContent returns the committed text', () => {
  const dir = gitRepo({ 'src/a.js': 'committed\n' });
  fs.writeFileSync(path.join(dir, 'src/a.js'), 'changed\n');
  assert.equal(gitHeadContent(dir, path.join(dir, 'src/a.js')), 'committed\n');
  assert.equal(gitHeadContent(dir, path.join(dir, 'nope.js')), null);
});

test('gitHeadContent returns null outside a git repo', () => {
  const dir = tempProject({ 'a.js': 'x\n' });
  assert.equal(gitHeadContent(dir, path.join(dir, 'a.js')), null);
});

test('beforeContent on a new untracked file with no edits gives text null', () => {
  const dir = gitRepo({ 'a.js': 'x\n' });
  assert.deepEqual(beforeContent(dir, path.join(dir, 'new.js'), []), { text: null });
});

test('beforeContent: reversal first, then git HEAD, else unknown', () => {
  const dir = gitRepo({ 'a.js': 'head\n', 'b.js': 'head b\n' });
  fs.writeFileSync(path.join(dir, 'a.js'), 'after\n');
  assert.deepEqual(beforeContent(dir, path.join(dir, 'a.js'), [{ old_string: 'mid', new_string: 'after' }]), { text: 'mid\n' });
  fs.writeFileSync(path.join(dir, 'b.js'), 'zzz\n');
  assert.deepEqual(beforeContent(dir, path.join(dir, 'b.js'), [{ old_string: 'q', new_string: 'missing' }]), { text: 'head b\n' });
  fs.writeFileSync(path.join(dir, 'c.js'), 'untracked\n');
  assert.deepEqual(beforeContent(dir, path.join(dir, 'c.js'), [{ old_string: 'q', new_string: 'missing' }]), { unknown: true });
});

test('beforeContent: a whole-file creation edit on an untracked file gives text null', () => {
  const dir = tempProject({ 'n.js': 'export const n = 1;\n' });
  assert.deepEqual(beforeContent(dir, path.join(dir, 'n.js'), [{ old_string: '', new_string: 'export const n = 1;\n' }]), { text: null });
});
