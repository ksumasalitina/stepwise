// Basic mode: for agents with no hooks, watch the project's files and replay each
// burst of changes through handleHook as one request (agent 'watch').
//
// The "before" side of a file's diff, first time a request touches it:
//   1. what the watcher saw at the end of its previous request for that file
//      (only while this watcher has seen every change to it since),
//   2. else, if the file wasn't there when the watcher started (the baseline list of
//      existing files) and hasn't been seen since: it's new, before = nothing (Added),
//   3. else the committed version (git HEAD),
//   4. else unknown ("Before unknown"): fs.watch only fires after the change, so the
//      earlier content of an untracked file that already existed can't be known.
// Never a guess. An untracked file that's already gone when we look and wasn't in the
// baseline (an editor's temp file) is ignored.
import fs from 'node:fs';
import path from 'node:path';
import { execFile, execFileSync } from 'node:child_process';
import { handleHook as defaultHandleHook } from './hooks.js';
import { DATA_DIR, getProject as storeGetProject, listProjects as storeListProjects, projectId } from './store.js';
import { readConfig } from './projectFiles.js';

const MAX_FILE = 1024 * 1024;
const DEDUP_MS = 60_000; // hooks seen this recently: a hook agent is working, stay quiet
const OPEN_REQUEST_MS = 10 * 60_000; // a hook agent's open request this fresh also counts
const DEBOUNCE_MS = 100; // fs.watch fires several events per save
const MAX_FILES = 300; // per request; past this, changes are noted but not diffed
const BASELINE_CAP = 20_000; // more existing files than this: no baseline
const CAP_NOTE = 'Too many changes — diffs skipped';
const IGNORED_DIRS = new Set(['.git', 'node_modules', '.stepwise']);
const GIT_OPTS = { timeout: 10_000, maxBuffer: 64 * 1024 * 1024, windowsHide: true };

// → { text } (may contain \0 for binary) | { missing: true } | { dir: true } | { unreadable: true }
function snapshot(abs) {
  try {
    const st = fs.statSync(abs);
    if (st.isDirectory()) return { dir: true };
    if (!st.isFile() || st.size > MAX_FILE) return { unreadable: true };
    return { text: fs.readFileSync(abs).toString('utf8') };
  } catch (e) {
    return e?.code === 'ENOENT' || e?.code === 'ENOTDIR' ? { missing: true } : { unreadable: true };
  }
}

const relOf = (cwd, abs) => {
  const rel = path.relative(cwd, abs);
  return !rel || rel.startsWith('..') || path.isAbsolute(rel) ? null : rel.split(path.sep).join('/');
};

// Cheap checks that need no git: outside the project, .git/, node_modules/, .stepwise/, the data dir.
function staticallyIgnored(cwd, abs, dataDir) {
  const rel = relOf(cwd, abs);
  if (rel == null) return true;
  if (rel.split('/').some((s) => IGNORED_DIRS.has(s))) return true;
  const data = path.resolve(dataDir);
  return abs === data || abs.startsWith(data + path.sep);
}

const realOr = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
// a === b, or one is inside the other
const nested = (a, b) => a === b || a.startsWith(b.endsWith(path.sep) ? b : b + path.sep) || b.startsWith(a.endsWith(path.sep) ? a : a + path.sep);

const splitZ = (buf) => buf.toString('utf8').split('\0').filter(Boolean);

// Parses `git cat-file --batch` output for the given specs → Map(spec -> text | null).
function parseCatFile(buf, specs) {
  const out = new Map();
  let at = 0;
  for (const spec of specs) {
    const nl = buf.indexOf(10, at);
    if (nl < 0) break;
    const header = buf.subarray(at, nl).toString('utf8');
    at = nl + 1;
    const m = header.match(/^[0-9a-f]+ (\w+) (\d+)$/);
    if (!m) { out.set(spec, null); continue; } // missing / ambiguous
    const size = Number(m[2]);
    out.set(spec, m[1] === 'blob' ? buf.subarray(at, at + size).toString('utf8') : null);
    at += size + 1;
  }
  return out;
}

// Every file under cwd (relative, '/'-separated), skipping the ignored dirs. null past the cap.
async function walk(cwd, dataDir, cap) {
  const out = new Set();
  const stack = [cwd];
  while (stack.length) {
    const dir = stack.pop();
    let entries;
    try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      const abs = path.join(dir, e.name);
      if (staticallyIgnored(cwd, abs, dataDir)) continue;
      if (e.isDirectory()) stack.push(abs);
      else { out.add(relOf(cwd, abs)); if (out.size > cap) return null; }
    }
  }
  return out;
}

