import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Empty } from './ui.jsx';
import Docs from './Docs.jsx';
import ClaudeSetup from './ClaudeSetup.jsx';
import { agentName, primaryAgentName, visibleView, commandIn } from './agents.js';

// ---------- helpers ----------
// localStorage can throw (private windows, blocked site data); preferences are optional.
const store = {
  get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* ignore */ } }
};
const fmtTime = (t) => (t ? new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '');
const fmtDur = (a, b) => {
  if (!a) return '';
  const s = Math.max(0, Math.round(((b || Date.now()) - a) / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
};
const filesText = (files) => {
  if (!files.length) return 'No files changed';
  const a = files.reduce((s, f) => s + f.add, 0);
  const d = files.reduce((s, f) => s + f.del, 0);
  return `${files.length} ${files.length === 1 ? 'file' : 'files'} · +${a} −${d}`;
};
const testText = (t) => {
  if (!t) return null;
  if (t.status === 'running') return 'Tests running…';
  if (t.total == null) return t.status === 'passed' ? 'Tests passed' : 'Tests failed';
  return `${t.passed}/${t.total} passing${t.failed ? ` · ${t.failed} failing` : ''}`;
};
const testCls = (t) => (!t ? 'chip' : t.status === 'running' ? 'chip warn' : t.status === 'passed' ? 'chip ok' : 'chip bad');
const fmtTokens = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n || 0));
const fmtCost = (c) => (c == null ? '' : c < 0.01 ? '<$0.01' : `$${c.toFixed(2)}`);
const tokensText = (t) => (t ? `${fmtTokens(t.input + t.cacheWrite + t.cacheRead)} in · ${fmtTokens(t.output)} out` : '');
const COST_NOTE = 'Estimated at API list prices from the session transcript. Subagent tokens are not included.';

// Markdown for a PR description, from one request or every request on a plan step.
function prMarkdown(reqs, plan, stepN) {
  const step = stepN != null ? plan?.steps.find((s) => s.n === stepN) : null;
  const title = step ? `Step ${step.n}: ${step.title}` : reqs[0].prompt.split('\n')[0].slice(0, 100);
  const out = [`## ${title}`, ''];
  if (plan?.goal) out.push(`Part of: ${plan.goal}`, '');
  const summaries = reqs.map((r) => r.summary).filter(Boolean);
  if (summaries.length) out.push('### Summary', ...summaries, '');
  const decisions = reqs.flatMap((r) => r.decisions);
  if (decisions.length) out.push('### Decisions and assumptions', ...decisions.map((d) => `- ${d}`), '');
  const files = new Map(); // oldest request first, so "Added" sticks
  for (const r of [...reqs].reverse()) for (const f of r.files) {
    const prev = files.get(f.path);
    files.set(f.path, { ...f, add: (prev?.add || 0) + f.add, del: (prev?.del || 0) + f.del, change: prev?.change === 'Added' ? 'Added' : f.change });
  }
  if (files.size) {
    out.push('### Files changed');
    for (const f of files.values()) out.push(`- \`${f.path}\` — ${f.change.toLowerCase()} (+${f.add} −${f.del})${f.scope === 'outside-plan' ? ' **outside the plan**' : ''}`);
    out.push('');
  }
  if (step?.criteria.length) {
    out.push('### Acceptance criteria');
    for (const c of step.criteria) out.push(`- [${c.status === 'passing' ? 'x' : ' '}] ${c.text}${c.test ? ` (test: ${c.test})` : ''}${c.status === 'failing' ? ' — **failing**' : ''}`);
    out.push('');
  }
  const test = reqs.find((r) => r.test && r.test.status !== 'running')?.test;
  if (test) out.push('### Tests', testText(test), '');
  return out.join('\n').trim() + '\n';
}

const STEP_CHIP = { done: 'chip ok', next: 'chip info', 'in-progress': 'chip warn', blocked: 'chip bad', pending: 'chip' };
const STEP_LABEL = { done: 'Done', next: 'Next', 'in-progress': 'In progress', blocked: 'Blocked', pending: 'Pending' };
const CRIT = {
  passing: ['chip ok', 'Passing'], failing: ['chip bad', 'Failing'],
  'no-test': ['chip', 'No test linked'], 'not-run': ['chip', 'Not run yet']
};

const USAGE_TYPES = [
  ['skill', 'Skills', 'skill', 'skills'], ['agent', 'Subagents', 'agent', 'agents'],
  ['command', 'Commands', 'command', 'commands'], ['hook', 'Hooks that reported back', 'hook', 'hooks']
];
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const usageText = (usage = []) => USAGE_TYPES
  .map(([t, , one, many]) => [usage.filter((u) => u.type === t).reduce((a, u) => a + u.count, 0), one, many])
  .filter(([n]) => n > 0).map(([n, one, many]) => plural(n, one, many)).join(' · ');

const docsText = (d) => {
  if (!d) return '';
  const parts = [d.specs.length && plural(d.specs.length, 'spec', 'specs'), d.adrs.filter((a) => !a.template).length && plural(d.adrs.filter((a) => !a.template).length, 'ADR', 'ADRs'), d.progress && 'progress'].filter(Boolean);
  return parts.length ? parts.join(' · ') : d.other.length ? plural(d.other.length, 'doc', 'docs') : 'No docs/ yet';
};
const setupText = (inv) => (inv ? [plural(inv.skills.length, 'skill', 'skills'), plural(inv.agents.length, 'agent', 'agents'), plural(inv.hooks.length, 'hook', 'hooks')].join(' · ') : '');

