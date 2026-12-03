// Stores everything per project as one JSON file under data/.
// A "project" is the folder Claude Code was started in.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DATA_DIR = process.env.STEPWISE_DATA_DIR || path.join(ROOT, 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });

const projects = new Map(); // id -> project
const sessionRoots = new Map(); // session_id -> project id
const listeners = new Set();
const dirty = new Set();

export const projectId = (cwd) => crypto.createHash('sha1').update(path.resolve(cwd)).digest('hex').slice(0, 12);

function load() {
  for (const f of fs.readdirSync(DATA_DIR)) {
    if (!f.endsWith('.json')) continue;
    try {
      const p = JSON.parse(fs.readFileSync(path.join(DATA_DIR, f), 'utf8'));
      if (!p || typeof p.id !== 'string') continue; // not a project file (e.g. watch-projects.json)
      projects.set(p.id, p);
      for (const s of p.sessions || []) sessionRoots.set(s, p.id);
    } catch (e) {
      console.warn(`[store] skipped ${f}: ${e.message}`);
    }
  }
}
load();

export function getOrCreateProject(cwd) {
  const id = projectId(cwd);
  let p = projects.get(id);
  if (!p) {
    p = { id, cwd: path.resolve(cwd), name: path.basename(cwd), createdAt: Date.now(), sessions: [], requests: [], testRuns: [], nextRequest: 1, nextRun: 1 };
    projects.set(id, p);
    markDirty(p);
  }
  return p;
}

// The first cwd seen in a session is treated as the project root,
// so a `cd` inside the session doesn't split it into another project.
export function projectForSession(sessionId, cwd) {
  const known = sessionId && sessionRoots.get(sessionId);
  if (known && projects.has(known)) return projects.get(known);
  const p = getOrCreateProject(cwd);
  if (sessionId) {
    sessionRoots.set(sessionId, p.id);
    if (!p.sessions.includes(sessionId)) p.sessions.push(sessionId);
    markDirty(p);
  }
  return p;
}

export const getProject = (id) => projects.get(id);
export const listProjects = () => [...projects.values()];

export function markDirty(p) {
  dirty.add(p.id);
  for (const fn of listeners) fn(p.id);
}

export const onChange = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };

function flush() {
  for (const id of dirty) {
    const p = projects.get(id);
    if (!p) continue;
    const file = path.join(DATA_DIR, `${id}.json`);
    fs.writeFileSync(file + '.tmp', JSON.stringify(p));
    fs.renameSync(file + '.tmp', file);
  }
  dirty.clear();
}
setInterval(flush, 1000).unref();
process.on('exit', flush);
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { flush(); process.exit(0); });
