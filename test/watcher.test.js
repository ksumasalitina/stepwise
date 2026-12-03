import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadServer, tempProject } from './helpers.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { handleHook, store } = await loadServer();
const watcher = await import(pathToFileURL(path.join(ROOT, 'server/watcher.js')).href);

// A git repo with every given file committed; user identity is set locally.
function gitProject(files = {}) {
  const cwd = tempProject(files);
  const git = (...args) => execFileSync('git', args, { cwd, stdio: 'ignore' });
  git('init', '-q');
  git('config', 'user.name', 'Stepwise Test');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'commit.gpgsign', 'false');
  git('add', '-A');
  git('commit', '-q', '-m', 'init', '--allow-empty');
  return cwd;
}

// A fake clock and timer: advance(ms) moves time and fires due timers in order.
function fakeClock() {
  let t = Date.now();
  const timers = [];
  return {
    now: () => t,
    setTimer: (fn, ms) => { const h = { at: t + ms, fn }; timers.push(h); return h; },
    advance(ms) {
      const end = t + ms;
      for (;;) {
        timers.sort((a, b) => a.at - b.at);
        const next = timers[0];
        if (!next || next.at > end) break;
        timers.shift();
        t = next.at;
        next.fn();
      }
      t = end;
    }
  };
}

const projectOf = (cwd) => store.getProject(store.projectId(cwd));
const watchRequests = (cwd) => (projectOf(cwd)?.requests || []).filter((r) => r.agent === 'watch');

function make(cwd, clock, extra = {}) {
  return watcher.createWatcher({
    cwd, handleHook, getProject: () => projectOf(cwd), idleSeconds: 30, now: clock.now, setTimer: clock.setTimer, ...extra
  });
}

test('burst becomes one request', () => {
  const cwd = gitProject({ 'src/a.js': 'one\n' });
  const clock = fakeClock();
  const w = make(cwd, clock);
  const a = path.join(cwd, 'src/a.js');
  for (const text of ['two\n', 'three\n', 'four\n']) {
    fs.writeFileSync(a, text);
    w.onChange(a);
    clock.advance(1000);
  }
  clock.advance(31_000);
  const reqs = watchRequests(cwd);
  assert.equal(reqs.length, 1);
  const r = reqs[0];
  assert.equal(r.status, 'done');
  assert.equal(r.agent, 'watch');
  assert.equal(r.sessionId, 'watch:' + store.projectId(cwd));
  const files = Object.values(r.files);
  assert.equal(files.length, 1);
  assert.equal(files[0].rel, 'src/a.js');
  assert.equal(files[0].change, 'Modified');
  assert.ok(files[0].lines.includes('-one'), files[0].lines.join('\n'));
  assert.ok(files[0].lines.includes('+four'));
  assert.equal(files[0].add, 1);
  assert.equal(files[0].del, 1);
  w.stop();
});

test('ignored paths', () => {
  const cwd = gitProject({ 'src/a.js': 'a\n', '.gitignore': 'build/\n' });
  const clock = fakeClock();
  const w = make(cwd, clock);
  const touch = (rel) => { const abs = path.join(cwd, rel); fs.mkdirSync(path.dirname(abs), { recursive: true }); fs.writeFileSync(abs, 'x\n'); w.onChange(abs); };
  touch('node_modules/x.js');
  touch('.git/index.lock');
  touch('.stepwise/hook.mjs');
  touch('build/out.js'); // git check-ignore'd
  clock.advance(31_000);
  assert.equal(watchRequests(cwd).length, 0);
  w.stop();
});

test('links in-progress step', () => {
  const plan = '# Plan: x\n\n## Step 1: A\nStatus: done\n\n## Step 3: C\nStatus: in-progress\nFiles: src/a.js\n';
  const cwd = gitProject({ 'src/a.js': 'a\n', 'PLAN.md': plan });
  const clock = fakeClock();
  const w = make(cwd, clock);
  const a = path.join(cwd, 'src/a.js');
  fs.writeFileSync(a, 'b\n');
  w.onChange(a);
  clock.advance(31_000);
  const [r] = watchRequests(cwd);
  assert.equal(r.step, 3);
  w.stop();
});

test('watcher stays quiet while hooks are active', () => {
  const cwd = gitProject({ 'src/a.js': 'a\n' });
  const clock = fakeClock();
  const w = make(cwd, clock);
  const a = path.join(cwd, 'src/a.js');
  handleHook({ hook_event_name: 'UserPromptSubmit', session_id: 'claude-quiet', cwd, prompt: 'hi' }, 'claude');
  handleHook({ hook_event_name: 'Stop', session_id: 'claude-quiet', cwd, last_assistant_message: 'done' }, 'claude');
  clock.advance(5000);
  fs.writeFileSync(a, 'b\n');
  w.onChange(a);
  clock.advance(31_000);
  assert.equal(watchRequests(cwd).length, 0);
  // Once the hooks have been quiet for 60 s, the watcher records again.
  clock.advance(30_000);
  fs.writeFileSync(a, 'c\n');
  w.onChange(a);
  clock.advance(31_000);
  assert.equal(watchRequests(cwd).length, 1);
  w.stop();
});

