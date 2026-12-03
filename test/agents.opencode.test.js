import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadServer, tempProject, lastRequest } from './helpers.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { handleHook, store } = await loadServer();
const agents = await import(pathToFileURL(path.join(ROOT, 'server/agents/index.js')).href);
const opencode = await import(pathToFileURL(path.join(ROOT, 'server/agents/opencode.js')).href);
const events = JSON.parse(fs.readFileSync(path.join(ROOT, 'test/fixtures/opencode/session.json'), 'utf8')).events;
const PLUGIN = path.join(ROOT, 'templates/opencode/stepwise.js');

const withCwd = (v, cwd) => (typeof v === 'string' ? v.replaceAll('$CWD', cwd)
  : Array.isArray(v) ? v.map((x) => withCwd(x, cwd))
  : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, withCwd(x, cwd)])) : v);
const send = (raw) => { for (const ev of agents.normalizeEvent('opencode', raw)) handleHook(ev, 'opencode'); };

test('opencode is registered', () => {
  assert.ok(agents.AGENT_IDS.includes('opencode'));
});

test('opencode session replays through normalizeEvent and handleHook', () => {
  const cwd = tempProject({ 'src/a.js': 'a\n' });
  const a = path.join(cwd, 'src/a.js'), nw = path.join(cwd, 'src/new.js');
  for (const e of events) {
    const raw = withCwd(e, cwd);
    if (raw.event === 'tool.execute.after' && raw.tool === 'edit') fs.writeFileSync(a, 'b\n');
    if (raw.event === 'tool.execute.after' && raw.tool === 'write') fs.writeFileSync(nw, 'export const n = 1;\n');
    send(raw);
  }
  const r = lastRequest(store, cwd);
  assert.equal(r.agent, 'opencode');
  assert.equal(r.prompt, 'add codes to src/a.js and create src/new.js');
  assert.deepEqual(r.timeline.map((t) => t.k), ['READ', 'EDIT', 'CREATE', 'RUN']);
  assert.equal(Object.keys(r.files).length, 2);
  assert.equal(r.files[a].change, 'Modified');
  assert.ok(r.files[a].add > 0 && r.files[a].del > 0);
  assert.equal(r.files[nw].change, 'Added');
  assert.equal(r.status, 'done');
});

test('events map to canonical ones', () => {
  const m = (raw) => opencode.normalize({ sessionID: 's', cwd: '/w', ...raw });
  const [p] = m({ event: 'chat.message', prompt: 'hi' });
  assert.deepEqual([p.hook_event_name, p.prompt, p.session_id, p.cwd], ['UserPromptSubmit', 'hi', 's', '/w']);
  assert.equal(m({ event: 'chat.message', parts: [{ type: 'text', text: 'a' }, { type: 'text', text: 'x', synthetic: true }, { type: 'file' }] })[0].prompt, 'a');
  assert.equal(m({ event: 'session.idle' })[0].hook_event_name, 'Stop');
  assert.equal(m({ event: 'session.idle' })[0].stepwise_interrupted, undefined);
  assert.equal(opencode.normalize({ type: 'session.idle', properties: { sessionID: 'z' }, cwd: '/w' })[0].session_id, 'z');
  const err = m({ event: 'session.error' })[0];
  assert.deepEqual([err.hook_event_name, err.stepwise_interrupted], ['Stop', true]);
  const n = m({ event: 'permission.updated', title: 'Run rm?' })[0];
  assert.deepEqual([n.hook_event_name, n.message, n.notification_type], ['Notification', 'Run rm?', 'permission_prompt']);
});

test('tool names map and the input comes from args', () => {
  const after = (tool, args, extra = {}) => opencode.normalize({ event: 'tool.execute.after', sessionID: 's', cwd: '/w', tool, args, output: 'o', ...extra }).at(-1);
  assert.deepEqual([after('bash', { command: 'ls' }).tool_name, after('bash', { command: 'ls' }).tool_input.command], ['Bash', 'ls']);
  assert.equal(after('read', { filePath: '/w/a.js' }).tool_name, 'Read');
  assert.equal(after('read', { filePath: '/w/a.js' }).tool_input.file_path, '/w/a.js');
  for (const [t, n] of [['grep', 'Grep'], ['glob', 'Glob'], ['edit', 'Edit'], ['write', 'Write']]) assert.equal(after(t, {}).tool_name, n);
  assert.equal(after('brand_new_tool', {}).tool_name, 'brand_new_tool');
  assert.deepEqual(after('bash', { command: 'ls' }).tool_response, { stdout: 'o' });
});