export function createWatcher({
  cwd, handleHook = defaultHandleHook, getProject, listProjects = storeListProjects, idleSeconds = 30,
  now = Date.now, setTimer = setTimeout, dataDir = DATA_DIR,
  git, gitAsync, maxFiles = MAX_FILES, baselineCap = BASELINE_CAP
}) {
  cwd = path.resolve(cwd);
  const runGit = git || ((args, opts = {}) => execFileSync('git', args, { cwd, stdio: ['pipe', 'pipe', 'ignore'], ...GIT_OPTS, ...opts }));
  const runGitAsync = gitAsync || ((args) => new Promise((resolve, reject) => {
    execFile('git', args, { cwd, encoding: 'buffer', ...GIT_OPTS }, (err, stdout) => (err ? reject(err) : resolve(stdout)));
  }));
  const sessionId = 'watch:' + projectId(cwd);
  const project = getProject || (() => storeGetProject(projectId(cwd)));
  const idleMs = Math.max(0, Number(idleSeconds) || 0) * 1000;
  const known = new Map(); // abs -> text | null: content at the end of our last request
  const seenEver = new Set(); // rels seen since start, recorded or not: they existed at some point
  const ignoreCache = new Map(); // rel -> bool; for the life of a request
  let baseline = null; // Set of rels that existed when the watcher started; null = unknown
  let burst = null; // { seen: Map(abs -> text|null|undefined), seq, n, lastChangeAt, capped }
  let timer = null;
  let stopped = false;
  let bursts = 0;

  const ready = (async () => {
    try {
      const list = splitZ(await runGitAsync(['ls-files', '-z', '--cached', '--others', '--exclude-standard']));
      baseline = list.length > baselineCap ? null : new Set(list);
    } catch {
      try { baseline = await walk(cwd, dataDir, baselineCap); } catch { baseline = null; }
    }
  })();

  // A hook agent's events land in the project of the folder it started in, which may be a
  // subfolder of ours, a parent, or our folder by a symlinked path. Any of those counts.
  const realCwd = realOr(cwd);
  const realOf = new Map(); // project cwd -> its real path
  const covers = (p) => {
    if (!p || typeof p.cwd !== 'string') return false;
    if (!realOf.has(p.cwd)) realOf.set(p.cwd, realOr(p.cwd));
    return nested(realCwd, realOf.get(p.cwd));
  };
  const busy = (p, t) => {
    if (p.lastHookAt && t - p.lastHookAt < DEDUP_MS) return true;
    return (p.requests || []).some((r) => (r.agent || 'claude') !== 'watch' && r.status === 'running'
      && t - (r.lastEventAt ?? r.startedAt) < OPEN_REQUEST_MS);
  };
  const hooksActive = () => {
    const t = now();
    const own = project();
    if (own && busy(own, t)) return true;
    let others = [];
    try { others = listProjects() || []; } catch { /* no store: only our own project */ }
    return others.some((p) => p !== own && covers(p) && busy(p, t));
  };

  // Fills ignoreCache for rels with one `git check-ignore --stdin` for all of them.
  // A rel under a directory already known to be ignored needs no git.
  function checkIgnored(rels) {
    const ancestorIgnored = (rel) => {
      for (let i = rel.indexOf('/'); i > 0; i = rel.indexOf('/', i + 1)) if (ignoreCache.get(rel.slice(0, i)) === true) return true;
      return false;
    };
    const ask = [];
    for (const rel of rels) {
      if (ignoreCache.has(rel)) continue;
      if (ancestorIgnored(rel)) ignoreCache.set(rel, true);
      else ask.push(rel);
    }
    if (!ask.length) return;
    let hit = new Set();
    try {
      hit = new Set(splitZ(runGit(['check-ignore', '-z', '--stdin'], { input: ask.join('\0') + '\0' })));
    } catch (e) {
      if (e?.status === 1 && e.stdout) hit = new Set(splitZ(e.stdout)); // 1: none ignored; 128 / no git: watch all
    }
    for (const rel of ask) ignoreCache.set(rel, hit.has(rel));
  }

  // HEAD content of each rel → Map(rel -> text | null), one `git cat-file --batch`.
  function headContents(rels) {
    const out = new Map();
    const ok = rels.filter((r) => !/[\r\n]/.test(r));
    if (!ok.length) return out;
    const specs = ok.map((r) => `HEAD:./${r}`);
    try {
      const parsed = parseCatFile(runGit(['cat-file', '--batch'], { input: specs.join('\n') + '\n' }), specs);
      ok.forEach((r, i) => out.set(r, parsed.get(specs[i]) ?? null));
    } catch { /* not a repo, no HEAD, no git: nothing committed */ }
    return out;
  }

  const send = (ev) => handleHook({ session_id: sessionId, cwd, ...ev }, 'watch');

  // Ends the request. The diff uses the content the watcher itself saw, never what's
  // on disk now: another agent may already be editing the same files.
  function finish({ takenOver = false } = {}) {
    if (!burst) return;
    const seen = burst.seen;
    burst = null;
    ignoreCache.clear();
    for (const [abs, text] of seen) {
      if (text === undefined) known.delete(abs);
      else known.set(abs, text);
    }
    const after = {};
    for (const [abs, text] of seen) if (text !== undefined) after[abs] = text;
    send({ hook_event_name: 'Stop', last_assistant_message: '', stepwise_after: after, ...(takenOver ? { stepwise_skip_tests: true } : {}) });
  }

  function tick() {
    timer = null;
    try {
      if (stopped || !burst) return;
      if (hooksActive()) { finish({ takenOver: true }); return; }
      const idle = now() - burst.lastChangeAt;
      if (idle >= idleMs) { finish(); return; }
      schedule(idleMs - idle);
    } catch (e) {
      console.error(`[watch] ${cwd}:`, e.message);
    }
  }

  function schedule(ms) {
    if (timer) return;
    timer = setTimer(tick, ms);
    timer?.unref?.();
  }

  function startBurst() {
    if (burst) return;
    burst = { seen: new Map(), seq: 0, n: ++bursts, lastChangeAt: now(), capped: false };
    send({ hook_event_name: 'UserPromptSubmit', prompt: '' });
  }

  function record(abs, before, after) {
    startBurst();
    const id = `watch-${burst.n}-${++burst.seq}`;
    const toolInput = { file_path: abs };
    send({
      hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: toolInput, tool_use_id: id,
      ...(before === undefined ? { stepwise_before_unknown: [abs] } : { stepwise_before: { [abs]: before } })
    });
    send({ hook_event_name: 'PostToolUse', tool_name: 'Write', tool_input: toolInput, tool_use_id: id, tool_response: {} });
    burst.seen.set(abs, after);
  }

  function onChanges(absPaths) {
    if (stopped || !Array.isArray(absPaths)) return;
    try {
      if (!burst) ignoreCache.clear();
      const items = [];
      const dedupe = new Set();
      for (const p of absPaths) {
        if (typeof p !== 'string') continue;
        const abs = path.resolve(cwd, p);
        if (dedupe.has(abs) || staticallyIgnored(cwd, abs, dataDir)) continue;
        dedupe.add(abs);
        items.push({ abs, rel: relOf(cwd, abs) });
      }
      if (!items.length) return;

      // A hook agent is working: drop the changes and end our request with what we saw.
      // Close first: finish() fills `known` from what we saw, which these changes now outdate.
      if (hooksActive()) {
        if (burst) finish({ takenOver: true });
        for (const { abs, rel } of items) { known.delete(abs); seenEver.add(rel); }
        return;
      }

      checkIgnored(items.map((i) => i.rel));
      const live = items.filter((i) => !ignoreCache.get(i.rel));

      // Files this request hasn't touched yet, up to the cap, need a "before".
      const fresh = [], over = new Set();
      for (const it of live) {
        if (burst?.seen.has(it.abs)) continue;
        if ((burst?.seen.size || 0) + fresh.length >= maxFiles) over.add(it);
        else fresh.push(it);
      }
      const isNew = (it) => baseline != null && !baseline.has(it.rel) && !seenEver.has(it.rel);
      const heads = headContents(fresh.filter((it) => !known.has(it.abs) && !isNew(it)).map((it) => it.rel));

      let changed = false;
      for (const it of live) {
        const { abs, rel } = it;
        if (over.has(it)) { known.delete(abs); seenEver.add(rel); continue; } // changed, but not recorded
        const s = snapshot(abs);
        if (s.dir) continue;
        const after = 'text' in s ? s.text : s.missing ? null : undefined;
        if (burst?.seen.has(abs)) {
          const before = burst.seen.get(abs);
          if (after !== undefined && after === before) continue; // duplicate event, nothing changed
          record(abs, before, after);
        } else {
          let before; // undefined = unknown
          if (known.has(abs)) before = known.get(abs);
          else if (isNew(it)) before = null;
          else if (heads.get(rel) != null) before = heads.get(rel);
          const existedAtStart = baseline?.has(rel) || seenEver.has(rel);
          if (before === undefined && after === null && !existedAtStart) continue; // an editor's temp file
          if (before !== undefined && after !== undefined && after === before) continue; // touched, not changed
          record(abs, before, after);
        }
        if (after !== null) seenEver.add(rel);
        changed = true;
      }
      if (over.size) {
        startBurst();
        if (!burst.capped) {
          burst.capped = true;
          send({ hook_event_name: 'PostToolUse', tool_name: 'Watch', tool_input: { summary: CAP_NOTE }, tool_use_id: `watch-${burst.n}-cap`, tool_response: {} });
        }
        changed = true;
      }
      if (changed && burst) {
        burst.lastChangeAt = now();
        schedule(idleMs);
      }
    } catch (e) {
      console.error(`[watch] ${cwd}:`, e.message);
    }
  }

  const onChange = (absPath) => onChanges([absPath]);

  function stop() {
    if (stopped) return;
    try { finish(); } catch (e) { console.error(`[watch] ${cwd}:`, e.message); }
    stopped = true;
  }

  return { onChange, onChanges, stop, ready };
}

