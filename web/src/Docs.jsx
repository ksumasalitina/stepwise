import React, { useEffect, useState } from 'react';
import Markdown, { inline } from './Markdown.jsx';
import { Empty, fmtDate } from './ui.jsx';
import { primaryAgentName, commandIn } from './agents.js';

const SPEC_CHIP = { draft: 'chip', approved: 'chip info', implemented: 'chip ok', deprecated: 'chip warn' };
const ADR_CHIP = { proposed: 'chip warn', accepted: 'chip ok', superseded: 'chip', deprecated: 'chip', rejected: 'chip bad', template: 'chip' };
const PROGRESS_KIND = {
  done: ['chip ok', 'Done'], doing: ['chip info', 'In progress'], next: ['chip info', 'Next'],
  blocked: ['chip bad', 'Blocked'], question: ['chip warn', 'Open question'], note: ['chip', 'Note']
};
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const baseName = (f) => f.split('/').pop().replace(/\.md$/i, '').toLowerCase();
const adrLabel = (a) => (a.template ? 'Template' : a.n != null ? `ADR-${String(a.n).padStart(4, '0')}` : 'ADR');
const HIDDEN_FIELDS = new Set(['status', 'date', 'owner']);

// "Source: [[INTERVIEW]]" style header lines that aren't Status/Date
function Fields({ fields, onWikiLink }) {
  const rest = Object.entries(fields || {}).filter(([k]) => !HIDDEN_FIELDS.has(k));
  if (!rest.length) return null;
  return (
    <div className="stack" style={{ gap: 4 }}>
      {rest.map(([k, v]) => <span key={k} className="note"><strong style={{ fontWeight: 600 }}>{cap(k)}:</strong> {inline(v, onWikiLink)}</span>)}
    </div>
  );
}

function Sections({ sections, onWikiLink }) {
  return sections.map((s) => (
    <div key={s.title} className="stack" style={{ gap: 8 }}>
      <h3 style={{ fontSize: 16 }}>{s.title}</h3>
      {s.body.trim() ? <Markdown text={s.body} onWikiLink={onWikiLink} /> : <span className="muted" style={{ fontSize: 14 }}>Empty.</span>}
    </div>
  ));
}

function DocHead({ label, title, chips, file, updatedAt }) {
  return (
    <div className="stack" style={{ gap: 8 }}>
      <div className="row wrap" style={{ gap: 8 }}>
        {label && <span className="chip mono">{label}</span>}
        {chips}
      </div>
      <h2 style={{ fontSize: 21, lineHeight: 1.3, overflowWrap: 'anywhere' }}>{title}</h2>
      <span className="mono muted" style={{ fontSize: 12 }}>{file}{updatedAt ? ` · updated ${fmtDate(updatedAt)}` : ''}</span>
    </div>
  );
}

function SpecView({ s, onWikiLink }) {
  return (
    <div className="detail card" style={{ padding: 20, gap: 18 }}>
      <DocHead title={s.title} file={s.file} updatedAt={s.updatedAt} chips={<>
        <span className={SPEC_CHIP[s.status]}>{s.statusText ? cap(s.status) : 'No status'}</span>
        {s.owner && <span className="chip">Owner: {s.owner}</span>}
        {s.requirements.length > 0 && <span className="chip">{s.done}/{s.requirements.length} requirements met</span>}
      </>} />
      <Fields fields={s.fields} onWikiLink={onWikiLink} />
      {s.intro && <Markdown text={s.intro} onWikiLink={onWikiLink} />}
      {s.requirements.length > 0 && (
        <div className="stack" style={{ gap: 8 }}>
          <h3 style={{ fontSize: 16 }}>Requirements</h3>
          {s.requirements.map((r, i) => (
            <div key={i} className="crit">
              {r.id && <span className="chip sm mono">{r.id}</span>}
              <span style={{ fontSize: 14, flex: '1 1 220px' }}>{inline(r.text, onWikiLink)}</span>
              {r.test && <span className="mono muted" style={{ fontSize: 12 }}>{r.test}</span>}
              {r.hasBox && <span className={r.checked ? 'chip ok' : 'chip'}>{r.checked ? 'Met' : 'Open'}</span>}
            </div>
          ))}
        </div>
      )}
      <Sections sections={s.sections} onWikiLink={onWikiLink} />
    </div>
  );
}

function AdrView({ a, adrs, onWikiLink, select, agentLabel, adrCmd }) {
  const by = a.supersededBy != null ? adrs.find((x) => x.n === a.supersededBy) : null;
  return (
    <div className="detail card" style={{ padding: 20, gap: 18 }}>
      <DocHead label={adrLabel(a)} title={a.title} file={a.file} updatedAt={a.updatedAt} chips={<>
        {!a.template && <span className={ADR_CHIP[a.status]}>{cap(a.status)}</span>}
        {a.date && !a.template && <span className="chip">{a.date}</span>}
        {by && <button type="button" className="chip info" style={{ border: 0, cursor: 'pointer' }} onClick={() => select(by.file)}>Superseded by {adrLabel(by)}</button>}
      </>} />
      {a.template && <p className="note" style={{ margin: 0 }}>This is the template new ADRs are copied from. Run <code className="mono">{adrCmd}</code> in {agentLabel} to record one.</p>}
      <Fields fields={a.fields} onWikiLink={onWikiLink} />
      {a.intro && <Markdown text={a.intro} onWikiLink={onWikiLink} />}
      <Sections sections={a.sections} onWikiLink={onWikiLink} />
    </div>
  );
}

