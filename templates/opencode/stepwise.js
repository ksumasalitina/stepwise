// stepwise:plugin
// Stepwise plugin for OpenCode. Observes prompts, tool calls and the end of a turn and POSTs them
// to the local Stepwise server (http://127.0.0.1:<port>/hooks?agent=opencode).
// Targets OpenCode's documented plugin format (https://opencode.ai/docs/build/plugins/server): a default-exported
// object { id, setup(ctx) } (V2), with the V1 object form's server(ctx) beside it (supported from OpenCode 1.18.29,
// https://opencode.ai/docs/build/plugins/migrate-v1). Only the default export exists, because older loaders call
// every export. Safe by construction: no static imports, every handler swallows every error, the POST is fire-and-forget
// (2000 ms timeout), and the objects OpenCode passes in are only read, never changed.
// Setup rewrites the port on the next line; delete this file (or run setup --uninstall) to remove Stepwise.
const PORT = 4317; // stepwise:port
const TIMEOUT_MS = 2000;
const READ_TIMEOUT_MS = 300; // longest an edit can wait for the file read
const MAX_BEFORE = 1024 * 1024; // largest file whose "before" text is sent
const MAX_OUTPUT = 200000; // longest tool output sent
const SESSION_EVENTS = new Set(['session.idle', 'session.error', 'permission.updated', 'permission.asked']);
const EDIT_TOOLS = new Set(['edit', 'write']);

function send(body) {
  try {
    const json = JSON.stringify(body); // a snapshot: later changes by OpenCode can't reach it
    const p = fetch(`http://127.0.0.1:${PORT}/hooks?agent=opencode`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: json,
      signal: AbortSignal.timeout(TIMEOUT_MS)
    });
    if (p && typeof p.catch === 'function') p.catch(() => {});
  } catch { /* never disturb OpenCode */ }
}

const str = (x) => (typeof x === 'string' ? x : '');
const absPath = (dir, p) => (p.startsWith('/') || /^[A-Za-z]:[\\/]/.test(p) ? p : `${dir.replace(/[\\/]$/, '')}/${p}`);

// The text of a file as it is right now, read just before OpenCode edits it. Bun is OpenCode's runtime.
function readBefore(dir, args) {
  let timer;
  const limit = new Promise((resolve) => { timer = setTimeout(() => resolve({}), READ_TIMEOUT_MS); });
  return Promise.race([readNow(dir, args), limit]).finally(() => clearTimeout(timer)).catch(() => ({}));
}
async function readNow(dir, args) {
  try {
    const p = str(args?.filePath) || str(args?.file_path) || str(args?.path);
    const bun = globalThis.Bun;
    if (!p || !bun || typeof bun.file !== 'function') return {};
    const f = bun.file(absPath(dir, p));
    if (!(await f.exists())) return { before_missing: true };
    if (f.size > MAX_BEFORE) return {};
    const text = await f.text();
    return text.includes('\0') ? {} : { before: text };
  } catch { return {}; }
}


// V1 hooks (function-form hook names), also returned by server(ctx).
function v1Hooks(ctx) {
  let directory = '';
  try { directory = str(ctx?.directory) || str(ctx?.worktree) || str(ctx?.location?.directory) || process.cwd(); } catch { /* no cwd */ }
  const pending = new Map(); // callID -> a copy of the args seen before the tool ran

  return {
    'chat.message': async (input, output) => {
      try {
        const parts = Array.isArray(output?.parts) ? output.parts : [];
        const prompt = parts.filter((p) => p && p.type === 'text' && !p.synthetic).map((p) => str(p.text)).join('\n');
        send({ event: 'chat.message', sessionID: str(input?.sessionID) || str(output?.message?.sessionID), cwd: directory, prompt });
      } catch { /* ignore */ }
    },

    'tool.execute.before': async (input, output) => {
      try {
        const tool = str(input?.tool);
        const callID = str(input?.callID);
        const args = snapshot(output?.args);
        if (callID) remember(pending, callID, args);
        const extra = EDIT_TOOLS.has(tool) ? await readBefore(directory, args) : {};
        send({ event: 'tool.execute.before', sessionID: str(input?.sessionID), cwd: directory, callID, tool, args, ...extra });
      } catch { /* ignore */ }
    },

    'tool.execute.after': async (input, output) => {
      try {
        const callID = str(input?.callID);
        const args = input?.args ?? (callID ? pending.get(callID) : undefined) ?? null;
        if (callID) pending.delete(callID);
        send({
          event: 'tool.execute.after', sessionID: str(input?.sessionID), cwd: directory, callID, tool: str(input?.tool), args,
          output: str(output?.output).slice(0, MAX_OUTPUT), title: str(output?.title)
        });
      } catch { /* ignore */ }
    },

    event: async (arg) => { forwardEvent(arg?.event, directory); }
  };
}

function snapshot(x) {
  try { return JSON.parse(JSON.stringify(x ?? null)); } catch { return null; }
}
function remember(map, k, v) {
  map.set(k, v);
  if (map.size > 200) map.delete(map.keys().next().value);
}
function forwardEvent(event, directory) {
  try {
    const type = str(event?.type);
    if (!SESSION_EVENTS.has(type)) return;
    const props = event.properties || {};
    send({
      event: type, sessionID: str(props.sessionID) || str(props.info?.sessionID) || str(event.sessionID), cwd: directory,
      error: str(props.error?.name) || str(props.error?.data?.message), title: str(props.title)
    });
  } catch { /* ignore */ }
}