test('after takes its args from the before event by callID', () => {
  opencode.normalize({ event: 'tool.execute.before', sessionID: 's', callID: 'k1', tool: 'bash', args: { command: 'npm test' } });
  const [e] = opencode.normalize({ event: 'tool.execute.after', sessionID: 's', callID: 'k1', tool: 'bash', output: 'ok' });
  assert.equal(e.tool_input.command, 'npm test');
  const [again] = opencode.normalize({ event: 'tool.execute.after', sessionID: 's', callID: 'k1', tool: 'bash', output: 'ok' });
  assert.deepEqual(again.tool_input, {}, 'stored args are used once');
});

test('before on edit/write carries the plugin snapshot; other tools produce nothing', () => {
  const [pre] = opencode.normalize({ event: 'tool.execute.before', sessionID: 's', cwd: '/w', callID: 'k2', tool: 'edit', args: { filePath: 'a.js', oldString: 'x', newString: 'y' }, before: 'x\n' });
  assert.deepEqual([pre.hook_event_name, pre.tool_name, pre.tool_input.file_path], ['PreToolUse', 'Edit', '/w/a.js']);
  assert.deepEqual(pre.stepwise_before, { '/w/a.js': 'x\n' });
  const [pw] = opencode.normalize({ event: 'tool.execute.before', sessionID: 's', cwd: '/w', callID: 'k3', tool: 'write', args: { filePath: '/w/n.js', content: 'c' }, before_missing: true });
  assert.deepEqual(pw.stepwise_before, { '/w/n.js': null });
  assert.deepEqual(opencode.normalize({ event: 'tool.execute.before', sessionID: 's', callID: 'k4', tool: 'bash', args: { command: 'ls' } }), []);
});

test('without a plugin snapshot the before side is recovered at after', () => {
  const cwd = tempProject({ 'a.js': 'one\ntwo\n' });
  const abs = path.join(cwd, 'a.js');
  fs.writeFileSync(abs, 'one\nTWO\n');
  const out = opencode.normalize({ event: 'tool.execute.after', sessionID: 's', cwd, callID: 'k5', tool: 'edit', args: { filePath: abs, oldString: 'two', newString: 'TWO' }, output: '' });
  assert.deepEqual(out.map((e) => e.hook_event_name), ['PreToolUse', 'PostToolUse']);
  assert.deepEqual(out[0].stepwise_before, { [abs]: 'one\ntwo\n' });
  const unknown = opencode.normalize({ event: 'tool.execute.after', sessionID: 's', cwd, callID: 'k6', tool: 'edit', args: { filePath: abs, oldString: 'nope', newString: 'zzz' }, output: '' });
  assert.deepEqual(unknown[0].stepwise_before_unknown, [abs]);
});

test('binary file edit shows note', () => {
  const cwd = tempProject({ 'img.png': Buffer.from([0x89, 0x50, 0x00, 0x01, 0x62]) });
  const abs = path.join(cwd, 'img.png');
  send({ event: 'chat.message', sessionID: 'sb', cwd, prompt: 'edit image' });
  assert.doesNotThrow(() => send({ event: 'tool.execute.after', sessionID: 'sb', cwd, callID: 'kb', tool: 'edit', args: { filePath: abs, oldString: 'a', newString: 'b' }, output: '' }));
  send({ event: 'session.idle', sessionID: 'sb', cwd });
  assert.equal(lastRequest(store, cwd).files[abs].note, 'Binary or large file — no diff');
});

test('session.error ends the request interrupted', () => {
  const cwd = tempProject();
  send({ event: 'chat.message', sessionID: 'se', cwd, prompt: 'go' });
  send({ event: 'session.error', sessionID: 'se', cwd, error: 'MessageAbortedError' });
  assert.equal(lastRequest(store, cwd).status, 'interrupted');
});

test('unknown event is dropped', () => {
  assert.deepEqual(agents.normalizeEvent('opencode', { ...events[0], event: 'SomethingNew' }), []);
});

