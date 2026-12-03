// Stepwise server: receives Claude Code HTTP hooks on /hooks and serves the
// API (and, with --serve-ui, the built web app) on http://localhost:4317.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { handleHook, startTestRun, closeIdleRequests } from './hooks.js';
import { normalizeEvent } from './agents/index.js';
import { listProjects, getProject, onChange, DATA_DIR } from './store.js';
import { syncWatchedProjects } from './watcher.js';
import { readPlan, readInterview, readConfig, answerQuestion, matchesAny } from './projectFiles.js';
import { readDocs } from './docs.js';
import { readInventory } from './claudeConfig.js';
import { agentOf, agentsOf, hasClaudeConfig, attentionView } from './agentsView.js';

const PORT = Number(process.env.STEPWISE_PORT || 4317);
const HOST = '127.0.0.1';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');
const SERVE_UI = process.argv.includes('--serve-ui');

// STEPWISE_DEBUG_HOOKS=1: append every raw /hooks body to <DATA_DIR>/hook-debug.jsonl (stops at ~5 MB),
// to see what an agent really sends.
const DEBUG_MAX = 5 * 1024 * 1024;
function debugAppend(body) {
  if (process.env.STEPWISE_DEBUG_HOOKS !== '1') return;
  try {
    const file = path.join(DATA_DIR, 'hook-debug.jsonl');
    let size = 0;
    try { size = fs.statSync(file).size; } catch { /* not there yet */ }
    if (size >= DEBUG_MAX) return;
    fs.appendFileSync(file, `${JSON.stringify(String(body).slice(0, 100000))}\n`);
  } catch { /* debugging must never break /hooks */ }
}

const STRUCTURE_FILES = ['PLAN.md', 'INTERVIEW.md'];

function criterionStatus(c, lastRun) {
  if (!c.test) return 'no-test';
  if (!lastRun) return 'not-run';
  const t = c.test.toLowerCase();
  const failing = (lastRun.failures || []).some((f) => f.toLowerCase().includes(t) || t.includes(f.toLowerCase()));
  if (failing) return 'failing';
  if (lastRun.status === 'passed' || (lastRun.passed ?? 0) > 0) return 'passing';
  return 'not-run';
}

// Groups a request's usage events by type + name: [{ type, name, count, failed, outcome, detail }]
function groupUsage(usage = []) {
  const out = new Map();
  for (const u of usage) {
    const key = `${u.type}|${u.name}`;
    const g = out.get(key) || { type: u.type, name: u.name, event: u.event || '', count: 0, failed: 0, outcomes: [], details: [] };
    g.count++;
    if (u.failed) g.failed++;
    if (u.outcome && !g.outcomes.includes(u.outcome)) g.outcomes.push(u.outcome);
    if (u.detail && !g.details.includes(u.detail) && g.details.length < 5) g.details.push(u.detail);
    out.set(key, g);
  }
  return [...out.values()];
}

// Adds "used N times" to each inventory item, and lists what was used but isn't
// in the inventory (plugin skills, built-in agents, hooks that reported back).
function inventoryWithUsage(cwd, requests) {
  const inv = readInventory(cwd);
  const totals = new Map(); // `${type}|${name}` -> { count, lastUsedAt }
  for (const r of requests) {
    for (const u of r.usage || []) {
      const key = `${u.type}|${u.name}`;
      const t = totals.get(key) || { type: u.type, name: u.name, count: 0, lastUsedAt: 0 };
      t.count++;
      t.lastUsedAt = Math.max(t.lastUsedAt, u.t || r.startedAt);
      totals.set(key, t);
    }
  }
  const claimed = new Set();
  const take = (key) => { const t = totals.get(key); if (t) claimed.add(key); return t; };
  const sum = (...ts) => ts.filter(Boolean).reduce((a, t) => ({ uses: a.uses + t.count, lastUsedAt: Math.max(a.lastUsedAt, t.lastUsedAt) }), { uses: 0, lastUsedAt: 0 });
  // a skill can be invoked by the Skill tool or typed as /name
  for (const s of inv.skills) Object.assign(s, sum(take(`skill|${s.name}`), take(`command|${s.name}`)));
  for (const a of inv.agents) Object.assign(a, sum(take(`agent|${a.name}`)));
  for (const c of inv.commands) Object.assign(c, sum(take(`command|${c.name}`)));
  inv.otherUsed = [...totals.entries()].filter(([k]) => !claimed.has(k)).map(([, t]) => t)
    .sort((a, b) => a.type.localeCompare(b.type) || b.count - a.count);
  return inv;
}

