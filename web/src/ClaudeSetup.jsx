import React, { useState } from 'react';
import { Empty, fmtDate } from './ui.jsx';

const SOURCE_CHIP = { project: 'chip info', user: 'chip' };
const TYPE_LABEL = { skill: 'Skill', agent: 'Subagent', command: 'Command', hook: 'Hook' };

function Used({ uses, lastUsedAt }) {
  if (!uses) return <span className="chip sm" style={{ opacity: 0.7 }}>Not used yet</span>;
  return <span className="chip sm ok" title={lastUsedAt ? `Last used ${fmtDate(lastUsedAt)}` : undefined}>Used {uses}×</span>;
}

function Row({ name, source, children, right }) {
  return (
    <div className="inv-row">
      <div className="row wrap" style={{ gap: 8, justifyContent: 'space-between' }}>
        <span className="row wrap" style={{ gap: 8, minWidth: 0 }}>
          <span className="mono" style={{ fontWeight: 600, fontSize: 14, overflowWrap: 'anywhere' }}>{name}</span>
          {source && <span className={`${SOURCE_CHIP[source]} sm`}>{source}</span>}
        </span>
        {right}
      </div>
      {children}
    </div>
  );
}

function Section({ title, count, total, children, hint }) {
  return (
    <div className="card stack" style={{ padding: 18, gap: 4 }}>
      <div className="row wrap" style={{ justifyContent: 'space-between', gap: 8, marginBottom: 6 }}>
        <p className="lbl">{title}</p>
        <span className="mono muted" style={{ fontSize: 12 }}>{count === total ? total : `${count} of ${total}`}</span>
      </div>
      {count === 0 ? <span className="muted" style={{ fontSize: 14, padding: '6px 0' }}>{total === 0 ? hint : 'No matches.'}</span> : children}
    </div>
  );
}

export default function ClaudeSetup({ data }) {
  const inv = data.inventory;
  const [q, setQ] = useState('');
  if (!inv) return <Empty title="No setup found">Stepwise reads <code className="mono">.claude/</code> in your project and <code className="mono">~/.claude/</code>.</Empty>;
  const needle = q.trim().toLowerCase();
  const match = (...xs) => !needle || xs.some((x) => String(x || '').toLowerCase().includes(needle));
  const skills = inv.skills.filter((s) => match(s.name, s.description));
  const agents = inv.agents.filter((a) => match(a.name, a.description));
  const commands = inv.commands.filter((c) => match(c.name, c.description));
  const hooks = inv.hooks.filter((h) => match(h.event, h.matcher, h.target));
  const other = (inv.otherUsed || []).filter((o) => match(o.name, o.type));

  return (
    <section className="stack" style={{ gap: 20 }} aria-label="Claude setup">
      <div className="row wrap" style={{ justifyContent: 'space-between', alignItems: 'flex-end', gap: 12 }}>
        <div>
          <p className="lbl">Claude setup</p>
          <h1 style={{ fontSize: 26, marginTop: 6 }}>Skills, subagents, commands and hooks</h1>
          <p className="muted" style={{ margin: '6px 0 0', fontSize: 14 }}>From <code className="mono">.claude/</code> in this project and <code className="mono">~/.claude/</code>. Plugins aren’t listed.</p>
        </div>
        <input type="search" className="search" placeholder="Filter by name…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Filter" />
      </div>

      <Section title="Skills" count={skills.length} total={inv.skills.length} hint="No skills in .claude/skills/ or ~/.claude/skills/.">
        {skills.map((s) => (
          <Row key={s.source + s.name} name={s.name} source={s.source} right={<Used uses={s.uses} lastUsedAt={s.lastUsedAt} />}>
            {s.description && <span className="note">{s.description}</span>}
            <span className="mono muted" style={{ fontSize: 11.5 }}>{s.file}</span>
          </Row>
        ))}
      </Section>

      <Section title="Subagents" count={agents.length} total={inv.agents.length} hint="No subagents in .claude/agents/ or ~/.claude/agents/.">
        {agents.map((a) => (
          <Row key={a.source + a.name} name={a.name} source={a.source} right={<Used uses={a.uses} lastUsedAt={a.lastUsedAt} />}>
            {a.description && <span className="note">{a.description}</span>}
            <span className="row wrap" style={{ gap: 6 }}>
              {a.model && <span className="chip sm">model: {a.model}</span>}
              <span className="chip sm mono" title="Tools this subagent may use">{a.tools ? `tools: ${a.tools}` : 'all tools'}</span>
            </span>
          </Row>
        ))}
      </Section>

      <Section title="Slash commands" count={commands.length} total={inv.commands.length} hint="No commands in .claude/commands/ or ~/.claude/commands/.">
        {commands.map((c) => (
          <Row key={c.source + c.name} name={`/${c.name}${c.argumentHint ? ' ' + c.argumentHint : ''}`} source={c.source} right={<Used uses={c.uses} lastUsedAt={c.lastUsedAt} />}>
            {c.description && <span className="note">{c.description}</span>}
          </Row>
        ))}
      </Section>

      <Section title="Hooks" count={hooks.length} total={inv.hooks.length} hint="No hooks in settings.json or settings.local.json.">
        {hooks.map((h, i) => (
          <Row key={i} name={`${h.event}${h.matcher ? ` · ${h.matcher}` : ''}`} source={h.source} right={h.stepwise ? <span className="chip sm info">Stepwise</span> : null}>
            <span className="mono note" style={{ fontSize: 12.5 }}>{h.type === 'http' ? 'POST ' : h.type === 'prompt' ? 'prompt: ' : '$ '}{h.target}</span>
            <span className="mono muted" style={{ fontSize: 11.5 }}>{h.file}{h.timeout ? ` · timeout ${h.timeout}s` : ''}</span>
          </Row>
        ))}
      </Section>

      {(inv.otherUsed || []).length > 0 && (
        <Section title="Also used (plugins, built-in, hooks that reported back)" count={other.length} total={inv.otherUsed.length}>
          {other.map((o) => (
            <Row key={o.type + o.name} name={o.type === 'command' ? `/${o.name}` : o.name} right={<Used uses={o.count} lastUsedAt={o.lastUsedAt} />}>
              <span className="note">{TYPE_LABEL[o.type] || o.type}</span>
            </Row>
          ))}
        </Section>
      )}
    </section>
  );
}