test('watcher stays quiet while a hook agent runs in a subdirectory or via a symlink', () => {
  const cwd = gitProject({ 'src/a.js': 'a\n' });
  const clock = fakeClock();
  const w = make(cwd, clock);
  const a = path.join(cwd, 'src/a.js');
  // the hook agent was started in src/: its events land in a different store project
  handleHook({ hook_event_name: 'UserPromptSubmit', session_id: 'claude-sub', cwd: path.join(cwd, 'src'), prompt: 'hi' }, 'claude');
  assert.notEqual(store.projectId(path.join(cwd, 'src')), store.projectId(cwd));
  fs.writeFileSync(a, 'b\n');
  w.onChange(a);
  clock.advance(31_000);
  assert.equal(watchRequests(cwd).length, 0);
  w.stop();

  const cwd2 = gitProject({ 'a.js': 'a\n' });
  const link = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'stepwise-link-')), 'p');
  fs.symlinkSync(cwd2, link);
  const clock2 = fakeClock();
  const w2 = make(cwd2, clock2);
  handleHook({ hook_event_name: 'UserPromptSubmit', session_id: 'claude-link', cwd: link, prompt: 'hi' }, 'claude');
  fs.writeFileSync(path.join(cwd2, 'a.js'), 'b\n');
  w2.onChange(path.join(cwd2, 'a.js'));
  clock2.advance(31_000);
  assert.equal(watchRequests(cwd2).length, 0);
  w2.stop();
});

test('a hook agent in an unrelated sibling folder doesn\'t silence the watcher', () => {
  const cwd = gitProject({ 'a.js': 'a\n' });
  const sibling = tempProject();
  const clock = fakeClock();
  const w = make(cwd, clock);
  handleHook({ hook_event_name: 'UserPromptSubmit', session_id: 'claude-sib', cwd: sibling, prompt: 'hi' }, 'claude');
  fs.writeFileSync(path.join(cwd, 'a.js'), 'b\n');
  w.onChange(path.join(cwd, 'a.js'));
  clock.advance(31_000);
  assert.equal(watchRequests(cwd).length, 1);
  w.stop();
});

test('tests run after watched request', async () => {
  const cwd = gitProject({ 'src/a.js': 'a\n', '.stepwise.json': JSON.stringify({ testCommand: 'node -e "process.exit(0)"' }) });
  const clock = fakeClock();
  const w = make(cwd, clock);
  const a = path.join(cwd, 'src/a.js');
  fs.writeFileSync(a, 'b\n');
  w.onChange(a);
  clock.advance(31_000);
  const [r] = watchRequests(cwd);
  assert.ok(r.testRunId);
  const run = projectOf(cwd).testRuns.find((t) => t.id === r.testRunId);
  for (let i = 0; i < 100 && run.status === 'running'; i++) await new Promise((res) => setTimeout(res, 50));
  assert.equal(run.status, 'passed');
  w.stop();
});

test('untracked existing file gets Before unknown, never a guess', () => {
  const cwd = gitProject({ 'src/a.js': 'a\n' });
  const notes = path.join(cwd, 'notes.js');
  fs.writeFileSync(notes, 'old\n'); // untracked, existed before the watcher saw it
  const clock = fakeClock();
  const w = make(cwd, clock);
  fs.writeFileSync(notes, 'new\n');
  w.onChange(notes);
  clock.advance(31_000);
  const [r] = watchRequests(cwd);
  const f = Object.values(r.files)[0];
  assert.equal(f.note, 'Before unknown');
  assert.equal(f.change, 'Changed');
  assert.deepEqual(f.lines, []);
  w.stop();
});

test('next burst diffs against the end of the previous one', async () => {
  const cwd = gitProject({ 'src/a.js': 'one\n' });
  const clock = fakeClock();
  const w = make(cwd, clock);
  await w.ready;
  const a = path.join(cwd, 'src/a.js');
  const n = path.join(cwd, 'src/new.js');
  fs.writeFileSync(a, 'two\n');
  fs.writeFileSync(n, 'fresh\n');
  w.onChange(a);
  w.onChange(n);
  clock.advance(31_000);
  fs.writeFileSync(a, 'three\n');
  fs.writeFileSync(n, 'fresher\n');
  w.onChange(a);
  w.onChange(n);
  clock.advance(31_000);
  const reqs = watchRequests(cwd);
  assert.equal(reqs.length, 2);
  const fa = reqs[1].files[a], fn = reqs[1].files[n];
  assert.ok(fa.lines.includes('-two') && fa.lines.includes('+three'), fa.lines.join('\n'));
  assert.ok(!fa.lines.includes('-one'));
  assert.equal(fn.note || '', '');
  assert.ok(fn.lines.includes('-fresh') && fn.lines.includes('+fresher'));
  w.stop();
});