// Token and cost totals: all time, today, and per plan step.
function totalsOf(requests) {
  const add = (a, t) => {
    a.requests++;
    a.input += t.input + t.cacheWrite + t.cacheRead; a.output += t.output;
    if (t.cost != null) a.cost += t.cost;
    if (t.partial) a.partial = true;
  };
  const blank = () => ({ requests: 0, input: 0, output: 0, cost: 0, partial: false });
  const all = blank(), today = blank(), steps = {};
  const midnight = new Date().setHours(0, 0, 0, 0);
  for (const r of requests) {
    if (!r.tokens) continue;
    add(all, r.tokens);
    if (r.startedAt >= midnight) add(today, r.tokens);
    if (r.step != null) add(steps[r.step] ||= blank(), r.tokens);
  }
  return { all, today, steps };
}

function view(p) {
  const config = readConfig(p.cwd);
  const plan = readPlan(p.cwd);
  const interview = readInterview(p.cwd);
  const runs = [...p.testRuns].reverse();
  const lastRun = runs.find((r) => r.status !== 'running') || null;

  const allPlanFiles = plan ? plan.steps.flatMap((s) => s.files) : [];
  const scopeFor = (r, rel) => {
    if (STRUCTURE_FILES.includes(rel)) return 'in-plan';
    if (!plan || plan.steps.length === 0) return 'no-plan';
    const step = r.step != null ? plan.steps.find((s) => s.n === r.step) : null;
    const allowed = step ? step.files : allPlanFiles;
    return matchesAny(rel, allowed) ? 'in-plan' : 'outside-plan';
  };

  const requests = [...p.requests].reverse().map((r) => {
    const files = Object.values(r.files).map((f) => ({
      path: f.rel, change: f.change, add: f.add, del: f.del, lines: f.lines, note: f.note || '',
      scope: scopeFor(r, f.rel)
    }));
    const run = r.testRunId ? p.testRuns.find((t) => t.id === r.testRunId) : null;
    return {
      id: r.id, n: r.n, agent: agentOf(r), prompt: r.prompt, kind: r.kind, step: r.step, status: r.status,
      startedAt: r.startedAt, endedAt: r.endedAt, summary: r.summary, decisions: r.decisions,
      timeline: r.timeline, files, usage: groupUsage(r.usage), tokens: r.tokens || null,
      outsidePlan: files.filter((f) => f.scope === 'outside-plan').length,
      test: run ? { id: run.id, status: run.status, passed: run.passed, failed: run.failed, total: run.total } : null
    };
  });

  let planView = null;
  if (plan) {
    planView = {
      goal: plan.goal, outOfScope: plan.outOfScope,
      steps: plan.steps.map((s) => ({
        ...s,
        criteria: s.criteria.map((c) => ({ ...c, status: criterionStatus(c, lastRun) })),
        requests: p.requests.filter((r) => r.step === s.n).map((r) => ({ id: r.id, n: r.n, status: r.status }))
      }))
    };
  }

  const agents = agentsOf(p.requests);
  const claude = hasClaudeConfig(p.cwd, agents);
  const open = p.requests.find((r) => r.status === 'running');
  const testing = p.testRuns.find((t) => t.status === 'running');
  return {
    id: p.id, name: p.name, cwd: p.cwd, config, plan: planView, interview,
    // Claude's skills, agents and hooks are only read for projects that show the Claude setup tab
    docs: readDocs(p.cwd), inventory: claude ? inventoryWithUsage(p.cwd, p.requests) : null,
    requests, testRuns: runs.map((t) => ({ ...t })), totals: totalsOf(p.requests), attention: attentionView(p.attention, p.requests),
    agents, hasClaudeConfig: claude,
    agent: open ? { state: 'working', since: open.startedAt, request: open.n } : testing ? { state: 'testing', since: testing.startedAt } : { state: 'idle' }
  };
}