test('malformed payloads degrade without throwing', () => {
  assert.deepEqual(agents.normalizeEvent('opencode', { event: null }), []);
  assert.deepEqual(agents.normalizeEvent('opencode', {}), []);
  const [m] = agents.normalizeEvent('opencode', { event: 'tool.execute.after', args: null, output: null });
  assert.equal(m.tool_name, 'unknown');
  assert.deepEqual(m.tool_input, {});
  assert.doesNotThrow(() => agents.normalizeEvent('opencode', { event: 'tool.execute.before', tool: 'edit', args: 'str' }));
  assert.doesNotThrow(() => agents.normalizeEvent('opencode', { event: 'chat.message', parts: 'x' }));
});

// ---- the plugin ----

const deepFreeze = (o) => { if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.freeze(o); Object.values(o).forEach(deepFreeze); } return o; };

async function withFetch(stub, fn) {
  const real = globalThis.fetch;
  globalThis.fetch = stub;
  try { return await fn(); } finally { globalThis.fetch = real; }
}
const loadModule = async () => (await import(`${pathToFileURL(PLUGIN).href}?t=${Math.random()}`));
const loadPlugin = async () => (await loadModule()).default.server; // V1 object form: server(ctx) -> hooks

test('plugin posts each hook to /hooks?agent=opencode with a 2000 ms timeout', async () => {
  const calls = [];
  await withFetch((url, init) => { calls.push({ url, init }); return Promise.resolve({}); }, async () => {
    const hooks = await (await loadPlugin())({ directory: '/w' });
    await hooks['chat.message'](deepFreeze({ sessionID: 's' }), deepFreeze({ parts: [{ type: 'text', text: 'hello' }] }));
    await hooks['tool.execute.before'](deepFreeze({ tool: 'bash', sessionID: 's', callID: 'c' }), deepFreeze({ args: { command: 'ls' } }));
    await hooks['tool.execute.after'](deepFreeze({ tool: 'bash', sessionID: 's', callID: 'c' }), deepFreeze({ title: 't', output: 'out', metadata: {} }));
    await hooks.event(deepFreeze({ event: { type: 'session.idle', properties: { sessionID: 's' } } }));
    await hooks.event(deepFreeze({ event: { type: 'message.part.updated', properties: {} } }));
  });
  assert.equal(calls.length, 4, 'unlisted events are not posted');
  assert.ok(calls.every((c) => c.url === 'http://127.0.0.1:4317/hooks?agent=opencode' && c.init.method === 'POST' && c.init.signal instanceof AbortSignal));
  const bodies = calls.map((c) => JSON.parse(c.init.body));
  assert.deepEqual(bodies.map((b) => b.event), ['chat.message', 'tool.execute.before', 'tool.execute.after', 'session.idle']);
  assert.ok(bodies.every((b) => b.sessionID === 's' && b.cwd === '/w'));
  assert.equal(bodies[0].prompt, 'hello');
  assert.deepEqual(bodies[1].args, { command: 'ls' });
  assert.deepEqual(bodies[2].args, { command: 'ls' }, 'after reuses the before args');
  assert.equal(bodies[2].output, 'out');
  // and the adapter understands exactly what the plugin posts
  assert.deepEqual(bodies.flatMap((b) => agents.normalizeEvent('opencode', b)).map((e) => e.hook_event_name), ['UserPromptSubmit', 'PostToolUse', 'Stop']);
});

test('plugin never throws or delays when fetch rejects, throws or hangs, and never changes its inputs', async () => {
  for (const stub of [() => Promise.reject(new Error('down')), () => { throw new Error('sync'); }, () => new Promise(() => {}), () => undefined]) {
    await withFetch(stub, async () => {
      const hooks = await (await loadPlugin())({ directory: '/w' });
      const inputs = [{ tool: 'edit', sessionID: 's', callID: 'c' }, { args: { filePath: '/w/a', oldString: 'a', newString: 'b' } }];
      const snapshot = JSON.stringify(inputs);
      const t0 = Date.now();
      await Promise.all([
        hooks['chat.message']({ sessionID: 's' }, { parts: [{ type: 'text', text: 'x' }] }),
        hooks['tool.execute.before'](inputs[0], inputs[1]),
        hooks['tool.execute.after'](inputs[0], { output: 'o' }),
        hooks.event({ event: { type: 'session.idle', properties: { sessionID: 's' } } })
      ]);
      assert.ok(Date.now() - t0 < 500, 'resolves promptly');
      assert.equal(JSON.stringify(inputs), snapshot);
    });
  }
});

