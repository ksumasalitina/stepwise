// A small markdown renderer that outputs React elements (never raw HTML).
// Covers what project docs use: headings, paragraphs, lists with checkboxes,
// fenced code, blockquotes, tables, rules, inline code/bold/italic, links and
// Obsidian-style [[wikilinks]] (passed to onWikiLink when given).
import React from 'react';

const SAFE_URL = /^(https?:|mailto:|#|\/|\.\.?\/)/i;
const INLINE = /(`[^`]+`)|(\[\[([^\]|]+)(?:\|([^\]]+))?\]\])|(\[([^\]]+)\]\(([^)\s]+)\))|(\*\*([^*]+)\*\*)|(__([^_]+)__)|(\*([^*\s][^*]*)\*)|(\b_([^_\s][^_]*)_\b)/g;

export function inline(text, onWikiLink, keyBase = 'i') {
  const out = [];
  let last = 0;
  let k = 0;
  const s = String(text ?? '');
  for (const m of s.matchAll(INLINE)) {
    if (m.index > last) out.push(s.slice(last, m.index));
    const key = `${keyBase}-${k++}`;
    if (m[1]) out.push(<code key={key} className="mono md-code">{m[1].slice(1, -1)}</code>);
    else if (m[2]) {
      const target = m[3].trim();
      const label = (m[4] || target).trim();
      out.push(onWikiLink
        ? <button key={key} type="button" className="md-wiki" onClick={() => onWikiLink(target)}>{label}</button>
        : <span key={key} className="md-wiki">{label}</span>);
    } else if (m[5]) {
      const url = m[7];
      out.push(SAFE_URL.test(url)
        ? <a key={key} href={url} target="_blank" rel="noopener noreferrer">{inline(m[6], onWikiLink, key)}</a>
        : <span key={key}>{m[6]}</span>);
    } else if (m[8]) out.push(<strong key={key}>{inline(m[9], onWikiLink, key)}</strong>);
    else if (m[10]) out.push(<strong key={key}>{inline(m[11], onWikiLink, key)}</strong>);
    else if (m[12]) out.push(<em key={key}>{inline(m[13], onWikiLink, key)}</em>);
    else if (m[14]) out.push(<em key={key}>{inline(m[15], onWikiLink, key)}</em>);
    last = m.index + m[0].length;
  }
  if (last < s.length) out.push(s.slice(last));
  return out;
}

const cells = (line) => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
const isTableSep = (line) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(line || '');
const LIST = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;

function parseBlocks(src) {
  const lines = String(src ?? '').replace(/\r\n?/g, '\n').split('\n');
  const blocks = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    let m;
    if ((m = line.match(/^\s*(```|~~~)\s*([\w+-]*)/))) {
      const fence = m[1];
      const body = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith(fence)) body.push(lines[i++]);
      i++;
      blocks.push({ t: 'code', lang: m[2], text: body.join('\n') });
      continue;
    }
    if ((m = line.match(/^(#{1,6})\s+(.+)$/))) { blocks.push({ t: 'h', level: m[1].length, text: m[2].replace(/\s+#+\s*$/, '') }); i++; continue; }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { blocks.push({ t: 'hr' }); i++; continue; }
    if (line.includes('|') && isTableSep(lines[i + 1])) {
      const head = cells(line);
      const rows = [];
      i += 2;
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) rows.push(cells(lines[i++]));
      blocks.push({ t: 'table', head, rows });
      continue;
    }
    if (/^\s*>/.test(line)) {
      const body = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) body.push(lines[i++].replace(/^\s*>\s?/, ''));
      blocks.push({ t: 'quote', blocks: parseBlocks(body.join('\n')) });
      continue;
    }
    if (LIST.test(line)) {
      const items = [];
      const ordered = /^\s*\d/.test(line);
      while (i < lines.length) {
        const l = lines[i];
        const lm = l.match(LIST);
        if (lm) {
          let text = lm[3];
          let check = null;
          const cb = text.match(/^\[([ xX])\]\s+(.*)$/);
          if (cb) { check = cb[1].toLowerCase() === 'x'; text = cb[2]; }
          items.push({ depth: Math.min(4, Math.floor(lm[1].replace(/\t/g, '  ').length / 2)), text, check });
          i++;
        } else if (l.trim() && /^\s{2,}\S/.test(l) && items.length) {
          items[items.length - 1].text += ' ' + l.trim();
          i++;
        } else break;
      }
      blocks.push({ t: 'list', ordered, items });
      continue;
    }
    const para = [];
    while (i < lines.length && lines[i].trim() && !/^(#{1,6}\s|\s*(```|~~~)|\s*>)/.test(lines[i]) && !LIST.test(lines[i]) && !(lines[i].includes('|') && isTableSep(lines[i + 1]))) para.push(lines[i++]);
    if (para.length) blocks.push({ t: 'p', text: para.join('\n') });
    else i++;
  }
  return blocks;
}

function Block({ b, onWikiLink, k }) {
  const il = (t, kk = k) => inline(t, onWikiLink, kk);
  switch (b.t) {
    case 'h': {
      const Tag = `h${Math.min(6, b.level + 1)}`; // the page already has the doc title as h1
      return <Tag className={`md-h md-h${b.level}`}>{il(b.text)}</Tag>;
    }
    case 'p':
      return <p className="md-p">{b.text.split('\n').map((l, i) => <React.Fragment key={i}>{i > 0 && <br />}{il(l, `${k}-${i}`)}</React.Fragment>)}</p>;
    case 'code':
      return <pre className="out mono md-pre" data-lang={b.lang || undefined}>{b.text}</pre>;
    case 'hr':
      return <hr className="md-hr" />;
    case 'quote':
      return <blockquote className="md-quote">{b.blocks.map((x, i) => <Block key={i} b={x} onWikiLink={onWikiLink} k={`${k}-${i}`} />)}</blockquote>;
    case 'table':
      return (
        <div className="md-table-wrap">
          <table className="md-table">
            <thead><tr>{b.head.map((h, i) => <th key={i}>{il(h, `${k}-h${i}`)}</th>)}</tr></thead>
            <tbody>{b.rows.map((r, ri) => <tr key={ri}>{b.head.map((_, ci) => <td key={ci}>{il(r[ci] ?? '', `${k}-${ri}-${ci}`)}</td>)}</tr>)}</tbody>
          </table>
        </div>
      );
    case 'list': {
      const Tag = b.ordered ? 'ol' : 'ul';
      return (
        <Tag className="md-list">
          {b.items.map((it, i) => (
            <li key={i} style={{ marginLeft: it.depth * 18 }} className={it.check != null ? 'md-task' : undefined}>
              {it.check != null && <span className={`md-box ${it.check ? 'on' : ''}`} aria-label={it.check ? 'done' : 'not done'}>{it.check ? '✓' : ''}</span>}
              <span>{il(it.text, `${k}-${i}`)}</span>
            </li>
          ))}
        </Tag>
      );
    }
    default:
      return null;
  }
}

export default function Markdown({ text, onWikiLink }) {
  const blocks = React.useMemo(() => parseBlocks(text), [text]);
  if (!blocks.length) return null;
  return <div className="md">{blocks.map((b, i) => <Block key={i} b={b} onWikiLink={onWikiLink} k={`b${i}`} />)}</div>;
}
