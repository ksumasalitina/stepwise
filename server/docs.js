// Reads the project docs that Stepwise shows on the Docs page:
//   docs/SPEC.md, docs/specs/*.md — feature specs (status + requirements checklist)
//   docs/adr/*.md                 — architecture decision records (Nygard style)
//   docs/PROGRESS.md              — Done / Next / Blocked, as sections or dated entries
//   docs/*.md (anything else)     — shown as-is under "Other"
// Header fields may be written as `Status: x` or `- Status: x`.
// The /spec, /adr and /progress slash commands tell Claude to write them in
// these formats. Files that don't follow the format still show as markdown.
import fs from 'node:fs';
import path from 'node:path';

const read = (file) => { try { return fs.readFileSync(file, 'utf8'); } catch { return null; } };
const mdFiles = (dir) => {
  try { return fs.readdirSync(dir).filter((f) => f.toLowerCase().endsWith('.md')).sort(); } catch { return []; }
};
const mtime = (file) => { try { return fs.statSync(file).mtimeMs; } catch { return 0; } };

// Splits a markdown file into its title, "Key: value" header fields, intro
// text and "## " sections. Code fences are respected so "## " inside them
// doesn't start a section.
function splitDoc(raw) {
  const doc = { title: '', fields: {}, intro: '', sections: [] };
  let cur = null;
  let inFence = false;
  let inHeader = true;
  const intro = [];
  for (const line of raw.split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(line)) inFence = !inFence;
    let m;
    if (!inFence && !doc.title && !cur && (m = line.match(/^#\s+(.+)$/))) { doc.title = m[1].trim(); continue; }
    if (!inFence && (m = line.match(/^##\s+(.+)$/))) {
      cur = { title: m[1].trim(), body: '' };
      doc.sections.push(cur);
      inHeader = false;
      continue;
    }
    if (cur) { cur.body += line + '\n'; continue; }
    if (inHeader && (m = line.match(/^(?:[-*]\s+)?(?:\*\*)?([A-Z][\w -]{1,24}):(?:\*\*)?\s*(.+)$/))) { doc.fields[m[1].trim().toLowerCase()] = m[2].trim(); continue; }
    if (line.trim()) inHeader = false;
    intro.push(line);
  }
  doc.intro = intro.join('\n').trim();
  for (const s of doc.sections) s.body = s.body.replace(/\s+$/, '');
  return doc;
}

const lower = (s) => (s || '').toLowerCase().trim();

function specStatus(s) {
  const v = lower(s);
  if (/^(implemented|done|shipped|complete)/.test(v)) return 'implemented';
  if (/^(approved|accepted|ready)/.test(v)) return 'approved';
  if (/^(deprecated|superseded|rejected|abandoned)/.test(v)) return 'deprecated';
  return 'draft';
}

function adrStatus(s) {
  const v = lower(s);
  if (/^accepted/.test(v)) return 'accepted';
  if (/^superseded/.test(v)) return 'superseded';
  if (/^deprecated/.test(v)) return 'deprecated';
  if (/^rejected/.test(v)) return 'rejected';
  return 'proposed';
}

function parseChecklist(body) {
  const items = [];
  for (const line of (body || '').split('\n')) {
    const m = line.match(/^\s*[-*]\s*(?:\[( |x|X)\]\s*)?(.+)$/);
    if (!m) continue;
    let text = m[2].trim();
    let test = null;
    const t = text.match(/\(test:\s*([^)]+)\)\s*$/i);
    if (t) { test = t[1].trim(); text = text.slice(0, t.index).trim(); }
    let id = '';
    const idm = text.match(/^(R\d+)\s*[:.\-—]\s*/i);
    if (idm) { id = idm[1].toUpperCase(); text = text.slice(idm[0].length); }
    items.push({ id, text, test, checked: lower(m[1]) === 'x', hasBox: m[1] != null });
  }
  return items;
}

const TOP_SPEC = /^specs?\.md$/i;

export function readSpecs(cwd) {
  const dir = path.join(cwd, 'docs', 'specs');
  const files = [
    ...mdFiles(path.join(cwd, 'docs')).filter((f) => TOP_SPEC.test(f)).map((f) => [path.join(cwd, 'docs', f), `docs/${f}`, f]),
    ...mdFiles(dir).map((f) => [path.join(dir, f), `docs/specs/${f}`, f])
  ];
  return files.map(([file, rel, f]) => {
    const raw = read(file) ?? '';
    const d = splitDoc(raw);
    const reqSection = d.sections.find((s) => /^requirements?\b/i.test(s.title));
    const requirements = reqSection ? parseChecklist(reqSection.body) : [];
    return {
      file: rel,
      title: (d.title || f.replace(/\.md$/i, '')).replace(/^Spec:\s*/i, ''),
      status: specStatus(d.fields.status),
      statusText: d.fields.status || '',
      owner: d.fields.owner || '',
      intro: d.intro,
      fields: d.fields,
      requirements,
      done: requirements.filter((r) => r.checked).length,
      sections: d.sections.filter((s) => s !== reqSection),
      structured: /^Spec:/i.test(d.title) || !!d.fields.status,
      updatedAt: mtime(file),
      raw
    };
  });
}

export function readAdrs(cwd) {
  const dir = path.join(cwd, 'docs', 'adr');
  return mdFiles(dir).map((f) => {
    const file = path.join(dir, f);
    const raw = read(file) ?? '';
    const d = splitDoc(raw);
    const tm = d.title.match(/^ADR[-\s]?(\d+)\s*[:.\-—]\s*(.+)$/i);
    const fm = f.match(/^(\d+)/);
    const n = tm ? Number(tm[1]) : fm ? Number(fm[1]) : null;
    const sup = (d.fields.status || '').match(/superseded\s+by\s+(?:\[\[)?(?:ADR[-\s]?)?(\d+)/i);
    const template = /template/i.test(f) || /\bNNNN\b/.test(d.title);
    return {
      file: `docs/adr/${f}`,
      template,
      n,
      title: tm ? tm[2].trim() : (d.title || f.replace(/\.md$/i, '')),
      status: template ? 'template' : adrStatus(d.fields.status),
      statusText: d.fields.status || '',
      supersededBy: sup ? Number(sup[1]) : null,
      date: d.fields.date || '',
      intro: d.intro,
      fields: d.fields,
      sections: d.sections,
      structured: !!tm || !!d.fields.status,
      updatedAt: mtime(file),
      raw
    };
  }).sort((a, b) => (a.template - b.template) || ((a.n ?? 1e9) - (b.n ?? 1e9)));
}

const PROGRESS_KIND = [
  [/^done|^completed?/i, 'done'], [/^(doing|in[- ]?progress|now|current)/i, 'doing'], [/^next|^to ?do|^up next/i, 'next'],
  [/^blocked|^blockers?/i, 'blocked'], [/^open questions?|^questions?/i, 'question']
];
const kindOf = (s) => (PROGRESS_KIND.find(([re]) => re.test(s.trim())) || [])[1] || null;

// Two layouts are supported:
//   status sections — "## Done", "## Next", "## Blocked", "## Open questions" with bullet items
//   dated entries   — "## 2026-11-24" with "- Done: …", "- Next: …" bullets
export function readProgress(cwd) {
  const file = path.join(cwd, 'docs', 'PROGRESS.md');
  const raw = read(file);
  if (raw == null) return null;
  const d = splitDoc(raw);
  const board = []; // status sections
  const entries = []; // dated / other sections
  for (const s of d.sections) {
    const sk = kindOf(s.title);
    const items = [];
    const other = [];
    for (const line of s.body.split('\n')) {
      if (/^\s*[-*]\s*$/.test(line)) continue; // empty "-" placeholder
      const b = line.match(/^\s*[-*]\s+(?:\[([ xX])\]\s*)?(.*)$/);
      if (!b) { if (line.trim()) other.push(line); continue; }
      let text = b[2].trim();
      if (!text) continue; // empty "-" placeholder
      let kind = sk;
      const m = text.match(/^(?:\*\*)?(Done|Next|Blocked|Doing|In progress|Question|Note)(?:\*\*)?\s*:\s*(?:\*\*)?\s*(.+)$/i);
      if (m) { kind = kindOf(m[1]) || 'note'; text = m[2].trim(); }
      items.push({ kind: kind || (b[1] && b[1].toLowerCase() === 'x' ? 'done' : 'note'), text });
    }
    if (sk) board.push({ kind: sk, title: s.title, items, body: other.join('\n') });
    else entries.push({ title: s.title, date: /^\d{4}-\d{2}-\d{2}/.test(s.title) ? s.title.slice(0, 10) : '', items, body: other.join('\n') });
  }
  return { file: 'docs/PROGRESS.md', title: d.title || 'Progress', intro: d.intro, fields: d.fields, board, entries, updatedAt: mtime(file), raw };
}

// Everything else in docs/ (top level), e.g. ARCHITECTURE.md or notes.md.
export function readOtherDocs(cwd) {
  const dir = path.join(cwd, 'docs');
  return mdFiles(dir).filter((f) => !TOP_SPEC.test(f) && !/^progress\.md$/i.test(f)).map((f) => {
    const file = path.join(dir, f);
    const raw = read(file) ?? '';
    const d = splitDoc(raw);
    return { file: `docs/${f}`, title: d.title || f.replace(/\.md$/i, ''), updatedAt: mtime(file), raw };
  });
}

export function readDocs(cwd) {
  return { specs: readSpecs(cwd), adrs: readAdrs(cwd), progress: readProgress(cwd), other: readOtherDocs(cwd) };
}