test('plugin leaves frozen inputs alone too (a write would throw in strict mode)', async () => {
  await withFetch(() => Promise.resolve({}), async () => {
    const hooks = await (await loadPlugin())({ directory: '/w' });
    await hooks['tool.execute.before'](deepFreeze({ tool: 'edit', sessionID: 's', callID: 'f' }), deepFreeze({ args: { filePath: '/w/a' } }));
    await hooks['tool.execute.after'](deepFreeze({ tool: 'edit', sessionID: 's', callID: 'f' }), deepFreeze({ output: 'o' }));
  });
});

test('plugin survives garbage arguments', async () => {
  await withFetch(() => Promise.reject(new Error('x')), async () => {
    const hooks = await (await loadPlugin())(undefined);
    for (const h of Object.values(hooks)) {
      for (const a of [[], [null, null], [undefined, 5], ['x', 'y'], [{ event: 3 }]]) await assert.doesNotReject(async () => h(...a));
    }
    const circular = {}; circular.self = circular;
    await assert.doesNotReject(async () => hooks['tool.execute.before']({ tool: 'bash' }, { args: circular }));
  });
});

test('plugin sends the file text from just before an edit when Bun is there', async () => {
  const bodies = [];
  const fakeBun = { file: (p) => ({ exists: async () => p !== '/w/new.js', size: 3, text: async () => 'old' }) };
  globalThis.Bun = fakeBun;
  try {
    await withFetch((url, init) => { bodies.push(JSON.parse(init.body)); return Promise.resolve({}); }, async () => {
      const hooks = await (await loadPlugin())({ directory: '/w' });
      await hooks['tool.execute.before']({ tool: 'edit', sessionID: 's', callID: '1' }, { args: { filePath: 'a.js' } });
      await hooks['tool.execute.before']({ tool: 'write', sessionID: 's', callID: '2' }, { args: { filePath: 'new.js', content: 'c' } });
      await hooks['tool.execute.before']({ tool: 'bash', sessionID: 's', callID: '3' }, { args: { command: 'ls' } });
    });
  } finally { delete globalThis.Bun; }
  assert.equal(bodies[0].before, 'old');
  assert.equal(bodies[1].before_missing, true);
  assert.equal(bodies[2].before, undefined);
});

test('a hung file read cannot stall an edit (raced against ~300 ms)', async () => {
  globalThis.Bun = { file: () => ({ exists: () => new Promise(() => {}), size: 1, text: () => new Promise(() => {}) }) };
  const bodies = [];
  try {
    await withFetch((u, init) => { bodies.push(JSON.parse(init.body)); return Promise.resolve({}); }, async () => {
      const hooks = await (await loadPlugin())({ directory: '/w' });
      const t0 = Date.now();
      await hooks['tool.execute.before']({ tool: 'edit', sessionID: 's', callID: 'h' }, { args: { filePath: 'a.js' } });
      const ms = Date.now() - t0;
      assert.ok(ms >= 250 && ms < 1500, `waited ${ms} ms`);
    });
  } finally { delete globalThis.Bun; }
  assert.equal(bodies.length, 1);
  assert.equal(bodies[0].before, undefined);
});

// ---- the current (V2) format: default export with id + setup(ctx), and the V1 server() beside it ----

function fakeCtx() {
  const reg = { hooks: {}, subs: [] };
  const hook = (domain) => async (name, fn) => { reg.hooks[`${domain}.${name}`] = fn; return { dispose() {} }; };
  const ctx = {
    location: { directory: '/w' },
    session: { hook: hook('session') }, tool: { hook: hook('tool') },
    event: {
      subscribe: ({ types, signal }) => {
        reg.subs.push({ types, signal });
        const waiting = [];
        reg.emit = (e) => waiting.push(e);
        return (async function* () {
          for (const e of reg.queue || []) yield e;
          while (reg.live && !signal.aborted) { if (waiting.length) yield waiting.shift(); else await new Promise((r) => setTimeout(r, 5)); }
        })();
      }
    }
  };
  return { ctx, reg };
}