test('new untracked file is Added with its lines', async () => {
  const cwd = gitProject({ 'src/a.js': 'a\n' });
  const clock = fakeClock();
  const w = make(cwd, clock);
  await w.ready;
  const n = path.join(cwd, 'src/brand-new.js');
  fs.writeFileSync(n, 'export const x = 1;\n');
  w.onChange(n);
  clock.advance(31_000);
  const [r] = watchRequests(cwd);
  const f = r.files[n];
  assert.equal(f.change, 'Added');
  assert.equal(f.note || '', '');
  assert.deepEqual(f.lines.slice(1), ['+export const x = 1;']);
  w.stop();
});

test('new untracked file outside git is Added too', async () => {
  const cwd = tempProject({ 'a.txt': 'a\n' });
  const clock = fakeClock();
  const w = make(cwd, clock);
  await w.ready;
  const n = path.join(cwd, 'b.txt');
  fs.writeFileSync(n, 'b\n');
  w.onChange(n);
  fs.writeFileSync(path.join(cwd, 'a.txt'), 'a2\n');
  w.onChange(path.join(cwd, 'a.txt'));
  clock.advance(31_000);
  const [r] = watchRequests(cwd);
  assert.equal(r.files[n].change, 'Added');
  assert.equal(r.files[path.join(cwd, 'a.txt')].change, 'Changed');
  w.stop();
});

test('a throwing handleHook in the idle timer never escapes', () => {
  const cwd = gitProject({ 'src/a.js': 'a\n' });
  const clock = fakeClock();
  const errors = [];
  const orig = console.error;
  console.error = (...a) => errors.push(a.join(' '));
  try {
    const w = make(cwd, clock, { handleHook: (ev, agent) => { if (ev.hook_event_name === 'Stop') throw new Error('boom'); handleHook(ev, agent); } });
    const a = path.join(cwd, 'src/a.js');
    fs.writeFileSync(a, 'b\n');
    w.onChange(a);
    assert.doesNotThrow(() => clock.advance(31_000));
    assert.ok(errors.some((e) => e.includes('[watch]') && e.includes('boom')), errors.join('\n'));
  } finally { console.error = orig; }
});

test('an open burst never absorbs a hook agent\'s edits', async () => {
  const cwd = gitProject({ 'src/a.js': 'base\n', '.stepwise.json': JSON.stringify({ testCommand: 'node -e "process.exit(0)"' }) });
  const clock = fakeClock();
  const w = make(cwd, clock);
  const a = path.join(cwd, 'src/a.js');
  fs.writeFileSync(a, 'user\n');
  w.onChange(a);
  clock.advance(2000);
  const base = { cwd, session_id: 'claude-takeover' };
  handleHook({ ...base, hook_event_name: 'UserPromptSubmit', prompt: 'go' }, 'claude');
  handleHook({ ...base, hook_event_name: 'PreToolUse', tool_name: 'Write', tool_use_id: 'c1', tool_input: { file_path: a } }, 'claude');
  fs.writeFileSync(a, 'claude\n');
  handleHook({ ...base, hook_event_name: 'PostToolUse', tool_name: 'Write', tool_use_id: 'c1', tool_input: { file_path: a } }, 'claude');
  w.onChange(a);
  clock.advance(31_000);
  const reqs = watchRequests(cwd);
  assert.equal(reqs.length, 1);
  const r = reqs[0];
  assert.notEqual(r.status, 'running');
  assert.ok(r.files[a].lines.includes('+user'), r.files[a].lines.join('\n'));
  assert.ok(!r.files[a].lines.includes('+claude'));
  assert.equal(r.testRunId, null);
  assert.equal(projectOf(cwd).testRuns.length, 0);
  // The hook agent finishes and goes quiet; the next watched change must not diff
  // against what the watcher saw before the takeover (that would include its edits).
  handleHook({ ...base, hook_event_name: 'Stop', last_assistant_message: 'ok' }, 'claude');
  clock.advance(61_000);
  fs.writeFileSync(a, 'user2\n');
  w.onChange(a);
  clock.advance(31_000);
  const after = watchRequests(cwd);
  assert.equal(after.length, 2);
  const lines = after[1].files[a].lines;
  assert.ok(lines.includes('-base') && lines.includes('+user2'), lines.join('\n'));
  assert.ok(!lines.includes('-user') && !lines.includes('-claude'));
  w.stop();
  for (const t of projectOf(cwd).testRuns) for (let i = 0; i < 100 && t.status === 'running'; i++) await new Promise((res) => setTimeout(res, 50));
});