const json = (res, code, body) => {
  res.writeHead(code, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
};

function readBody(req, limit = 20 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > limit) { reject(new Error('too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

const sseClients = new Set();
onChange((id) => {
  for (const res of sseClients) res.write(`event: change\ndata: ${JSON.stringify({ id })}\n\n`);
});
setInterval(() => { for (const res of sseClients) res.write(': ping\n\n'); }, 25000).unref();

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2' };

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const parts = url.pathname.split('/').filter(Boolean);
  try {
    // Claude Code HTTP hooks. Always answer 200 with an empty body so the agent is never blocked.
    if (req.method === 'POST' && url.pathname === '/hooks') {
      const body = await readBody(req);
      const agent = url.searchParams.get('agent') || 'claude';
      debugAppend(body);
      try {
        for (const ev of normalizeEvent(agent, JSON.parse(body))) {
          try { handleHook(ev, agent); } catch (e) { console.error(`[hook:${agent}]`, e.message); }
        }
      } catch (e) { console.error(`[hook:${agent}]`, e.message); }
      res.writeHead(200); res.end();
      return;
    }
    if (req.method === 'GET' && url.pathname === '/api/stream') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      res.write('retry: 2000\n\n');
      sseClients.add(res);
      req.on('close', () => sseClients.delete(res));
      return;
    }
    if (req.method === 'GET' && url.pathname === '/api/projects') {
      const list = listProjects().map((p) => ({
        id: p.id, name: p.name, cwd: p.cwd, requests: p.requests.length,
        lastAt: p.requests.at(-1)?.startedAt || p.createdAt
      })).sort((a, b) => b.lastAt - a.lastAt);
      return json(res, 200, list);
    }
    if (parts[0] === 'api' && parts[1] === 'projects' && parts[2]) {
      const p = getProject(parts[2]);
      if (!p) return json(res, 404, { error: 'Unknown project' });
      if (req.method === 'GET' && parts.length === 3) return json(res, 200, view(p));
      if (req.method === 'POST' && parts[3] === 'answer') {
        const { qid, answer } = JSON.parse(await readBody(req, 100000));
        if (!/^Q\d+$/i.test(qid || '')) return json(res, 400, { error: 'qid required' });
        answerQuestion(p.cwd, qid.toUpperCase(), String(answer ?? '')); // empty answer clears it
        return json(res, 200, view(p));
      }
      if (req.method === 'POST' && parts[3] === 'tests') {
        const run = await startTestRun(p, null);
        if (!run) return json(res, 400, { error: 'No testCommand in .stepwise.json' });
        return json(res, 200, view(p));
      }
    }
    if (SERVE_UI && req.method === 'GET') {
      let file = path.join(DIST, path.normalize(url.pathname).replace(/^(\.\.[/\\])+/, ''));
      if (!file.startsWith(DIST) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(DIST, 'index.html');
      if (fs.existsSync(file)) {
        res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
        fs.createReadStream(file).pipe(res);
        return;
      }
    }
    json(res, 404, { error: 'Not found' });
  } catch (e) {
    console.error(e);
    json(res, 500, { error: e.message });
  }
});

// Project files (PLAN.md, INTERVIEW.md) change outside hooks too; nudge clients every few seconds.
setInterval(() => { for (const p of listProjects()) for (const res of sseClients) res.write(`event: files\ndata: ${JSON.stringify({ id: p.id })}\n\n`); }, 4000).unref();

// Close requests whose agent never sent a stop event (agents with idleCloseMinutes).
setInterval(() => closeIdleRequests(Date.now()), 30_000).unref();

// Basic mode: watch the files of projects registered in watch-projects.json (setup --agent other).
const WATCH_REGISTRY = path.join(DATA_DIR, 'watch-projects.json');
const syncWatches = () => { try { syncWatchedProjects(WATCH_REGISTRY); } catch (e) { console.error('[watch]', e.message); } };
syncWatches();
setInterval(syncWatches, 4000).unref();

server.listen(PORT, HOST, () => {
  console.log(`Stepwise server on http://localhost:${PORT}  (hooks → POST /hooks)`);
  if (SERVE_UI) console.log(`UI: http://localhost:${PORT}`);
});
