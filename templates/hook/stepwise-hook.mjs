#!/usr/bin/env node
// Stepwise hook forwarder. Usage: node .stepwise/hook.mjs <agent>
// Reads the agent's hook JSON from stdin, forwards it to the local Stepwise
// server, and prints only the response the agent requires. Never fails the
// agent: always exits 0, gives up after 2000 ms, and prints nothing else.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const PORT = 4317; // stepwise:port
const TIMEOUT_MS = 2000;
const DEADLINE_MS = 3000; // overall cap, including a stdin that never closes

// Agent -> function(raw) returning the stdout the agent needs ('' = nothing).
// Later tasks add one entry per agent that needs an explicit allow response.
const RESPONSES = {};

// Cursor: the only before* hook Stepwise registers is beforeSubmitPrompt, and it only
// ever says continue. Stepwise never answers a permission hook (no "permission" key),
// so it can't bypass Cursor's own approvals. The docs don't say what empty stdout
// means there, so unreadable stdin also gets the continue answer.
const CURSOR_CONTINUE = '{"continue":true}';
RESPONSES.cursor = (raw) => {
  let ev;
  try { ev = JSON.parse(raw)?.hook_event_name; } catch { return CURSOR_CONTINUE; }
  if (typeof ev !== 'string') return CURSOR_CONTINUE;
  return ev === 'beforeSubmitPrompt' ? CURSOR_CONTINUE : '';
};

// Agent -> function(raw) returning the body to forward. Windsurf's payloads carry no workspace
// path, so the forwarder adds its own working directory (Windsurf runs hooks from the workspace root).
const BODIES = {
  windsurf: (raw) => {
    const o = JSON.parse(raw);
    if (!o || typeof o !== 'object' || Array.isArray(o)) return raw;
    return JSON.stringify({ ...o, stepwise_cwd: process.cwd() });
  },
};
export function bodyFor(agent, raw) {
  try {
    const fn = BODIES[agent];
    const out = fn ? fn(raw) : raw;
    return typeof out === 'string' ? out : raw;
  } catch {
    return raw;
  }
}

export function responseFor(agent, raw) {
  try {
    const fn = RESPONSES[agent];
    const out = fn ? fn(raw) : '';
    return typeof out === 'string' ? out : '';
  } catch {
    return '';
  }
}

const debug = (...a) => { if (process.env.STEPWISE_DEBUG) console.error('[stepwise]', ...a); };

function capture(agent, raw) {
  const dir = process.env.STEPWISE_CAPTURE_DIR;
  if (!dir) return;
  try {
    const safe = String(agent).replace(/[^\w.-]/g, '_');
    const n = `${process.pid}-${Math.random().toString(16).slice(2, 8)}`;
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${safe}-${Date.now()}-${n}.json`), raw, { flag: 'wx' });
  } catch (e) { debug('capture failed', e.message); }
}

let raw = '';
async function readStdin() {
  process.stdin.setEncoding('utf8');
  for await (const c of process.stdin) raw += c;
}

async function main(agent) {
  try { await readStdin(); } catch (e) { debug('stdin failed', e.message); }
  // Empty stdin: nothing to forward; skip the POST entirely.
  if (!raw.trim()) return;
  capture(agent, raw);
  try {
    await fetch(`http://127.0.0.1:${PORT}/hooks?agent=${encodeURIComponent(agent)}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: bodyFor(agent, raw),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (e) { debug('post failed', e.message); }
}

// The two ways out: finish() after the POST (write, wait for the flush, exit 0) and deadline()
// (write synchronously, exit 0). Whichever runs first takes the response; the other writes
// nothing, so stdout gets the response at most once.
export function createFinisher(agent, getRaw, io = {
  write: (s, cb) => process.stdout.write(s, cb),
  writeSync: (s) => fs.writeSync(1, s),
  exit: (code) => process.exit(code),
}) {
  let finished = false;
  const take = () => {
    if (finished) return '';
    finished = true;
    return responseFor(agent, getRaw());
  };
  return {
    finish() {
      const out = take();
      if (!out) { io.exit(0); return; }
      io.write(out, () => io.exit(0));
    },
    deadline() {
      const out = take();
      try { if (out) io.writeSync(out); } catch { /* ignore */ }
      io.exit(0);
    },
  };
}

// argv[1] may be a symlinked path (e.g. /var -> /private/var); import.meta.url is the real one.
function isMainModule() {
  try { return import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href; } catch { return false; }
}
const isMain = isMainModule();
if (isMain) {
  const agent = process.argv[2] || 'claude';
  const end = createFinisher(agent, () => raw);
  // Hard deadline: an agent that keeps stdin open must never hang us.
  setTimeout(() => { debug('deadline'); end.deadline(); }, DEADLINE_MS).unref();
  main(agent).catch((e) => debug('error', e && e.message)).finally(() => end.finish());
}