function ProgressView({ p, onWikiLink }) {
  return (
    <section className="stack" style={{ gap: 16 }}>
      <div className="card stack" style={{ padding: 20, gap: 10 }}>
        <DocHead title={p.title} file={p.file} updatedAt={p.updatedAt} />
        <Fields fields={p.fields} onWikiLink={onWikiLink} />
        {p.intro && <Markdown text={p.intro} onWikiLink={onWikiLink} />}
      </div>
      {p.board.length > 0 && (
        <div className="board">
          {p.board.map((col) => (
            <div key={col.title} className="card stack" style={{ padding: 16, gap: 10 }}>
              <div className="row" style={{ justifyContent: 'space-between', gap: 8 }}>
                <span className={PROGRESS_KIND[col.kind][0]}>{col.title}</span>
                <span className="muted mono" style={{ fontSize: 12 }}>{col.items.length}</span>
              </div>
              {col.items.length === 0 && !col.body.trim() && <span className="muted" style={{ fontSize: 14 }}>Nothing here.</span>}
              {col.items.map((it, i) => <div key={i} style={{ fontSize: 14, lineHeight: 1.45, paddingLeft: 12, borderLeft: '2px solid var(--line)' }}>{inline(it.text, onWikiLink)}</div>)}
              {col.body.trim() && <Markdown text={col.body} onWikiLink={onWikiLink} />}
            </div>
          ))}
        </div>
      )}
      {p.entries.length > 0 && (
        <div className="card stack" style={{ padding: 18, gap: 4 }}>
          <p className="lbl" style={{ marginBottom: 8 }}>Log</p>
          {p.entries.map((e, i) => (
            <div key={i} className="tl">
              <div className="rail"><span className="dot" aria-hidden="true" /><span className="bar" aria-hidden="true" /></div>
              <div className="body" style={{ gap: 8 }}>
                <span style={{ fontWeight: 600, fontSize: 15 }}>{e.title}</span>
                {e.items.map((it, j) => (
                  <div key={j} className="row" style={{ gap: 8, alignItems: 'baseline' }}>
                    <span className={`${PROGRESS_KIND[it.kind]?.[0] || 'chip'} sm`}>{PROGRESS_KIND[it.kind]?.[1] || it.kind}</span>
                    <span style={{ fontSize: 14, lineHeight: 1.45, minWidth: 0 }}>{inline(it.text, onWikiLink)}</span>
                  </div>
                ))}
                {e.body.trim() && <Markdown text={e.body} onWikiLink={onWikiLink} />}
              </div>
            </div>
          ))}
        </div>
      )}
      {p.board.length === 0 && p.entries.length === 0 && <Empty title="PROGRESS.md is empty">Add <code className="mono">## Done</code>, <code className="mono">## Next</code> and <code className="mono">## Blocked</code> sections, or dated <code className="mono">## YYYY-MM-DD</code> entries.</Empty>}
    </section>
  );
}

function OtherView({ d, onWikiLink }) {
  const body = d.raw.replace(/^\s*#\s+.+\n?/, ''); // title is shown above
  return (
    <div className="detail card" style={{ padding: 20, gap: 16 }}>
      <DocHead title={d.title} file={d.file} updatedAt={d.updatedAt} />
      <Markdown text={body} onWikiLink={onWikiLink} />
    </div>
  );
}

export default function Docs({ data, goView }) {
  const docs = data.docs || { specs: [], adrs: [], progress: null, other: [] };
  const tabs = [
    { id: 'specs', label: 'Specs', n: docs.specs.length },
    { id: 'adrs', label: 'ADRs', n: docs.adrs.filter((a) => !a.template).length },
    { id: 'progress', label: 'Progress', n: docs.progress ? null : 0 },
    { id: 'other', label: 'Other', n: docs.other.length }
  ];
  const [tab, setTab] = useState(() => { try { return localStorage.getItem('stepwise.docsTab') || 'specs'; } catch { return 'specs'; } });
  const [sel, setSel] = useState({}); // tab -> file
  useEffect(() => { try { localStorage.setItem('stepwise.docsTab', tab); } catch { /* ignore */ } }, [tab]);

  const all = [
    ...docs.specs.map((d) => ['specs', d.file]), ...docs.adrs.map((d) => ['adrs', d.file]),
    ...(docs.progress ? [['progress', docs.progress.file]] : []), ...docs.other.map((d) => ['other', d.file])
  ];
  const open = (t, file) => { setTab(t); if (file) setSel((s) => ({ ...s, [t]: file })); };
  const onWikiLink = (target) => {
    const name = baseName(target.split('#')[0]);
    const hit = all.find(([, f]) => baseName(f) === name || f.toLowerCase().endsWith(`${target.toLowerCase()}.md`));
    if (hit) return open(hit[0], hit[1]);
    if (name === 'interview') return goView('interview');
    if (name === 'plan') return goView('plan');
  };

  const nothing = !docs.specs.length && !docs.adrs.length && !docs.progress && !docs.other.length;
  if (nothing) {
    return (
      <Empty title="No docs yet">
        Stepwise shows <code className="mono">docs/SPEC.md</code> or <code className="mono">docs/specs/*.md</code>, <code className="mono">docs/adr/*.md</code>, <code className="mono">docs/PROGRESS.md</code> and any other <code className="mono">docs/*.md</code>.
        In {primaryAgentName(data)}, run <code className="mono">{commandIn(data, 'spec', '<feature>')}</code>, <code className="mono">{commandIn(data, 'adr', '<decision>')}</code> or <code className="mono">{commandIn(data, 'progress')}</code> to create them.
      </Empty>
    );
  }

  const listFor = { specs: docs.specs, adrs: docs.adrs, other: docs.other };
  const items = listFor[tab] || [];
  const cur = items.find((d) => d.file === sel[tab]) || items[0];

  return (
    <section className="stack" style={{ gap: 20 }} aria-label="Docs">
      <div className="row wrap" style={{ justifyContent: 'space-between', alignItems: 'flex-end', gap: 12 }}>
        <div>
          <p className="lbl">Docs</p>
          <h1 style={{ fontSize: 26, marginTop: 6 }}>Specs, decisions and progress</h1>
        </div>
        <div className="tabs" role="tablist" aria-label="Doc type">
          {tabs.map((t) => (
            <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} className={`tab ${tab === t.id ? 'on' : ''}`} onClick={() => setTab(t.id)}>
              {t.label}{t.n != null && <span className="mono" style={{ opacity: 0.7 }}>{t.n}</span>}
            </button>
          ))}
        </div>
      </div>

      {tab === 'progress' && (docs.progress
        ? <ProgressView p={docs.progress} onWikiLink={onWikiLink} />
        : <Empty title="No docs/PROGRESS.md">Run <code className="mono">{commandIn(data, 'progress')}</code> in {primaryAgentName(data)}. It keeps <code className="mono">## Done</code>, <code className="mono">## Next</code>, <code className="mono">## Blocked</code> and <code className="mono">## Open questions</code> sections up to date.</Empty>)}

      {tab !== 'progress' && !cur && (
        tab === 'specs' ? <Empty title="No specs">Run <code className="mono">{commandIn(data, 'spec', '<feature>')}</code> in {primaryAgentName(data)}. It writes <code className="mono">docs/specs/&lt;feature&gt;.md</code> with a status and a requirements checklist.</Empty>
          : tab === 'adrs' ? <Empty title="No ADRs">Run <code className="mono">{commandIn(data, 'adr', '<decision>')}</code> in {primaryAgentName(data)}. It writes the next numbered <code className="mono">docs/adr/NNNN-title.md</code>.</Empty>
            : <Empty title="No other docs">Any other markdown file at the top of <code className="mono">docs/</code> (for example ARCHITECTURE.md) shows up here.</Empty>
      )}

      {tab !== 'progress' && cur && (
        <div className="split">
          <div className="list">
            {items.map((d) => (
              <button key={d.file} type="button" className={`sel ${d.file === cur.file ? 'on' : ''}`} onClick={() => setSel((s) => ({ ...s, [tab]: d.file }))} style={d.template ? { opacity: 0.75 } : undefined}>
                <span className="row muted" style={{ justifyContent: 'space-between', width: '100%', fontSize: 13, gap: 8 }}>
                  <span className="mono" style={{ overflowWrap: 'anywhere' }}>{tab === 'adrs' ? adrLabel(d) : d.file}</span>
                  {tab === 'specs' && <span className={SPEC_CHIP[d.status]}>{d.statusText ? cap(d.status) : 'No status'}</span>}
                  {tab === 'adrs' && !d.template && <span className={ADR_CHIP[d.status]}>{cap(d.status)}</span>}
                </span>
                <span style={{ fontWeight: 600, fontSize: 15, lineHeight: 1.35, overflowWrap: 'anywhere' }}>{d.title}</span>
                {tab === 'specs' && d.requirements.length > 0 && <span className="muted" style={{ fontSize: 13 }}>{d.done}/{d.requirements.length} requirements met</span>}
                {tab === 'adrs' && d.date && !d.template && <span className="muted" style={{ fontSize: 13 }}>{d.date}</span>}
              </button>
            ))}
          </div>
          {tab === 'specs' && <SpecView s={cur} onWikiLink={onWikiLink} />}
          {tab === 'adrs' && <AdrView a={cur} adrs={docs.adrs} agentLabel={primaryAgentName(data)} adrCmd={commandIn(data, 'adr', '<decision>')} onWikiLink={onWikiLink} select={(f) => setSel((s) => ({ ...s, adrs: f }))} />}
          {tab === 'other' && <OtherView d={cur} onWikiLink={onWikiLink} />}
        </div>
      )}
    </section>
  );
}