async function api(path, opts) {
  const res = await fetch(path, opts);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || res.statusText);
  return body;
}

// ---------- app ----------
export default function App() {
  const [projects, setProjects] = useState(null);
  const [pid, setPid] = useState(() => store.get('stepwise.project') || '');
  const [data, setData] = useState(null);
  const [view, setView] = useState(() => store.get('stepwise.view') || 'activity');
  const [error, setError] = useState('');
  const [, tick] = useState(0);

  const loadProjects = useCallback(async () => {
    try {
      const list = await api('/api/projects');
      setProjects(list);
      setError('');
      setPid((cur) => (cur && list.some((p) => p.id === cur) ? cur : list[0]?.id || ''));
    } catch {
      setError('Can’t reach the Stepwise server on port 4317. Is `npm run dev` running?');
    }
  }, []);

  const loadProject = useCallback(async (id) => {
    if (!id) return;
    try { setData(await api(`/api/projects/${id}`)); setError(''); } catch (e) { setError(e.message); }
  }, []);

  useEffect(() => { loadProjects(); }, [loadProjects]);
  useEffect(() => { if (pid) { store.set('stepwise.project', pid); loadProject(pid); } }, [pid, loadProject]);
  useEffect(() => { store.set('stepwise.view', view); }, [view]);

  // live updates
  const pidRef = useRef(pid);
  pidRef.current = pid;
  useEffect(() => {
    let timer;
    const es = new EventSource('/api/stream');
    const refresh = (e) => {
      const { id } = JSON.parse(e.data || '{}');
      if (id && id !== pidRef.current && e.type === 'files') return;
      clearTimeout(timer);
      timer = setTimeout(() => { loadProjects(); loadProject(pidRef.current); }, 250);
    };
    es.addEventListener('change', refresh);
    es.addEventListener('files', refresh);
    es.onerror = () => {};
    return () => { es.close(); clearTimeout(timer); };
  }, [loadProjects, loadProject]);

  // "<agent> is waiting" alerts: tab title, plus a desktop notification if allowed
  const attention = data?.attention;
  const lastAlert = useRef(0);
  useEffect(() => {
    document.title = attention ? `(!) ${data?.name} — Stepwise` : 'Stepwise';
    if (!attention || attention.t <= lastAlert.current) return;
    lastAlert.current = attention.t;
    try {
      if (alertsOnRef.current && 'Notification' in window && Notification.permission === 'granted') new Notification(`${agentName(attention.agent)} is waiting · ${data?.name}`, { body: attention.message, tag: 'stepwise-attention' });
    } catch { /* notifications unavailable */ }
  }, [attention, data?.name]);
  // A page can't revoke the browser's notification permission, so "off" is Stepwise's own switch.
  const [notifPerm, setNotifPerm] = useState(() => ('Notification' in window ? Notification.permission : 'unsupported'));
  const [alertsOn, setAlertsOn] = useState(() => store.get('stepwise.alerts') !== 'off');
  const alertsOnRef = useRef(alertsOn);
  alertsOnRef.current = alertsOn;
  const setAlerts = (on) => { setAlertsOn(on); store.set('stepwise.alerts', on ? 'on' : 'off'); };
  const enableAlerts = async () => {
    try { const perm = await Notification.requestPermission(); setNotifPerm(perm); if (perm === 'granted') setAlerts(true); } catch { /* ignore */ }
  };

  const [theme, setTheme] = useState(() => store.get('stepwise.theme') || 'system');
  useEffect(() => {
    if (theme === 'system') document.documentElement.removeAttribute('data-theme');
    else document.documentElement.setAttribute('data-theme', theme);
    store.set('stepwise.theme', theme);
  }, [theme]);

  // keep "running for 12s" counters moving
  useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 1000); return () => clearInterval(t); }, []);

  if (projects && projects.length === 0) return <Welcome error={error} />;

  const iv = data?.interview;
  const plan = data?.plan;
  const lastRun = data?.testRuns?.find((t) => t.status !== 'running') || data?.testRuns?.[0];
  const shown = visibleView(view, data);
  const nav = [
    { id: 'interview', num: '01', label: 'Interview', sub: iv ? `${iv.questions.filter((q) => q.a).length} answered · ${iv.questions.filter((q) => !q.a).length} open` : 'Not started' },
    { id: 'plan', num: '02', label: 'Plan', sub: plan ? `${plan.steps.filter((s) => s.status === 'done').length} of ${plan.steps.length} steps done` : 'No PLAN.md yet' },
    { id: 'activity', num: '03', label: 'Activity', sub: data ? `${plural(data.requests.length, 'request', 'requests')}${data.totals?.all.requests ? ` · ${fmtCost(data.totals.all.cost)}` : ''}` : '' },
    { id: 'tests', num: '04', label: 'Tests', sub: lastRun ? testText(lastRun) : data?.config?.testCommand ? 'No runs yet' : 'No test command set' },
    { id: 'docs', num: '05', label: 'Docs', sub: docsText(data?.docs) },
    ...(data?.hasClaudeConfig ? [{ id: 'setup', num: '06', label: 'Claude setup', sub: setupText(data?.inventory) }] : [])
  ];

  const runTests = async () => { try { setData(await api(`/api/projects/${pid}/tests`, { method: 'POST' })); } catch (e) { alert(e.message); } };

  return (
    <div className="app">
      <header className="topbar">
        <div className="row wrap" style={{ gap: '10px 16px' }}>
          <div className="row" style={{ gap: 10 }}>
            <div className="logo" aria-hidden="true">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="var(--ground)" strokeWidth="2.2" strokeLinecap="round"><path d="M4 6h16" /><path d="M4 12h10" /><path d="M4 18h6" /></svg>
            </div>
            <span style={{ fontWeight: 700 }}>Stepwise</span>
          </div>
          <label className="row" style={{ gap: 8 }}>
            <span className="muted" style={{ fontSize: 13 }}>Project</span>
            <select value={pid} onChange={(e) => setPid(e.target.value)}>
              {(projects || []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </label>
          {data && <span className="chip mono" title={data.cwd}>{data.cwd}</span>}
        </div>
        <div className="row wrap" style={{ gap: 10 }}>
          {attention && <span className="chip warn" role="status" title={attention.message}>{agentName(attention.agent)} is waiting: {attention.message.length > 60 ? attention.message.slice(0, 59) + '…' : attention.message}</span>}
          {notifPerm === 'default' && <button className="btn" type="button" onClick={enableAlerts} title="Get a desktop notification when your agent needs permission or input">Enable alerts</button>}
          {notifPerm === 'granted' && (
            <button className="btn" type="button" aria-pressed={alertsOn} onClick={() => setAlerts(!alertsOn)}
              title={alertsOn ? 'Desktop notifications are on. Click to turn them off.' : 'Desktop notifications are off. Click to turn them on.'}>
              {alertsOn ? 'Alerts on' : 'Alerts off'}
            </button>
          )}
          {notifPerm === 'denied' && <span className="chip" title="Notifications are blocked for this site. Allow them in the browser's site settings to use alerts.">Alerts blocked by browser</span>}
          <label className="row" style={{ gap: 8 }}>
            <span className="muted" style={{ fontSize: 13 }}>Theme</span>
            <select value={theme} onChange={(e) => setTheme(e.target.value)}>
              <option value="system">System</option>
              <option value="light">Light</option>
              <option value="dark">Dark</option>
            </select>
          </label>
          {data && <AgentState agent={data.agent} />}
          <button className="btn" type="button" onClick={runTests} disabled={!data?.config?.testCommand || data?.agent?.state === 'testing'}>Run tests</button>
        </div>
      </header>
      {error && <div style={{ padding: '10px 24px', background: 'var(--bad-bg)', color: 'var(--bad-ink)', fontSize: 14 }}>{error}</div>}
      <div className="layout">
        <nav className="sidebar" aria-label="Workflow">
          <p className="lbl" style={{ padding: '0 12px 6px' }}>Workflow</p>
          {nav.map((n) => (
            <button key={n.id} type="button" className={`nav ${shown === n.id ? 'on' : ''}`} onClick={() => setView(n.id)}>
              <span className="title"><span className="mono" style={{ fontSize: 12, opacity: 0.75 }}>{n.num}</span>{n.label}</span>
              <span className="sub">{n.sub}</span>
            </button>
          ))}
          <div className="card stack" style={{ marginTop: 14, padding: 14, gap: 8 }}>
            <p className="lbl">In {primaryAgentName(data)}</p>
            <ul className="cmds">
              {[
                commandIn(data, 'interview', '<feature>'),
                commandIn(data, 'plan'),
                commandIn(data, 'step', '1'),
                commandIn(data, 'spec', '<feature>'),
                commandIn(data, 'adr', '<decision>'),
                commandIn(data, 'progress')
              ].map((c) => <li key={c}><code className="mono">{c}</code></li>)}
            </ul>
          </div>
        </nav>
        <main className="main">
          {!data ? <div className="card empty muted">Loading…</div> : (
            <>
              {shown === 'interview' && <Interview data={data} onSaved={setData} />}
              {shown === 'plan' && <Plan data={data} goActivity={() => setView('activity')} />}
              {shown === 'activity' && <Activity data={data} />}
              {shown === 'tests' && <Tests data={data} onRun={runTests} />}
              {shown === 'docs' && <Docs data={data} goView={setView} />}
              {shown === 'setup' && <ClaudeSetup data={data} />}
            </>
          )}
        </main>
      </div>
    </div>
  );
}

function AgentState({ agent }) {
  const text = agent.state === 'working' ? `Working on request #${agent.request} · ${fmtDur(agent.since)}`
    : agent.state === 'testing' ? `Running tests · ${fmtDur(agent.since)}` : 'Idle';
  return <span className="row" style={{ gap: 8, fontSize: 13, color: 'var(--note)' }}><span className={`pulse ${agent.state}`} aria-hidden="true" />{text}</span>;
}

function Welcome({ error }) {
  return (
    <div className="app">
      <div className="layout" style={{ justifyContent: 'center' }}>
        <div className="card empty" style={{ maxWidth: 640 }}>
          <h1 style={{ fontSize: 24 }}>No activity yet</h1>
          {error && <p style={{ color: 'var(--bad-ink)', margin: 0 }}>{error}</p>}
          <p style={{ margin: 0, lineHeight: 1.6 }}>Connect a project, then use your coding agent in it as usual. Requests appear here as they happen.</p>
          <pre className="out mono">{`npm run setup -- /path/to/your/project\n# then start your agent in that project, e.g. claude or codex`}</pre>
          <p style={{ margin: 0, lineHeight: 1.6 }}>Or replay a sample session: <code className="mono">npm run demo</code></p>
        </div>
      </div>
    </div>
  );
}

// ---------- Interview ----------
function Interview({ data, onSaved }) {
  const iv = data.interview;
  const [drafts, setDrafts] = useState({});
  const [saving, setSaving] = useState('');
  const [editing, setEditing] = useState({}); // qid -> true while changing a saved answer
  if (!iv) return <Empty title="No interview yet">In {primaryAgentName(data)}, run <code className="mono">{commandIn(data, 'interview', '<what you want to build>')}</code>. The agent reads the code and writes its questions to <code className="mono">INTERVIEW.md</code>; you answer them here.</Empty>;

  const save = async (qid, answer = drafts[qid]) => {
    setSaving(qid);
    try {
      onSaved(await api(`/api/projects/${data.id}/answer`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ qid, answer }) }));
      setDrafts((d) => ({ ...d, [qid]: '' }));
      setEditing((e) => ({ ...e, [qid]: false }));
    } catch (e) { alert(e.message); }
    setSaving('');
  };
  const startEdit = (q) => { setDrafts((d) => ({ ...d, [q.id]: q.a })); setEditing((e) => ({ ...e, [q.id]: true })); };
  const cancelEdit = (qid) => { setDrafts((d) => ({ ...d, [qid]: '' })); setEditing((e) => ({ ...e, [qid]: false })); };
  const clear = (qid) => { if (confirm(`Clear your answer to ${qid}? It will show as open again.`)) save(qid, ''); };
  const open = iv.questions.filter((q) => !q.a).length;

  return (
    <section className="stack" style={{ gap: 20 }} aria-label="Interview">
      <div className="row wrap" style={{ justifyContent: 'space-between', alignItems: 'flex-end', gap: 12 }}>
        <div>
          <p className="lbl">Interview</p>
          <h1 style={{ fontSize: 26, marginTop: 6 }}>{iv.topic || 'Interview'}</h1>
        </div>
        <span className={open ? 'chip warn' : 'chip ok'}>{open ? `${open} open — answer, then run ${commandIn(data, 'plan')}` : `All answered — run ${commandIn(data, 'plan')} in ${primaryAgentName(data)}`}</span>
      </div>
      <div className="split">
        <div className="stack" style={{ flex: '999 1 460px', minWidth: 0, gap: 12 }}>
          {iv.questions.map((q) => (
            <div key={q.id} className="card stack" style={{ padding: '16px 18px', gap: 10, ...(q.a ? {} : { borderColor: 'var(--accent)', boxShadow: '0 0 0 1px var(--accent)' }) }}>
              <div className="row" style={{ gap: 10, alignItems: 'baseline' }}>
                <span className={`chip mono ${q.a ? '' : 'info'}`}>{q.id}</span>
                <span style={{ fontWeight: 600, fontSize: 15 }}>{q.q}</span>
              </div>
              {q.why && <p className="note" style={{ margin: 0 }}>Why it matters: {q.why}</p>}
              {q.a && !editing[q.id] ? (
                <div className="row wrap" style={{ gap: 10, alignItems: 'baseline' }}>
                  <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--muted)', minWidth: 34 }}>You</span>
                  <span style={{ fontSize: 15, lineHeight: 1.5, flex: '1 1 240px', minWidth: 0, overflowWrap: 'anywhere' }}>{q.a}</span>
                  <span className="row" style={{ gap: 6, marginLeft: 'auto' }}>
                    <button className="btn sm" type="button" onClick={() => startEdit(q)} aria-label={`Edit answer to ${q.id}`}>Edit</button>
                    <button className="btn sm ghost" type="button" onClick={() => clear(q.id)} disabled={saving === q.id} aria-label={`Clear answer to ${q.id}`}>Clear</button>
                  </span>
                </div>
              ) : (
                <div className="stack" style={{ gap: 8 }}>
                  <label htmlFor={`a-${q.id}`} style={{ fontSize: 13, fontWeight: 600 }}>{editing[q.id] ? 'Change your answer' : 'Your answer'}</label>
                  <textarea id={`a-${q.id}`} rows={2} autoFocus={!!editing[q.id]} value={drafts[q.id] || ''} onChange={(e) => setDrafts((d) => ({ ...d, [q.id]: e.target.value }))}
                    onKeyDown={(e) => { if (e.key === 'Escape' && editing[q.id]) cancelEdit(q.id); if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && drafts[q.id]?.trim()) save(q.id); }}
                    placeholder="Type an answer…" />
                  <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
                    {editing[q.id] && <button className="btn" type="button" onClick={() => cancelEdit(q.id)}>Cancel</button>}
                    <button className="btn primary" type="button" disabled={!drafts[q.id]?.trim() || saving === q.id || (editing[q.id] && drafts[q.id].trim() === q.a)} onClick={() => save(q.id)}>{saving === q.id ? 'Saving…' : 'Save to INTERVIEW.md'}</button>
                  </div>
                </div>
              )}
            </div>
          ))}
        </div>
        <aside className="card stack" style={{ flex: '1 1 300px', padding: 18, gap: 16 }} aria-label="What the AI understood">
          <p className="lbl">What the AI understood</p>
          {iv.understood.length === 0 && <p className="muted" style={{ margin: 0, fontSize: 14 }}>Nothing recorded yet.</p>}
          {iv.understood.map((u, i) => (
            <div key={i} className="row" style={{ gap: 10, alignItems: 'baseline', fontSize: 14, lineHeight: 1.45 }}>
              {u.src && <span className="chip sm mono">{u.src}</span>}<span>{u.text}</span>
            </div>
          ))}
          {iv.outOfScope.length > 0 && (
            <div className="stack" style={{ borderTop: '1px solid var(--line-soft)', paddingTop: 14, gap: 6 }}>
              <p className="lbl">Out of scope</p>
              {iv.outOfScope.map((o, i) => <span key={i} style={{ fontSize: 14 }}>{o}</span>)}
            </div>
          )}
        </aside>
      </div>
    </section>
  );
}