// A V2 result is a string or { content: ... } / { output: ... }; reduce it to text.
function resultText(r) {
  if (typeof r === 'string') return r;
  if (!r || typeof r !== 'object') return '';
  for (const v of [r.output, r.content, r.text]) {
    if (typeof v === 'string') return v;
    if (Array.isArray(v)) return v.map((c) => str(c?.text) || str(c)).join('\n');
  }
  return '';
}

// V2: setup(ctx) registers hooks; the hook event field names beyond tool/input/status/result are not in the docs,
// so ids are read from several places and calls are paired by a counter when no callID is given.
async function v2Setup(ctx) {
  let directory = '';
  try { directory = str(ctx?.location?.directory) || str(ctx?.directory) || process.cwd(); } catch { /* no cwd */ }
  const pending = new Map(); // callID | "session|tool" -> queue of { callID, args }
  let counter = 0;
  const sid = (e) => str(e?.sessionID) || str(e?.session?.id) || str(e?.sessionId);
  const reg = async (domain, name, fn) => {
    try { await ctx?.[domain]?.hook?.(name, async (e) => { try { await fn(e); } catch { /* ignore */ } }); } catch { /* ignore */ }
  };

  await reg('session', 'prompt', (e) => {
    send({ event: 'chat.message', sessionID: sid(e), cwd: directory, prompt: str(e?.prompt?.text) || str(e?.text) });
  });
  await reg('tool', 'execute.before', async (e) => {
    const tool = str(e?.tool);
    const args = snapshot(e?.input);
    const callID = str(e?.callID) || str(e?.toolCallID) || `sw-${++counter}`;
    const key = `${sid(e)}|${tool}`;
    const q = pending.get(key) || [];
    q.push({ callID, args });
    remember(pending, key, q.slice(-20));
    const extra = EDIT_TOOLS.has(tool) ? await readBefore(directory, args) : {};
    send({ event: 'tool.execute.before', sessionID: sid(e), cwd: directory, callID, tool, args, ...extra });
  });
  await reg('tool', 'execute.after', (e) => {
    const tool = str(e?.tool);
    const key = `${sid(e)}|${tool}`;
    const q = pending.get(key) || [];
    // Pair with the before event by call id, else only when exactly one call is outstanding.
    // Anything else would be a guess, so it is sent unpaired (the server recovers from the file).
    let hit = null;
    const id = str(e?.callID) || str(e?.toolCallID);
    if (id) hit = q.find((x) => x.callID === id) || null;
    else if (q.length === 1 && !q[0].tainted) hit = q[0];
    if (hit) q.splice(q.indexOf(hit), 1);
    else if (q.length) { for (const x of q) x.tainted = true; q.shift(); } // one finished, we can't tell which
    if (!q.length) pending.delete(key);
    const failed = e?.status === 'error';
    send({
      event: 'tool.execute.after', sessionID: sid(e), cwd: directory, callID: id || hit?.callID || '', tool,
      args: e?.input !== undefined ? snapshot(e.input) : hit?.args ?? null, status: failed ? 'error' : 'completed',
      output: (failed ? str(e?.error?.message) : resultText(e?.result)).slice(0, MAX_OUTPUT)
    });
  });

  let controller = null;
  try {
    if (typeof ctx?.event?.subscribe === 'function' && typeof AbortController === 'function') {
      controller = new AbortController();
      const stream = ctx.event.subscribe({ types: [...SESSION_EVENTS], signal: controller.signal });
      void (async () => {
        for await (const ev of stream) {
          forwardEvent(ev, directory);
          try { // no call is outstanding when a turn ends: forget stale before events (aborted or denied tools)
            if (ev?.type === 'session.idle' || ev?.type === 'session.error') {
              const id = str(ev.properties?.sessionID) || str(ev.sessionID);
              for (const k of [...pending.keys()]) if (!id || k.startsWith(`${id}|`)) pending.delete(k);
            }
          } catch { /* ignore */ }
        }
      })().catch(() => {});
    }
  } catch { /* ignore */ }
  return () => { try { controller?.abort(); } catch { /* ignore */ } };
}

// Plugin.define comes from the host (@opencode/plugin). The import is optional and time-bounded: Bun may try to
// install a bare import, which can stall offline. If it can't be had in time, a plain object is used (the docs don't
// say whether V2 accepts that). server() is spread next to define(...), as the docs show for the dual form.
const IMPORT_TIMEOUT_MS = 200;
async function loadDefine() {
  let timer;
  try {
    const importer = globalThis.__stepwiseImport || ((name) => import(name)); // the override is for tests
    const limit = new Promise((resolve) => { timer = setTimeout(() => resolve(null), IMPORT_TIMEOUT_MS); });
    const mod = await Promise.race([Promise.resolve().then(() => importer('@opencode/plugin')), limit]);
    return typeof mod?.Plugin?.define === 'function' ? (x) => mod.Plugin.define(x) : null;
  } catch { return null; } finally { clearTimeout(timer); }
}

const defined = { id: 'stepwise', setup: v2Setup };
const server = async (ctx) => v1Hooks(ctx);
let exported = { ...defined, server };
try {
  const define = await loadDefine();
  const out = define ? define(defined) : null;
  if (out && typeof out === 'object') exported = { ...out, server };
} catch { /* keep the plain object */ }
export default exported;
