// Turns Claude Code hook events into "requests": one per prompt you send,
// with a timeline of tool calls, the files changed (with diffs) and a test run.
import fs from 'node:fs';
import path from 'node:path';
import { structuredPatch } from 'diff';
import { projectForSession, markDirty, listProjects } from './store.js';
import { idleCloseMinutes } from './agents/index.js';
import { readConfig, readPlan } from './projectFiles.js';
import { runTests, parseTestOutput } from './tests.js';
import { readTokens } from './cost.js';

const EDIT_TOOLS = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit']);
const MAX_FILE = 1024 * 1024;
const preEdit = new Map(); // tool_use_id\0path -> content before that single edit
const PRE_EDIT_MAX = 200;
const preByRequest = new Map(); // request -> keys it added, dropped when the request ends
const setPre = (r, key, val) => {
  preEdit.set(key, val);
  if (!preByRequest.has(r)) preByRequest.set(r, new Set());
  preByRequest.get(r).add(key);
  while (preEdit.size > PRE_EDIT_MAX) preEdit.delete(preEdit.keys().next().value); // oldest first
};
const dropPre = (r) => {
  for (const k of preByRequest.get(r) || []) preEdit.delete(k);
  preByRequest.delete(r);
};
export const _preEditSize = () => preEdit.size; // for tests