// ---------- Plan ----------
function Plan({ data, goActivity }) {
  const plan = data.plan;
  const firstOpen = plan?.steps.find((s) => s.status !== 'done')?.n ?? plan?.steps[0]?.n;
  const [sel, setSel] = useState(firstOpen);
  if (!plan) return <Empty title="No plan yet">After the interview, run <code className="mono">{commandIn(data, 'plan')}</code> in {primaryAgentName(data)}. It writes <code className="mono">PLAN.md</code> with steps, the files each step may touch, and the tests that prove each step works.</Empty>;
  const step = plan.steps.find((s) => s.n === sel) || plan.steps[0];
  const done = plan.steps.filter((s) => s.status === 'done').length;

  return (
    <section className="stack" style={{ gap: 20 }} aria-label="Plan">
      <div className="card row wrap" style={{ padding: 20, justifyContent: 'space-between', gap: 16, alignItems: 'flex-end' }}>
        <div className="stack" style={{ gap: 8, minWidth: 0, flex: '1 1 320px' }}>
          <p className="lbl">Plan</p>
          <h1 style={{ fontSize: 26 }}>{plan.goal || 'Plan'}</h1>
          <div className="row wrap" style={{ gap: 8 }}>
            <span className="chip ok">{done} of {plan.steps.length} steps done</span>
            {plan.outOfScope && <span className="chip multiline">Out of scope: {plan.outOfScope}</span>}
          </div>
        </div>
        {step && step.status !== 'done' && <span className="muted" style={{ fontSize: 14 }}>Next: run <code className="mono">{commandIn(data, 'step', String(plan.steps.find((s) => s.status !== 'done')?.n))}</code></span>}
      </div>
      {step ? (
        <div className="split">
          <div className="list">
            {plan.steps.map((s) => (
              <button key={s.n} type="button" className={`sel ${s.n === step.n ? 'on' : ''}`} onClick={() => setSel(s.n)}>
                <span className="row" style={{ justifyContent: 'space-between', width: '100%', gap: 10 }}>
                  <span className="mono muted" style={{ fontSize: 13 }}>Step {s.n}</span>
                  <span className={STEP_CHIP[s.status]}>{STEP_LABEL[s.status]}</span>
                </span>
                <span style={{ fontWeight: 600, fontSize: 15, lineHeight: 1.35 }}>{s.title}</span>
                <span className="muted" style={{ fontSize: 13 }}>{plural(s.criteria.length, 'criterion', 'criteria')} · {plural(s.files.length, 'file', 'files')} · {plural(s.requests.length, 'request', 'requests')}{data.totals?.steps[s.n] ? ` · ${fmtCost(data.totals.steps[s.n].cost)}` : ''}</span>
              </button>
            ))}
          </div>
          <div className="detail card" style={{ padding: 20, gap: 18 }}>
            <div className="row wrap" style={{ gap: 10, justifyContent: 'space-between' }}>
              <h2 style={{ fontSize: 20 }}>Step {step.n} · {step.title}</h2>
              <span className={STEP_CHIP[step.status]}>{STEP_LABEL[step.status]}</span>
            </div>
            {step.description && <p style={{ margin: 0, fontSize: 15, lineHeight: 1.55, color: 'var(--ink-2)' }}>{step.description}</p>}
            <div className="stack" style={{ gap: 8 }}>
              <p className="lbl">Acceptance criteria → tests</p>
              {step.criteria.length === 0 && <span className="muted" style={{ fontSize: 14 }}>None listed.</span>}
              {step.criteria.map((c, i) => (
                <div key={i} className="crit">
                  <span style={{ fontSize: 14, flex: '1 1 220px' }}>{c.text}</span>
                  {c.test && <span className="mono muted" style={{ fontSize: 12 }}>{c.test}</span>}
                  <span className={CRIT[c.status][0]}>{CRIT[c.status][1]}</span>
                </div>
              ))}
            </div>
            <div className="row wrap" style={{ gap: 24, alignItems: 'flex-start' }}>
              <div className="stack" style={{ flex: '1 1 220px', gap: 8 }}>
                <p className="lbl">Files it may touch</p>
                {step.files.length === 0 && <span className="muted" style={{ fontSize: 14 }}>None listed.</span>}
                {step.files.map((f) => <span key={f} className="mono" style={{ fontSize: 13 }}>{f}</span>)}
              </div>
              <div className="stack" style={{ flex: '1 1 220px', gap: 8 }}>
                <p className="lbl">Requests on this step</p>
                {step.requests.length === 0 ? <span className="muted" style={{ fontSize: 14 }}>Not started</span> : (
                  <div className="row wrap" style={{ gap: 6 }}>
                    {step.requests.map((r) => <button key={r.id} type="button" className="chip info" style={{ border: 0, cursor: 'pointer' }} onClick={goActivity}>#{r.n}</button>)}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      ) : <Empty title="PLAN.md has no steps">Steps must be headed <code className="mono">## Step 1: Title</code>.</Empty>}
    </section>
  );
}

// ---------- Activity ----------
function Activity({ data }) {
  const reqs = data.requests;
  const [selId, setSelId] = useState(null); // null = follow the newest request
  const [fileIdx, setFileIdx] = useState(0);
  const r = reqs.find((x) => x.id === selId) || reqs[0];
  useEffect(() => { setFileIdx(0); }, [r?.id]);
  if (!r) return <Empty title="No requests yet">Send a prompt in {primaryAgentName(data)} in <code className="mono">{data.cwd}</code>. Each prompt shows up here with every file it reads and changes.</Empty>;
  const file = r.files[Math.min(fileIdx, r.files.length - 1)];
  const showAgent = (x) => data.agents.length > 1 || x.agent !== 'claude';
  const clip = (t) => (t.length > 140 ? t.slice(0, 139) + '…' : t || '(empty prompt)');
  const promptText = (x) => (x.agent === 'watch' ? 'Watched changes — no prompt captured' : x.prompt);
  const status = r.status === 'running' ? ['chip info', `Working · ${fmtDur(r.startedAt)}`]
    : r.status === 'interrupted' ? ['chip warn', 'Interrupted'] : ['chip ok', 'Completed'];

  return (
    <section className="stack" style={{ gap: 20 }} aria-label="Activity">
      <div className="row wrap" style={{ justifyContent: 'space-between', alignItems: 'flex-end', gap: 12 }}>
        <div>
          <p className="lbl">Activity</p>
          <h1 style={{ fontSize: 26, marginTop: 6 }}>What the AI did on each request</h1>
        </div>
        {data.totals?.all.requests > 0 && (
          <span className="row wrap" style={{ gap: 8 }} title={COST_NOTE}>
            <span className="chip">Today {fmtCost(data.totals.today.cost) || '$0.00'}</span>
            <span className="chip">All time {fmtCost(data.totals.all.cost)} · {fmtTokens(data.totals.all.input + data.totals.all.output)} tokens</span>
          </span>
        )}
      </div>
      <div className="split">
        <div className="list">
          {reqs.map((x) => (
            <button key={x.id} type="button" className={`sel ${x.id === r.id ? 'on' : ''}`} onClick={() => setSelId(x.id)}>
              <span className="row muted" style={{ justifyContent: 'space-between', width: '100%', fontSize: 13 }}>
                <span className="mono" style={{ fontWeight: 600, color: 'var(--ink)' }}>#{x.n}</span><span>{fmtTime(x.startedAt)}</span>
              </span>
              <span style={{ fontSize: 14, fontWeight: 500, lineHeight: 1.4, overflowWrap: 'anywhere' }}>{clip(promptText(x))}</span>
              <span className="row wrap" style={{ gap: 6 }}>
                {showAgent(x) && <span className="chip sm">{agentName(x.agent)}</span>}
                {x.status === 'running' && <span className="chip info">Working</span>}
                {x.test && <span className={testCls(x.test)}>{testText(x.test)}</span>}
                {x.outsidePlan > 0 && <span className="chip bad">{x.outsidePlan} outside plan</span>}
                {x.tokens?.cost != null && <span className="chip sm" title={COST_NOTE}>{fmtCost(x.tokens.cost)}</span>}
                {x.usage?.some((u) => u.type !== 'hook') && <span className="chip sm">{usageText(x.usage.filter((u) => u.type !== 'hook'))}</span>}
                <span className="mono muted" style={{ fontSize: 12 }}>{filesText(x.files)}</span>
              </span>
            </button>
          ))}
        </div>
        <div className="detail">
          <div className="card stack" style={{ padding: 20, gap: 12 }}>
            <div className="row wrap" style={{ gap: 8 }}>
              <span className="chip mono">#{r.n}</span>
              {showAgent(r) && <span className="chip sm">{agentName(r.agent)}</span>}
              {r.step != null && <span className="chip info">Step {r.step}</span>}
              {r.kind === 'interview' && <span className="chip info">Interview</span>}
              {r.kind === 'plan' && <span className="chip info">Planning</span>}
              <span className="chip">{fmtDur(r.startedAt, r.endedAt)}</span>
              <span className={status[0]}>{status[1]}</span>
              {r.test && <span className={testCls(r.test)}>{testText(r.test)}</span>}
              {r.tokens && <span className="chip" title={`${COST_NOTE}\nModels: ${r.tokens.models.join(', ')}${r.tokens.partial ? '\nSome models have no price; add them under "prices" in .stepwise.json.' : ''}`}>{tokensText(r.tokens)}{r.tokens.cost != null ? ` · ${fmtCost(r.tokens.cost)}` : ''}</span>}
            </div>
            <PrButtons r={r} reqs={reqs} plan={data.plan} />
            <h2 style={{ fontSize: 19, lineHeight: 1.4, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{r.agent === 'watch' ? promptText(r) : `“${r.prompt}”`}</h2>
            {r.summary && (
              <div className="stack" style={{ gap: 6 }}>
                <p className="lbl">Summary</p>
                <p style={{ margin: 0, fontSize: 15, lineHeight: 1.55, whiteSpace: 'pre-wrap' }}>{r.summary}</p>
              </div>
            )}
            {r.decisions.length > 0 && (
              <div className="stack" style={{ gap: 6, padding: '12px 14px', background: 'var(--warn-soft)', borderRadius: 9 }}>
                <p className="lbl" style={{ color: 'var(--warn-ink)' }}>Decisions and assumptions</p>
                {r.decisions.map((d, i) => <p key={i} style={{ margin: 0, fontSize: 14, lineHeight: 1.5 }}>{d}</p>)}
              </div>
            )}
          </div>

          <UsageCard usage={r.usage || []} running={r.status === 'running'} />

          <div className="row wrap" style={{ gap: 16, alignItems: 'flex-start' }}>
            <div className="card stack" style={{ flex: '1 1 300px', minWidth: 0, padding: 18, gap: 4 }}>
              <p className="lbl" style={{ marginBottom: 8 }}>Step-by-step · {r.timeline.length} actions</p>
              {r.timeline.length === 0 && <span className="muted" style={{ fontSize: 14 }}>{r.status === 'running' ? 'Thinking…' : 'No tool calls — answered directly.'}</span>}
              {r.timeline.map((t, i) => (
                <div key={i} className="tl">
                  <div className="rail"><span className={`dot ${t.failed ? 'bad' : ''}`} aria-hidden="true" /><span className="bar" aria-hidden="true" /></div>
                  <div className="body">
                    <span className="row wrap" style={{ gap: 8 }}>
                      <span className={`chip mono ${['EDIT', 'CREATE', 'WRITE'].includes(t.k) ? 'info' : ''}`}>{t.k}</span>
                      <span className="mono" style={{ fontSize: 13, overflowWrap: 'anywhere' }}>{t.target}</span>
                    </span>
                    {t.note && <span className={`note ${t.failed || /\b[1-9]\d* failed/.test(t.note) ? 'bad' : / 0 failed/.test(t.note) ? 'ok' : ''}`}>{t.note}</span>}
                  </div>
                </div>
              ))}
            </div>
            <div className="card stack" style={{ flex: '1 1 320px', minWidth: 0, overflow: 'hidden' }}>
              <div className="row" style={{ padding: '18px 18px 12px', justifyContent: 'space-between', gap: 10 }}>
                <p className="lbl">Files changed</p>
                <span className="mono muted" style={{ fontSize: 12 }}>{filesText(r.files)}</span>
              </div>
              {r.files.length === 0 && <p className="muted" style={{ margin: 0, padding: '14px 18px 18px', borderTop: '1px solid var(--line-soft)', fontSize: 14 }}>No files changed in this request.</p>}
              {r.files.map((f, i) => (
                <button key={f.path} type="button" className={`file ${f === file ? 'on' : ''}`} onClick={() => setFileIdx(i)}>
                  <span className="mono" style={{ fontSize: 13, flex: '1 1 180px', minWidth: 0, overflowWrap: 'anywhere' }}>{f.path}</span>
                  <span className="chip sm">{f.change}</span>
                  {f.scope === 'in-plan' && <span className="chip sm ok">In plan</span>}
                  {f.scope === 'outside-plan' && <span className="chip sm bad">Outside plan</span>}
                  <span className="mono" style={{ fontSize: 12 }}><span style={{ color: 'var(--ok-ink)' }}>+{f.add}</span> <span style={{ color: 'var(--bad-ink)' }}>−{f.del}</span></span>
                </button>
              ))}
            </div>
          </div>

          {file && (
            <div className="card" style={{ overflow: 'hidden' }}>
              <div className="row wrap" style={{ padding: '14px 16px', borderBottom: '1px solid var(--line-soft)', justifyContent: 'space-between', gap: 10 }}>
                <span className="mono" style={{ fontSize: 13, fontWeight: 600 }}>{file.path}</span>
                {file.scope === 'outside-plan' && <span className="note bad">Not in {r.step != null ? `step ${r.step}'s` : 'the plan’s'} file list</span>}
              </div>
              {file.note ? <p className="muted" style={{ padding: 16, margin: 0 }}>{file.note}</p> : file.lines.length === 0 ? <p className="muted" style={{ padding: 16, margin: 0 }}>No net change.</p> : (
                <div className="diff mono">
                  {file.lines.map((l, i) => {
                    if (l.startsWith('@@')) return <div key={i} className="dl hunk"><span className="sign" /><span>{l}</span></div>;
                    const c = l[0];
                    return <div key={i} className={`dl ${c === '+' ? 'add' : c === '-' ? 'del' : ''}`}><span className="sign" aria-hidden="true">{c === '-' ? '−' : c === '+' ? '+' : ' '}</span><span>{l.slice(1)}</span></div>;
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

function PrButtons({ r, reqs, plan }) {
  const [state, setState] = useState(null); // { label, ok, text }
  useEffect(() => { setState(null); }, [r.id]);
  if (r.status === 'running') return null;
  const copy = async (label, text) => {
    try { await navigator.clipboard.writeText(text); setState({ label, ok: true }); }
    catch { setState({ label, ok: false, text }); } // clipboard blocked: show the text to copy by hand
  };
  const stepReqs = r.step != null ? reqs.filter((x) => x.step === r.step && x.status !== 'running') : [];
  return (
    <div className="stack" style={{ gap: 8 }}>
      <div className="row wrap" style={{ gap: 8 }}>
        <button className="btn" type="button" onClick={() => copy('request', prMarkdown([r], plan, null))}>{state?.ok && state.label === 'request' ? 'Copied' : 'Copy as PR description'}</button>
        {stepReqs.length > 1 && <button className="btn" type="button" onClick={() => copy('step', prMarkdown(stepReqs, plan, r.step))}>{state?.ok && state.label === 'step' ? 'Copied' : `Copy step ${r.step} (${stepReqs.length} requests)`}</button>}
      </div>
      {state && !state.ok && <textarea readOnly className="mono" rows={8} style={{ width: '100%', fontSize: 12 }} value={state.text} onFocus={(e) => e.target.select()} aria-label="PR description" />}
    </div>
  );
}

function UsageCard({ usage, running }) {
  const groups = USAGE_TYPES.map(([t, label]) => [t, label, usage.filter((u) => u.type === t)]).filter(([, , items]) => items.length);
  return (
    <div className="card stack" style={{ padding: 18, gap: 12 }} aria-label="Skills, hooks and agents used">
      <div className="row wrap" style={{ justifyContent: 'space-between', gap: 8 }}>
        <p className="lbl">Skills, hooks & agents used</p>
        {usage.length > 0 && <span className="mono muted" style={{ fontSize: 12 }}>{usageText(usage)}</span>}
      </div>
      {groups.length === 0 && <span className="muted" style={{ fontSize: 14 }}>{running ? 'Nothing yet. Hooks are read when the request finishes.' : 'None used in this request.'}</span>}
      {groups.map(([t, label, items]) => (
        <div key={t} className="stack" style={{ gap: 6 }}>
          <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--muted)' }}>{label}</span>
          <div className="row wrap" style={{ gap: 6 }}>
            {items.map((u) => {
              const title = [u.event && `Event: ${u.event}`, u.outcomes?.length && `Result: ${u.outcomes.join(', ')}`, ...(u.details || [])].filter(Boolean).join('\n');
              return (
                <span key={u.name} className={`chip usage ${u.failed ? 'bad' : `u-${t}`}`} title={title || undefined}>
                  <span className="mono">{t === 'command' ? `/${u.name}` : u.name}</span>
                  {u.count > 1 && <span style={{ opacity: 0.7 }}>×{u.count}</span>}
                  {u.failed > 0 && <span>{u.failed === u.count ? 'failed' : `${u.failed} failed`}</span>}
                </span>
              );
            })}
          </div>
          {t === 'agent' && items.some((u) => u.details?.length) && (
            <div className="stack" style={{ gap: 2 }}>
              {items.flatMap((u) => (u.details || []).map((d, i) => <span key={u.name + i} className="note"><span className="mono">{u.name}</span> · {d}</span>))}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

// ---------- Tests ----------
function Tests({ data, onRun }) {
  const runs = data.testRuns;
  const [selId, setSelId] = useState(null);
  const run = runs.find((t) => t.id === selId) || runs[0];
  const coverage = useMemo(() => (data.plan?.steps || []).flatMap((s) => s.criteria.map((c) => ({ ...c, step: s.n }))), [data.plan]);
  const reqN = (id) => data.requests.find((r) => r.id === id)?.n;

  if (!data.config.testCommand) {
    return <Empty title="No test command set">Add one to <code className="mono">.stepwise.json</code> in your project, e.g. <code className="mono">{'{ "testCommand": "npm test" }'}</code>. Tests then run after every request that changes code.</Empty>;
  }

  return (
    <section className="stack" style={{ gap: 20 }} aria-label="Tests">
      <div className="row wrap" style={{ justifyContent: 'space-between', alignItems: 'flex-end', gap: 12 }}>
        <div>
          <p className="lbl">Tests · <span className="mono" style={{ textTransform: 'none', letterSpacing: 0 }}>{data.config.testCommand}</span></p>
          <h1 style={{ fontSize: 26, marginTop: 6 }}>Every request that changes code ends with a test run</h1>
        </div>
        <button className="btn primary" type="button" onClick={onRun} disabled={data.agent.state === 'testing'}>Run all tests</button>
      </div>
      {!run ? <Empty title="No test runs yet">Tests run automatically when a request changes code, or press “Run all tests”.</Empty> : (
        <div className="split">
          <div className="list">
            {runs.map((t) => (
              <button key={t.id} type="button" className={`sel ${t.id === run.id ? 'on' : ''}`} onClick={() => setSelId(t.id)}>
                <span className="row muted" style={{ justifyContent: 'space-between', width: '100%', fontSize: 13 }}>
                  <span style={{ fontWeight: 600, color: 'var(--ink)' }}>{t.requestId ? `After request #${reqN(t.requestId)}` : 'Manual run'}</span>
                  <span>{fmtTime(t.startedAt)}</span>
                </span>
                <span className={testCls(t)} style={{ alignSelf: 'flex-start' }}>{testText(t)}</span>
              </button>
            ))}
          </div>
          <div className="detail">
            <div className="card stack" style={{ padding: 18, gap: 12 }}>
              <div className="row wrap" style={{ justifyContent: 'space-between', gap: 10 }}>
                <p className="lbl">{run.requestId ? `After request #${reqN(run.requestId)}` : 'Manual run'} · {fmtDur(run.startedAt, run.endedAt)}</p>
                <span className={testCls(run)}>{testText(run)}</span>
              </div>
              {run.failures?.length > 0 && (
                <div className="stack" style={{ gap: 6 }}>
                  <p className="lbl">Failing</p>
                  {run.failures.map((f) => <span key={f} className="mono note bad">{f}</span>)}
                </div>
              )}
              {run.status !== 'running' && (
                <details open={run.status === 'failed'}>
                  <summary style={{ cursor: 'pointer', fontSize: 14, fontWeight: 600, minHeight: 32 }}>Output (last 80 lines)</summary>
                  <pre className="out mono">{run.outputTail}</pre>
                </details>
              )}
            </div>
            {coverage.length > 0 && (
              <div className="card stack" style={{ padding: 18, gap: 10 }}>
                <p className="lbl">Plan coverage · latest run</p>
                {coverage.map((c, i) => (
                  <div key={i} className="crit">
                    <span className="chip sm mono">S{c.step}</span>
                    <span style={{ fontSize: 14, flex: '1 1 200px' }}>{c.text}</span>
                    {c.test && <span className="mono muted" style={{ fontSize: 12 }}>{c.test}</span>}
                    <span className={CRIT[c.status][0]}>{CRIT[c.status][1]}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