// Wires fs.watch (recursive) to a watcher, in batches. Errors (EMFILE, ENOSPC, the
// folder deleted) are logged once and stop this watcher; they never reach the server.
export function watchProject(cwd, deps = {}) {
  cwd = path.resolve(cwd);
  const { onError, dataDir = DATA_DIR } = deps;
  const w = createWatcher({ ...deps, cwd });
  const pending = new Set();
  let flushTimer = null;
  let fsw = null;
  let closed = false;

  const fail = (e) => {
    if (closed) return;
    console.error(`[watch] stopped watching ${cwd}: ${e?.code || e?.message || e}`);
    stop();
    onError?.(e);
  };

  function flush() {
    flushTimer = null;
    const batch = [...pending];
    pending.clear();
    try { w.onChanges(batch); } catch (e) { console.error(`[watch] ${cwd}:`, e.message); }
  }

  function stop() {
    if (closed) return;
    closed = true;
    clearTimeout(flushTimer);
    pending.clear();
    try { fsw?.close(); } catch { /* already closed */ }
    w.stop();
  }

  try {
    fsw = fs.watch(cwd, { recursive: true }, (_type, filename) => {
      if (closed || !filename) return;
      const abs = path.resolve(cwd, filename.toString());
      if (staticallyIgnored(cwd, abs, dataDir)) return;
      pending.add(abs);
      if (!flushTimer) { flushTimer = setTimeout(flush, DEBOUNCE_MS); flushTimer.unref?.(); }
    });
    fsw.on('error', fail);
  } catch (e) {
    fail(e);
  }
  return { stop, ready: w.ready };
}