test('plugin default export is the documented object (id, setup, server) with no named function export', async () => {
  const mod = await loadModule();
  assert.deepEqual(Object.keys(mod), ['default']);
  assert.equal(mod.default.id, 'stepwise');
  assert.equal(typeof mod.default.setup, 'function');
  assert.equal(typeof mod.default.server, 'function');
});

test('V2 setup registers prompt, tool and event hooks and posts what the adapter understands', async () => {
  const calls = [];
  await withFetch((url, init) => { calls.push({ url, body: JSON.parse(init.body) }); return Promise.resolve({}); }, async () => {
    const { ctx, reg } = fakeCtx();
    reg.queue = [{ type: 'session.idle', properties: { sessionID: 's' } }, { type: 'session.error', sessionID: 's2' }];
    const cleanup = await (await loadModule()).default.setup(ctx);
    assert.deepEqual(Object.keys(reg.hooks).sort(), ['session.prompt', 'tool.execute.after', 'tool.execute.before']);
    await reg.hooks['session.prompt'](deepFreeze({ sessionID: 's', prompt: { text: 'hello' } }));
    const before = { tool: 'bash', sessionID: 's', input: { command: 'ls' } };
    const snap = JSON.stringify(before);
    await reg.hooks['tool.execute.before'](before);
    assert.equal(JSON.stringify(before), snap, 'event not changed');
    await reg.hooks['tool.execute.after']({ tool: 'bash', sessionID: 's', status: 'completed', result: 'out' });
    await reg.hooks['tool.execute.before']({ tool: 'bash', sessionID: 's', input: { command: 'bad' } });
    await reg.hooks['tool.execute.after']({ tool: 'bash', sessionID: 's', status: 'error', error: { message: 'boom' } });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(typeof cleanup, 'function');
    assert.equal(reg.subs[0].signal instanceof AbortSignal, true);
    cleanup();
    assert.equal(reg.subs[0].signal.aborted, true);
  });
  assert.ok(calls.every((c) => c.url === 'http://127.0.0.1:4317/hooks?agent=opencode' && c.body.cwd === '/w'));
  // the event stream is consumed concurrently, so its Stops may land before or between the hook posts
  const evs = calls.flatMap((c) => agents.normalizeEvent('opencode', c.body)).sort((a, b) => ['UserPromptSubmit', 'PostToolUse', 'PostToolUseFailure', 'Stop'].indexOf(a.hook_event_name) - ['UserPromptSubmit', 'PostToolUse', 'PostToolUseFailure', 'Stop'].indexOf(b.hook_event_name));
  assert.deepEqual(evs.map((e) => e.hook_event_name), ['UserPromptSubmit', 'PostToolUse', 'PostToolUseFailure', 'Stop', 'Stop']);
  assert.equal(evs[0].prompt, 'hello');
  assert.equal(evs[1].tool_input.command, 'ls', 'args from the before event');
  assert.equal(evs[2].tool_input.command, 'bad');
  assert.equal(evs[1].tool_response.stdout, 'out');
  assert.equal(evs.filter((e) => e.stepwise_interrupted).length, 1);
});

test('V2 setup never throws or stalls when fetch fails, ctx is odd, or a hook gets garbage', async () => {
  await withFetch(() => new Promise(() => {}), async () => {
    const mod = await loadModule();
    for (const ctx of [undefined, null, {}, { tool: {}, session: 5, event: { subscribe() { throw new Error('x'); } } }]) {
      await assert.doesNotReject(async () => mod.default.setup(ctx));
    }
    const { ctx, reg } = fakeCtx();
    await mod.default.setup(ctx);
    for (const h of Object.values(reg.hooks)) for (const a of [undefined, null, 5, {}, { tool: 3, input: 'x', result: { content: [] } }]) await assert.doesNotReject(async () => h(a));
  });
});

test('a hanging @opencode/plugin import cannot stall plugin load (bounded ~200 ms, plain object fallback)', async () => {
  globalThis.__stepwiseImport = () => new Promise(() => {});
  try {
    const t0 = Date.now();
    const mod = await loadModule();
    const ms = Date.now() - t0;
    assert.ok(ms >= 150 && ms < 1500, `loaded in ${ms} ms (waits ~200 ms for the import, no longer)`);
    assert.deepEqual(Object.keys(mod.default).sort(), ['id', 'server', 'setup']);
  } finally { delete globalThis.__stepwiseImport; }
});