const now = () => Date.now();
const short = (s, n = 160) => { s = String(s ?? '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };

function readFileSafe(abs) {
  try {
    const st = fs.statSync(abs);
    if (!st.isFile()) return null;
    if (st.size > MAX_FILE) return { tooBig: true };
    const buf = fs.readFileSync(abs);
    if (buf.includes(0)) return { binary: true };
    return { text: buf.toString('utf8') };
  } catch {
    return null; // doesn't exist (yet)
  }
}

// Every file path a tool call touches: file_paths (several files), else the single-path fields.
function filePathsOf(input = {}) {
  const out = [];
  if (Array.isArray(input.file_paths)) out.push(...input.file_paths);
  for (const k of ['file_path', 'notebook_path', 'path']) if (input[k]) out.push(input[k]);
  return [...new Set(out.filter((x) => typeof x === 'string' && x))];
}

function currentRequest(p, sessionId, agent = 'claude') {
  const open = [...p.requests].reverse().find((r) => r.sessionId === sessionId && r.status === 'running');
  if (open) return open;
  // Tool calls arrived without a prompt we saw (e.g. Stepwise started mid-turn).
  return startRequest(p, sessionId, '(prompt not captured)', null, agent);
}

function startRequest(p, sessionId, prompt, transcriptPath = null, agent = 'claude') {
  for (const r of p.requests) {
    if (r.sessionId === sessionId && r.status === 'running') finishRequest(p, r, { interrupted: true });
  }
  const trimmed = String(prompt || '').trim();
  const stepMatch = trimmed.match(/\bstep\s*#?\s*(\d+)\b/i);
  // Basic mode has no prompt: link the request to the step PLAN.md marks in-progress.
  const watchStep = agent === 'watch' ? (readPlan(p.cwd)?.steps.find((s) => s.status === 'in-progress')?.n ?? null) : null;
  const step = stepMatch ? Number(stepMatch[1]) : watchStep;
  const kind = /^\/interview\b/i.test(trimmed) ? 'interview' : /^\/plan\b/i.test(trimmed) ? 'plan' : step != null ? 'step' : 'other';
  const r = {
    id: `r${p.nextRequest}`, n: p.nextRequest++, sessionId, prompt: trimmed, kind,
    step,
    agent, startedAt: now(), lastEventAt: now(), endedAt: null, status: 'running',
    timeline: [], files: {}, summary: '', decisions: [], testRunId: null,
    usage: [], transcriptPath
  };
  const cmd = trimmed.match(/^\/([\w:.-]+)/);
  if (cmd) r.usage.push({ type: 'command', name: cmd[1], t: r.startedAt });
  p.requests.push(r);
  markDirty(p);
  return r;
}

// The file's content after the request: the supplied stepwise_after content
// (null = gone) when given, else what's on disk now.
function afterContent(abs, supplied) {
  if (!supplied || !Object.hasOwn(supplied, abs)) return readFileSafe(abs);
  const v = supplied[abs];
  if (typeof v !== 'string') return null;
  if (Buffer.byteLength(v) > MAX_FILE) return { tooBig: true };
  if (v.includes('\0')) return { binary: true };
  return { text: v };
}

function computeFileDiff(entry, abs, supplied = null) {
  const after = afterContent(abs, supplied);
  // With an unknown before, "existed" may have been seen after the change: don't claim Modified.
  const kept = entry.beforeUnknown ? 'Changed' : 'Modified';
  if (entry.binary || after?.binary || after?.tooBig || entry.tooBig) {
    entry.lines = []; entry.add = 0; entry.del = 0; entry.note = 'Binary or large file — no diff';
    entry.change = entry.before == null && !entry.existed && !entry.beforeUnknown ? 'Added' : after ? kept : 'Deleted';
    return;
  }
  if (entry.beforeUnknown) {
    entry.lines = []; entry.add = 0; entry.del = 0; entry.note = 'Before unknown';
    entry.change = !entry.existed ? (after ? 'Added' : 'Deleted') : (after ? kept : 'Deleted');
    return;
  }
  const beforeText = entry.before ?? '';
  const afterText = after?.text ?? '';
  const patch = structuredPatch(entry.rel, entry.rel, beforeText, afterText, '', '', { context: 3 });
  const lines = [];
  let add = 0, del = 0;
  for (const h of patch.hunks) {
    lines.push(`@@ -${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@`);
    for (const l of h.lines) {
      if (l.startsWith('\\')) continue;
      if (l[0] === '+') add++; else if (l[0] === '-') del++;
      if (lines.length < 3000) lines.push(l);
    }
  }
  entry.lines = lines;
  entry.add = add;
  entry.del = del;
  entry.change = !entry.existed ? (after ? 'Added' : 'Deleted') : (after ? 'Modified' : 'Deleted');
}

function lineCounts(before, after) {
  const patch = structuredPatch('a', 'a', before ?? '', after ?? '', '', '', { context: 0 });
  let a = 0, d = 0;
  for (const h of patch.hunks) for (const l of h.lines) { if (l[0] === '+') a++; else if (l[0] === '-') d++; }
  return [a, d];
}
const lineDelta = (before, after) => {
  if (before == null && after == null) return '';
  const [a, d] = lineCounts(before, after);
  return `+${a} −${d}`;
};

function kindOf(tool) {
  if (tool === 'Read' || tool === 'NotebookRead') return 'READ';
  if (tool === 'Grep' || tool === 'Glob' || tool === 'LS') return 'SEARCH';
  if (tool === 'Write') return 'WRITE';
  if (EDIT_TOOLS.has(tool)) return 'EDIT';
  if (tool === 'Bash' || tool === 'BashOutput') return 'RUN';
  if (tool === 'Task' || tool === 'Agent') return 'AGENT';
  if (tool === 'WebFetch' || tool === 'WebSearch') return 'WEB';
  if (tool === 'TodoWrite') return 'TODO';
  if (tool === 'AskUserQuestion') return 'ASK';
  if (tool === 'Skill') return 'SKILL';
  if (tool.startsWith('mcp__')) return 'MCP';
  return tool.toUpperCase().slice(0, 10);
}

function targetOf(tool, input = {}, rel) {
  if (rel) return rel;
  if (tool === 'Bash') return short(input.command, 220);
  if (tool === 'Grep') return short(`${input.pattern}${input.path ? ' in ' + input.path : ''}`);
  if (tool === 'Glob') return short(input.pattern);
  if (tool === 'WebFetch') return short(input.url);
  if (tool === 'WebSearch') return short(input.query);
  if (tool === 'Task' || tool === 'Agent') return short(`${input.subagent_type || 'general-purpose'}: ${input.description || input.prompt || ''}`);
  if (tool === 'Skill') return short(`${input.skill || ''}${input.args ? ' ' + input.args : ''}`);
  if (tool === 'TodoWrite') return `${(input.todos || []).length} items`;
  if (tool === 'Watch') return short(input.summary); // basic mode's own notes
  return short(JSON.stringify(input), 120);
}

function noteOf(tool, response) {
  if (response == null) return '';
  if (tool === 'Bash') {
    const text = [response.stdout, response.stderr].filter(Boolean).join('\n');
    const t = parseTestOutput(text, 0);
    if (t.total != null) return `Tests: ${t.passed} passed, ${t.failed} failed` + (t.failures.length ? ` — ${short(t.failures.join(', '), 120)}` : '');
    const last = text.split('\n').map((s) => s.trim()).filter(Boolean).pop();
    return short(last || (response.interrupted ? 'Interrupted' : ''), 200);
  }
  if (tool === 'Grep' && typeof response.numFiles === 'number') return `${response.numFiles} files matched`;
  if (tool === 'Glob' && Array.isArray(response.filenames)) return `${response.filenames.length} files`;
  return '';
}

function relPath(p, abs) {
  const rel = path.relative(p.cwd, abs);
  return rel.startsWith('..') ? abs : rel.split(path.sep).join('/');
}

function parseSummary(text) {
  const out = { summary: '', decisions: [] };
  if (!text) return out;
  const lines = String(text).split(/\r?\n/);
  const isHeader = (l, word) => new RegExp(`^\\s*(?:#+\\s*|\\*\\*)?${word}s?(?:\\s+and\\s+assumptions?)?\\s*:?\\s*(?:\\*\\*)?\\s*:?\\s*$`, 'i').test(l);
  const anyHeader = (l) => /^\s*(?:#+\s+\S|\*\*[^*]+\*\*\s*:?\s*$|[A-Z][\w ]{2,30}:\s*$)/.test(l);
  let i = lines.findIndex((l) => isHeader(l, 'Decision') || isHeader(l, 'Assumption'));
  if (i >= 0) {
    for (let j = i + 1; j < lines.length; j++) {
      const m = lines[j].match(/^\s*[-*\d.]+\s+(.+)$/);
      if (m) out.decisions.push(m[1].replace(/\*\*/g, '').trim());
      else if (lines[j].trim() && anyHeader(lines[j])) break;
    }
  }
  const s = lines.findIndex((l) => isHeader(l, 'Summary'));
  let body;
  if (s >= 0) {
    const rest = [];
    for (let j = s + 1; j < lines.length; j++) {
      if (lines[j].trim() && anyHeader(lines[j]) && !/^\s*[-*]/.test(lines[j])) break;
      rest.push(lines[j]);
    }
    body = rest.join('\n');
  } else {
    body = lines.slice(0, i >= 0 ? i : lines.length).join('\n');
  }
  out.summary = short(body.replace(/[#*`]/g, '').replace(/\n{2,}/g, '\n'), 900);
  return out;
}

function finishRequest(p, r, { interrupted = false, lastMessage = '', after = null } = {}) {
  for (const entry of Object.values(r.files)) {
    computeFileDiff(entry, entry.abs, after);
    delete entry.before; // keep data files small; the diff is what we show
  }
  if (lastMessage) Object.assign(r, parseSummary(lastMessage));
  collectHooks(p, r);
  if (r.transcriptPath) r.tokens = readTokens(r.transcriptPath, r.startedAt, now(), readTail, readConfig(p.cwd).prices);
  r.status = interrupted ? 'interrupted' : 'done';
  r.endedAt = now();
  dropPre(r);
  markDirty(p);
}

// ---- skills, subagents and hooks used --------------------------------------
function recordToolUsage(r, tool, input = {}, failed) {
  if (tool === 'Skill' && input.skill) r.usage.push({ type: 'skill', name: String(input.skill).replace(/^\//, ''), t: now(), failed });
  else if ((tool === 'Agent' || tool === 'Task')) r.usage.push({ type: 'agent', name: input.subagent_type || 'general-purpose', detail: short(input.description, 120), t: now(), failed });
}

// Reads the end of a file; transcripts can get big.
function readTail(file, bytes = 4 * 1024 * 1024) {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const start = Math.max(0, size - bytes);
    const buf = Buffer.alloc(size - start);
    fs.readSync(fd, buf, 0, buf.length, start);
    const text = buf.toString('utf8');
    return start > 0 ? text.slice(text.indexOf('\n') + 1) : text;
  } finally { fs.closeSync(fd); }
}

const HOOK_OUTCOME = { hook_success: 'ok', hook_additional_context: 'context', hook_blocking_error: 'blocked', hook_non_blocking_error: 'error', hook_error_during_execution: 'error', hook_cancelled: 'cancelled', hook_stopped_continuation: 'stopped' };

// Claude Code writes a hook to the transcript only when it printed something or
// failed, so hooks that run silently (Stepwise's own included) never show up here.
// The window starts where the previous request in this session ended, so
// SessionStart hooks count toward the first request.
function collectHooks(p, r) {
  if (!r.transcriptPath) return;
  const prev = p.requests.filter((x) => x.sessionId === r.sessionId && x.n < r.n && x.endedAt).pop();
  const from = prev ? prev.endedAt : 0;
  r.usage = r.usage.filter((u) => u.type !== 'hook');
  try {
    for (const line of readTail(r.transcriptPath).split('\n')) {
      if (!line.includes('"hook_')) continue;
      let o;
      try { o = JSON.parse(line); } catch { continue; }
      const a = o.attachment;
      if (!a || typeof a.type !== 'string' || !a.type.startsWith('hook_')) continue;
      const t = Date.parse(o.timestamp);
      if (!(t > from)) continue;
      r.usage.push({
        type: 'hook', name: a.hookName || a.hookEvent || 'hook', event: a.hookEvent || '', t,
        outcome: HOOK_OUTCOME[a.type] || a.type.replace(/^hook_/, ''),
        detail: short(a.command || '', 160), failed: /error|blocked/.test(HOOK_OUTCOME[a.type] || a.type)
      });
    }
  } catch { /* transcript missing or unreadable: no hook info */ }
}

// ---- test runs -------------------------------------------------------------
const running = new Map(); // project id -> promise

export async function startTestRun(p, requestId = null) {
  const cfg = readConfig(p.cwd);
  if (!cfg.testCommand) return null;
  const run = { id: `t${p.nextRun}`, n: p.nextRun++, requestId, command: cfg.testCommand, status: 'running', startedAt: now() };
  p.testRuns.push(run);
  if (requestId) { const r = p.requests.find((x) => x.id === requestId); if (r) r.testRunId = run.id; }
  markDirty(p);
  const prev = running.get(p.id) || Promise.resolve();
  const job = prev.then(async () => {
    const res = await runTests(cfg.testCommand, p.cwd, cfg.testTimeoutSeconds);
    Object.assign(run, res, { status: res.ok ? 'passed' : 'failed', endedAt: now() });
    markDirty(p);
  });
  running.set(p.id, job.catch(() => {}));
  return run;
}

// ---- entry point -----------------------------------------------------------
export function closeIdleRequests(nowMs) {
  for (const p of listProjects()) {
    for (const r of p.requests) {
      if (r.status !== 'running') continue;
      const mins = idleCloseMinutes(r.agent || 'claude');
      if (mins == null) continue;
      if (nowMs - (r.lastEventAt ?? r.startedAt) <= mins * 60e3) continue;
      try { finishRequest(p, r, { interrupted: true }); } catch (e) {
        console.error('[idle]', e.message);
        r.status = 'interrupted'; r.endedAt = now(); dropPre(r); // don't retry a request that can't be closed cleanly
      }
    }
  }
}

export function handleHook(ev, agent = 'claude') {
  const name = ev.hook_event_name;
  const cwd = ev.cwd || process.cwd();
  const p = projectForSession(ev.session_id, cwd);
  // Basic mode's watcher stays quiet while a hook agent is active in the project.
  if (agent !== 'watch') p.lastHookAt = now();
  const openReq = [...p.requests].reverse().find((r) => r.sessionId === ev.session_id && r.status === 'running');
  if (openReq) openReq.lastEventAt = now();

  // Claude is waiting for you (permission prompt or idle input). Anything that
  // shows it moved on again clears the alert.
  if (name === 'Notification') {
    p.attention = { sessionId: ev.session_id, message: short(ev.message || 'Claude needs your attention', 200), type: ev.notification_type || '', t: now() };
    markDirty(p);
    return;
  }
  if (p.attention && p.attention.sessionId === ev.session_id && ['UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'SessionStart'].includes(name)) {
    p.attention = null;
    markDirty(p);
  }

  switch (name) {
    case 'SessionStart':
      markDirty(p);
      return;

    case 'UserPromptSubmit':
      startRequest(p, ev.session_id, ev.prompt, ev.transcript_path || null, agent);
      return;

    case 'PreToolUse': {
      if (!EDIT_TOOLS.has(ev.tool_name)) return;
      const fps = filePathsOf(ev.tool_input);
      if (!fps.length) return;
      const r = currentRequest(p, ev.session_id, agent);
      const supplied = ev.stepwise_before && typeof ev.stepwise_before === 'object' ? ev.stepwise_before : {};
      const unknown = Array.isArray(ev.stepwise_before_unknown) ? ev.stepwise_before_unknown : [];
      for (const fp of fps) {
        const abs = path.resolve(cwd, fp);
        const has = Object.hasOwn(supplied, abs) || Object.hasOwn(supplied, fp);
        const given = Object.hasOwn(supplied, abs) ? supplied[abs] : supplied[fp];
        const isUnknown = unknown.includes(abs) || unknown.includes(fp);
        const content = readFileSafe(abs);
        const beforeText = has ? (given ?? null) : (content?.text ?? null);
        if (ev.tool_use_id) setPre(r, `${ev.tool_use_id}\0${abs}`, isUnknown ? undefined : beforeText);
        if (!r.files[abs]) {
          // first time this request touches the file: remember how it looked before
          r.files[abs] = {
            abs, rel: relPath(p, abs), existed: has ? given != null : content != null,
            before: beforeText, beforeUnknown: isUnknown,
            binary: has ? typeof given === 'string' && given.includes('\0') : !!content?.binary,
            tooBig: has ? typeof given === 'string' && Buffer.byteLength(given) > MAX_FILE : !!content?.tooBig,
            add: 0, del: 0, lines: [], change: (has ? given != null : content) ? (isUnknown ? 'Changed' : 'Modified') : 'Added'
          };
          markDirty(p);
        }
      }
      return;
    }

    case 'PostToolUse':
    case 'PostToolUseFailure': {
      const r = currentRequest(p, ev.session_id, agent);
      if (!r.usage) r.usage = [];
      if (!r.transcriptPath && ev.transcript_path) r.transcriptPath = ev.transcript_path;
      const tool = ev.tool_name || 'Tool';
      recordToolUsage(r, tool, ev.tool_input, name === 'PostToolUseFailure');
      const abss = filePathsOf(ev.tool_input).map((fp) => path.resolve(cwd, fp));
      const isEdit = EDIT_TOOLS.has(tool) && abss.length > 0;
      let note = name === 'PostToolUseFailure' ? short(`Failed: ${ev.error || ev.tool_response?.error || 'error'}`) : noteOf(tool, ev.tool_response);
      let k = kindOf(tool);
      if (isEdit && name === 'PostToolUse') {
        let ta = 0, td = 0, known = true, counted = false, created = false;
        for (const abs of abss) {
          const entry = r.files[abs];
          if (entry) computeFileDiff(entry, abs);
          const key = `${ev.tool_use_id}\0${abs}`;
          const before = ev.tool_use_id && preEdit.has(key) ? preEdit.get(key) : undefined;
          if (ev.tool_use_id) preEdit.delete(key);
          const after = readFileSafe(abs)?.text ?? null;
          if (before === undefined) known = false;
          else if (before != null || after != null) { const [a, d] = lineCounts(before, after); ta += a; td += d; counted = true; }
          // undefined = no pre-edit content seen; only an explicitly unknown before rules out "created"
          if (tool === 'Write' && (before === null || (before === undefined && !entry?.beforeUnknown))) created = true;
        }
        if (known && counted) note = `+${ta} −${td}`;
        if (tool === 'Write') k = created ? 'CREATE' : 'EDIT';
      }
      r.timeline.push({
        t: now(), k, tool,
        target: targetOf(tool, ev.tool_input, abss.length ? abss.map((a) => relPath(p, a)).join(', ') : null),
        note, failed: name === 'PostToolUseFailure'
      });
      markDirty(p);
      return;
    }

    case 'Stop': {
      const r = [...p.requests].reverse().find((x) => x.sessionId === ev.session_id && x.status === 'running');
      if (!r) return;
      if (!r.transcriptPath && ev.transcript_path) r.transcriptPath = ev.transcript_path;
      // stepwise_interrupted: the agent reported an aborted or failed turn
      // stepwise_after: { [absPath]: string | null }, the content to diff against instead of the disk
      const after = ev.stepwise_after && typeof ev.stepwise_after === 'object' ? ev.stepwise_after : null;
      finishRequest(p, r, { lastMessage: ev.last_assistant_message || '', interrupted: ev.stepwise_interrupted === true, after });
      // stepwise_skip_tests: the request ended because another agent took over; don't test its half-done work
      if (ev.stepwise_interrupted === true || ev.stepwise_skip_tests === true) return;
      const cfg = readConfig(p.cwd);
      const codeChanged = Object.values(r.files).some((f) => !/\.(md|txt)$/i.test(f.rel));
      if (cfg.runTestsAfterEachRequest && codeChanged) startTestRun(p, r.id);
      return;
    }

    default:
      return;
  }
}
