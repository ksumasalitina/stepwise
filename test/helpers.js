import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Call once per test file: store.js reads STEPWISE_DATA_DIR at import time.
export async function loadServer() {
  process.env.STEPWISE_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'stepwise-data-'));
  const { handleHook } = await import(pathToFileURL(path.join(ROOT, 'server/hooks.js')).href);
  const store = await import(pathToFileURL(path.join(ROOT, 'server/store.js')).href);
  return { handleHook, store };
}

export function tempProject(files = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'stepwise-proj-')));
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(dir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  }
  return dir;
}

export function replay(handleHook, events, { cwd, agent } = {}) {
  const sid = `s-${Math.random().toString(36).slice(2)}`;
  for (const raw of events) {
    const ev = { ...raw };
    ev.cwd = !ev.cwd || ev.cwd === '$CWD' ? cwd : ev.cwd;
    if (!ev.session_id) ev.session_id = sid;
    handleHook(ev, agent);
  }
}

export function lastRequest(store, cwd) {
  const p = store.getOrCreateProject(cwd);
  return p.requests[p.requests.length - 1];
}