test('an import that rejects falls back to the plain object', async () => {
  globalThis.__stepwiseImport = () => Promise.reject(new Error('not found'));
  try {
    const mod = await loadModule();
    assert.deepEqual(Object.keys(mod.default).sort(), ['id', 'server', 'setup']);
  } finally { delete globalThis.__stepwiseImport; }
});

test('server() is spread next to define({id, setup}), never passed into define', async () => {
  const seen = [];
  globalThis.__stepwiseImport = async () => ({ Plugin: { define: (x) => { seen.push(Object.keys(x).sort()); return { id: x.id, setup: x.setup }; } } });
  try {
    const mod = await loadModule();
    assert.deepEqual(seen, [['id', 'setup']]);
    assert.equal(mod.default.id, 'stepwise');
    assert.equal(typeof mod.default.setup, 'function');
    assert.equal(typeof mod.default.server, 'function');
    assert.equal(typeof (await mod.default.server({ directory: '/w' }))['tool.execute.before'], 'function');
  } finally { delete globalThis.__stepwiseImport; }
});

test('V2 pairing: only when exactly one call is outstanding; parallel same-tool calls are sent unpaired', async () => {
  const calls = [];
  await withFetch((url, init) => { calls.push(JSON.parse(init.body)); return Promise.resolve({}); }, async () => {
    const { ctx, reg } = fakeCtx();
    await (await loadModule()).default.setup(ctx);
    const b = reg.hooks['tool.execute.before'], a = reg.hooks['tool.execute.after'];
    // two parallel edits, finishing in reverse order, no call ids
    await b({ tool: 'edit', sessionID: 's', input: { filePath: '/w/A.js', oldString: 'a', newString: 'b' } });
    await b({ tool: 'edit', sessionID: 's', input: { filePath: '/w/B.js', oldString: 'c', newString: 'd' } });
    await a({ tool: 'edit', sessionID: 's', status: 'completed', result: 'ok' });
    await a({ tool: 'edit', sessionID: 's', status: 'completed', result: 'ok' });
    // afterwards a lone call pairs normally again
    await b({ tool: 'bash', sessionID: 's', input: { command: 'ls' } });
    await a({ tool: 'bash', sessionID: 's', status: 'completed', result: 'x' });
    // and a lone edit after the ambiguity still pairs
    await b({ tool: 'edit', sessionID: 's', input: { filePath: '/w/C.js' } });
    await a({ tool: 'edit', sessionID: 's', status: 'completed', result: 'ok' });
  });
  const afters = calls.filter((c) => c.event === 'tool.execute.after');
  assert.equal(afters.length, 4);
  for (const x of afters.slice(0, 2)) { assert.equal(x.callID, ''); assert.equal(x.args, null); }
  assert.equal(afters[2].args.command, 'ls');
  assert.ok(afters[2].callID);
  assert.equal(afters[3].args.filePath, '/w/C.js');
});

test('V2: a before with no after (aborted tool) does not stop pairing for good; idle clears the session', async () => {
  const calls = [];
  await withFetch((url, init) => { calls.push(JSON.parse(init.body)); return Promise.resolve({}); }, async () => {
    const { ctx, reg } = fakeCtx();
    reg.live = true;
    const cleanup = await (await loadModule()).default.setup(ctx);
    const b = reg.hooks['tool.execute.before'], a = reg.hooks['tool.execute.after'];
    await b({ tool: 'edit', sessionID: 's', input: { filePath: '/w/A.js' } }); // denied: no after ever
    await b({ tool: 'edit', sessionID: 's', input: { filePath: '/w/B.js' } });
    await a({ tool: 'edit', sessionID: 's', status: 'completed', result: 'ok' }); // ambiguous
    reg.emit({ type: 'session.idle', properties: { sessionID: 's' } });
    await new Promise((r) => setTimeout(r, 20));
    await b({ tool: 'edit', sessionID: 's', input: { filePath: '/w/C.js' } });
    await a({ tool: 'edit', sessionID: 's', status: 'completed', result: 'ok' });
    cleanup();
  });
  const afters = calls.filter((c) => c.event === 'tool.execute.after');
  assert.equal(afters.length, 2);
  assert.equal(afters[0].callID, '');
  assert.equal(afters[1].args.filePath, '/w/C.js', 'lone call after idle pairs again');
  assert.ok(afters[1].callID);
});