// ---- the registry: <DATA_DIR>/watch-projects.json -------------------------
const active = new Map(); // cwd -> { handle, idleSeconds, failed }

// Starts or stops watchers so they match the registry's projects whose
// .stepwise.json has watch: true. A missing registry means none; an unreadable
// one leaves the watchers as they are (setup may be writing it right now).
export function syncWatchedProjects(registryFile) {
  let list;
  try {
    list = JSON.parse(fs.readFileSync(registryFile, 'utf8'));
  } catch (e) {
    if (e?.code !== 'ENOENT') return;
    list = [];
  }
  if (!Array.isArray(list)) return;

  const wanted = new Map();
  for (const entry of list) {
    if (typeof entry !== 'string' || !entry) continue;
    const dir = path.resolve(entry);
    try { if (!fs.statSync(dir).isDirectory()) continue; } catch { continue; }
    const cfg = readConfig(dir);
    if (cfg.watch !== true) continue;
    const idle = Number(cfg.watchIdleSeconds) > 0 ? Number(cfg.watchIdleSeconds) : 30;
    wanted.set(dir, idle);
  }

  for (const [dir, a] of active) {
    if (wanted.get(dir) === a.idleSeconds) continue;
    a.handle?.stop();
    active.delete(dir);
  }
  for (const [dir, idleSeconds] of wanted) {
    if (active.has(dir)) continue;
    const a = { handle: null, idleSeconds, failed: false };
    active.set(dir, a);
    a.handle = watchProject(dir, { idleSeconds, onError: () => { a.failed = true; } });
  }
}

// The projects being watched right now (failed watchers excluded).
export const watchedProjects = () => [...active].filter(([, a]) => !a.failed).map(([dir]) => dir);