test('a 1000-file burst spawns git a handful of times and caps the diffs', async () => {
  const cwd = gitProject({ 'src/a.js': 'a\n' });
  const clock = fakeClock();
  let spawns = 0;
  const git = (args, opts) => { spawns++; return execFileSync('git', args, { cwd, stdio: ['pipe', 'pipe', 'ignore'], maxBuffer: 64 << 20, ...opts }); };
  const gitAsync = async (args) => { spawns++; return execFileSync('git', args, { cwd, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 << 20 }); };
  const w = make(cwd, clock, { git, gitAsync });
  await w.ready;
  const paths = [];
  fs.mkdirSync(path.join(cwd, 'gen'));
  for (let i = 0; i < 1000; i++) { const p = path.join(cwd, 'gen', `f${i}.js`); fs.writeFileSync(p, `${i}\n`); paths.push(p); }
  w.onChanges(paths);
  clock.advance(31_000);
  assert.ok(spawns <= 5, `git spawned ${spawns} times`);
  const [r] = watchRequests(cwd);
  assert.equal(Object.keys(r.files).length, 300);
  assert.ok(r.timeline.some((t) => t.target === 'Too many changes — diffs skipped'));
  w.stop();
});

test('vanished untracked temp files and directories are ignored', () => {
  const cwd = gitProject({ 'src/a.js': 'a\n' });
  const clock = fakeClock();
  const w = make(cwd, clock);
  w.onChange(path.join(cwd, 'src/.a.js.swp')); // created and removed before we looked
  fs.mkdirSync(path.join(cwd, 'lib'));
  w.onChange(path.join(cwd, 'lib'));
  clock.advance(31_000);
  assert.equal(watchRequests(cwd).length, 0);
  w.stop();
});

test('deleting a tracked file reports Deleted', () => {
  const cwd = gitProject({ 'src/a.js': 'a\n' });
  const clock = fakeClock();
  const w = make(cwd, clock);
  const a = path.join(cwd, 'src/a.js');
  fs.rmSync(a);
  w.onChange(a);
  clock.advance(31_000);
  const [r] = watchRequests(cwd);
  assert.equal(r.files[a].change, 'Deleted');
  w.stop();
});

test('syncWatchedProjects tolerates a missing or corrupt registry', () => {
  const dir = tempProject({ 'bad.json': '{not json', 'obj.json': '{"a":1}' });
  assert.doesNotThrow(() => watcher.syncWatchedProjects(path.join(dir, 'missing.json')));
  assert.doesNotThrow(() => watcher.syncWatchedProjects(path.join(dir, 'bad.json')));
  assert.doesNotThrow(() => watcher.syncWatchedProjects(path.join(dir, 'obj.json')));
  assert.deepEqual(watcher.watchedProjects(), []);
});

test('syncWatchedProjects starts and stops watchers from the registry', () => {
  const on = tempProject({ '.stepwise.json': '{"watch":true}' });
  const off = tempProject({ '.stepwise.json': '{"watch":false}' });
  const gone = path.join(on, 'does-not-exist');
  const reg = path.join(tempProject(), 'watch-projects.json');
  fs.writeFileSync(reg, JSON.stringify([on, off, gone, 42]));
  watcher.syncWatchedProjects(reg);
  assert.deepEqual(watcher.watchedProjects(), [on]);
  fs.writeFileSync(reg, '[]');
  watcher.syncWatchedProjects(reg);
  assert.deepEqual(watcher.watchedProjects(), []);
});

test('watchProject smoke test with real fs.watch', async () => {
  const cwd = gitProject({ 'src/a.js': 'a\n' });
  const w = watcher.watchProject(cwd, { handleHook, getProject: () => projectOf(cwd), idleSeconds: 0.3 });
  await new Promise((res) => setTimeout(res, 100));
  fs.writeFileSync(path.join(cwd, 'src/a.js'), 'b\n');
  for (let i = 0; i < 100 && !watchRequests(cwd).some((r) => r.status === 'done'); i++) await new Promise((res) => setTimeout(res, 50));
  w.stop();
  const reqs = watchRequests(cwd);
  assert.equal(reqs.length, 1);
  assert.equal(reqs[0].status, 'done');
  assert.equal(Object.values(reqs[0].files)[0].change, 'Modified');
});
