// Lists the Claude Code setup a project has: skills, subagents, slash commands
// and hooks, from the project's .claude/ folder and from ~/.claude/.
// Plugins are not scanned.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const HOME_CLAUDE = process.env.STEPWISE_CLAUDE_HOME || path.join(os.homedir(), '.claude');
const PORT = Number(process.env.STEPWISE_PORT || 4317);

// file -> { mtimeMs, value }; keeps the 4s refresh cheap
const cache = new Map();
function cached(file, parse) {
  let st;
  try { st = fs.statSync(file); } catch { cache.delete(file); return null; }
  const hit = cache.get(file);
  if (hit && hit.mtimeMs === st.mtimeMs) return hit.value;
  let value = null;
  try { value = parse(fs.readFileSync(file, 'utf8')); } catch { value = null; }
  cache.set(file, { mtimeMs: st.mtimeMs, value });
  return value;
}

const listDir = (dir) => { try { return fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; } };

// Minimal YAML frontmatter: `key: value`, quoted values, `key: >` / `key: |` blocks
// and simple `- item` lists.
export function parseFrontmatter(raw) {
  const m = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  const body = m ? raw.slice(m[0].length) : raw;
  const fm = {};
  if (m) {
    const lines = m[1].split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const kv = lines[i].match(/^([A-Za-z][\w-]*):\s*(.*)$/);
      if (!kv) continue;
      const key = kv[1];
      let val = kv[2].trim();
      if (/^[>|][+-]?$/.test(val) || val === '') {
        const block = [];
        while (i + 1 < lines.length && (/^\s+/.test(lines[i + 1]) || lines[i + 1] === '')) block.push(lines[++i].trim());
        const items = block.filter((l) => l.startsWith('- ')).map((l) => l.slice(2).trim());
        val = items.length && items.length === block.filter(Boolean).length ? items.join(', ') : block.filter(Boolean).join(val.startsWith('|') ? '\n' : ' ');
      } else if (/^["'].*["']$/.test(val)) {
        val = val.slice(1, -1);
      } else if (/^\[.*\]$/.test(val)) {
        val = val.slice(1, -1).split(',').map((s) => s.trim().replace(/^["']|["']$/g, '')).filter(Boolean).join(', ');
      }
      fm[key] = val;
    }
  }
  return { fm, body };
}

const firstLine = (body) => (body.split(/\r?\n/).map((l) => l.replace(/^#+\s*/, '').trim()).find(Boolean) || '');
const clip = (s, n = 300) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };

function skillsIn(root, source) {
  const dir = path.join(root, 'skills');
  const out = [];
  for (const e of listDir(dir)) {
    if (!e.isDirectory() && !e.isSymbolicLink()) continue;
    const file = path.join(dir, e.name, 'SKILL.md');
    const v = cached(file, parseFrontmatter);
    if (!v) continue;
    out.push({ name: v.fm.name || e.name, description: clip(v.fm.description || firstLine(v.body)), source, file });
  }
  return out;
}

function agentsIn(root, source) {
  const dir = path.join(root, 'agents');
  const out = [];
  const walk = (d) => {
    for (const e of listDir(d)) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { walk(p); continue; }
      if (!e.name.endsWith('.md')) continue;
      const v = cached(p, parseFrontmatter);
      if (!v) continue;
      out.push({
        name: v.fm.name || e.name.replace(/\.md$/, ''), description: clip(v.fm.description || firstLine(v.body)),
        tools: v.fm.tools || '', model: v.fm.model || '', source, file: p
      });
    }
  };
  walk(dir);
  return out;
}

function commandsIn(root, source) {
  const dir = path.join(root, 'commands');
  const out = [];
  const walk = (d, prefix) => {
    for (const e of listDir(d)) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { walk(p, [...prefix, e.name]); continue; }
      if (!e.name.endsWith('.md')) continue;
      const v = cached(p, parseFrontmatter);
      if (!v) continue;
      const name = [...prefix, e.name.replace(/\.md$/, '')].join(':');
      out.push({ name, description: clip(v.fm.description || firstLine(v.body)), argumentHint: v.fm['argument-hint'] || '', source, file: p });
    }
  };
  walk(dir, []);
  return out;
}

const isStepwiseUrl = (url) => {
  try { const u = new URL(url); return /^(localhost|127\.0\.0\.1)$/.test(u.hostname) && u.pathname === '/hooks' && Number(u.port) === PORT; } catch { return false; }
};

function hooksIn(root, source) {
  const out = [];
  for (const name of ['settings.json', 'settings.local.json']) {
    const file = path.join(root, name);
    const settings = cached(file, JSON.parse);
    const hooks = settings?.hooks;
    if (!hooks || typeof hooks !== 'object') continue;
    for (const [event, groups] of Object.entries(hooks)) {
      if (!Array.isArray(groups)) continue;
      for (const g of groups) {
        for (const h of g?.hooks || []) {
          const target = h.type === 'http' ? h.url : h.type === 'prompt' ? clip(h.prompt, 160) : h.command;
          out.push({
            event, matcher: g.matcher || '', type: h.type || 'command', target: clip(target, 240),
            timeout: h.timeout ?? null, stepwise: h.type === 'http' && isStepwiseUrl(h.url),
            source, file: `${source === 'user' ? '~/.claude' : '.claude'}/${name}`
          });
        }
      }
    }
  }
  return out;
}

export function readInventory(cwd) {
  const roots = [[path.join(cwd, '.claude'), 'project']];
  if (path.resolve(path.join(cwd, '.claude')) !== path.resolve(HOME_CLAUDE)) roots.push([HOME_CLAUDE, 'user']);
  const inv = { skills: [], agents: [], commands: [], hooks: [] };
  for (const [root, source] of roots) {
    inv.skills.push(...skillsIn(root, source));
    inv.agents.push(...agentsIn(root, source));
    inv.commands.push(...commandsIn(root, source));
    inv.hooks.push(...hooksIn(root, source));
  }
  // a project item with the same name overrides the user one, like Claude Code does
  for (const k of ['skills', 'agents', 'commands']) {
    const seen = new Set(inv[k].filter((x) => x.source === 'project').map((x) => x.name));
    inv[k] = inv[k].filter((x) => x.source === 'project' || !seen.has(x.name));
    inv[k].sort((a, b) => a.name.localeCompare(b.name));
  }
  const home = os.homedir();
  for (const k of ['skills', 'agents', 'commands']) {
    for (const x of inv[k]) x.file = x.file.startsWith(cwd + path.sep) ? path.relative(cwd, x.file) : x.file.startsWith(home + path.sep) ? '~/' + path.relative(home, x.file) : x.file;
  }
  return inv;
}