test('V2: the after handler reads toolCallID like the before handler', async () => {
  const calls = [];
  await withFetch((url, init) => { calls.push(JSON.parse(init.body)); return Promise.resolve({}); }, async () => {
    const { ctx, reg } = fakeCtx();
    await (await loadModule()).default.setup(ctx);
    const b = reg.hooks['tool.execute.before'], a = reg.hooks['tool.execute.after'];
    await b({ tool: 'bash', sessionID: 's', toolCallID: 't1', input: { command: 'one' } });
    await b({ tool: 'bash', sessionID: 's', toolCallID: 't2', input: { command: 'two' } });
    await a({ tool: 'bash', sessionID: 's', toolCallID: 't2', status: 'completed', result: 'x' });
    await a({ tool: 'bash', sessionID: 's', toolCallID: 't1', status: 'completed', result: 'x' });
  });
  const afters = calls.filter((c) => c.event === 'tool.execute.after');
  assert.deepEqual(afters.map((x) => [x.callID, x.args.command]), [['t2', 'two'], ['t1', 'one']]);
});

test('plugin file: no static imports, no mutation of arguments, marker and port line present', () => {
  const src = fs.readFileSync(PLUGIN, 'utf8');
  assert.ok(src.startsWith('// stepwise:plugin'));
  assert.ok(src.includes('const PORT = 4317; // stepwise:port\n'));
  assert.ok(!/^\s*import\b|require\(/m.test(src), 'no static imports');
  assert.ok(!/^export (const|function|async)/m.test(src), 'only the default export (older loaders call every export)');
  assert.ok(!/\b(output|input|args)\.[\w.]+\s*=[^=]/.test(src), 'no assignment into passed-in objects');
  assert.ok(!/\bdelete (output|input)/.test(src));
});

// ---- STEPWISE_DEBUG_HOOKS ----

async function runServer(env, fn) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stepwise-dbg-'));
  const port = await new Promise((res) => { const s = http.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
  const child = spawn(process.execPath, [path.join(ROOT, 'server/index.js')], { env: { ...process.env, STEPWISE_DATA_DIR: dataDir, STEPWISE_PORT: String(port), ...env }, stdio: 'ignore' });
  try {
    for (let i = 0; i < 100; i++) {
      try { await fetch(`http://127.0.0.1:${port}/api/projects`); break; } catch { await new Promise((r) => setTimeout(r, 50)); }
    }
    await fn({ port, dataDir });
  } finally { child.kill(); }
}
const post = (port, body) => fetch(`http://127.0.0.1:${port}/hooks?agent=opencode`, { method: 'POST', body });

test('STEPWISE_DEBUG_HOOKS=1 appends raw bodies to hook-debug.jsonl', async () => {
  await runServer({ STEPWISE_DEBUG_HOOKS: '1' }, async ({ port, dataDir }) => {
    const r = await post(port, '{"event":"session.idle","sessionID":"s"}');
    assert.equal(r.status, 200);
    assert.equal((await post(port, 'not json')).status, 200);
    const lines = fs.readFileSync(path.join(dataDir, 'hook-debug.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.deepEqual(lines, ['{"event":"session.idle","sessionID":"s"}', 'not json']);
  });
});

test('without STEPWISE_DEBUG_HOOKS nothing is written; past 5 MB it stops', async () => {
  await runServer({ STEPWISE_DEBUG_HOOKS: '' }, async ({ port, dataDir }) => {
    await post(port, '{"event":"session.idle"}');
    assert.ok(!fs.existsSync(path.join(dataDir, 'hook-debug.jsonl')));
  });
  await runServer({ STEPWISE_DEBUG_HOOKS: '1' }, async ({ port, dataDir }) => {
    const f = path.join(dataDir, 'hook-debug.jsonl');
    fs.writeFileSync(f, 'x'.repeat(5 * 1024 * 1024 + 1));
    await post(port, '{"event":"session.idle"}');
    assert.equal(fs.statSync(f).size, 5 * 1024 * 1024 + 1);
  });
});
