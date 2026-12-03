import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadServer, tempProject, lastRequest } from './helpers.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { handleHook, store } = await loadServer();
const agents = await import(pathToFileURL(path.join(ROOT, 'server/agents/index.js')).href);
const windsurf = await import(pathToFileURL(path.join(ROOT, 'server/agents/windsurf.js')).href);
const TEMPLATE = path.join(ROOT, 'templates/hook/stepwise-hook.mjs');
const events = JSON.parse(fs.readFileSync(path.join(ROOT, 'test/fixtures/windsurf/session.json'), 'utf8')).events;

const withCwd = (v, cwd) => (typeof v === 'string' ? v.replaceAll('$CWD', cwd)
  : Array.isArray(v) ? v.map((x) => withCwd(x, cwd))
  : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, withCwd(x, cwd)])) : v);

let n = 0;
const traj = () => `ws-traj-${++n}`;
const send = (raw) => { for (const ev of agents.normalizeEvent('windsurf', raw)) handleHook(ev, 'windsurf'); };
const mk = (cwd, t, action, tool_info, exec = 'e1') => ({ agent_action_name: action, trajectory_id: t, execution_id: exec, stepwise_cwd: cwd, tool_info });

test('windsurf is registered with a 10 minute idle close', () => {
  assert.ok(agents.AGENT_IDS.includes('windsurf'));
  assert.equal(agents.idleCloseMinutes('windsurf'), 10);
});

test('windsurf session replays through normalizeEvent and handleHook', () => {
  const cwd = tempProject({ 'src/a.js': 'a\n' });
  const a = path.join(cwd, 'src/a.js'), nw = path.join(cwd, 'src/new.js');
  const id = traj();
  for (const e of events) {
    const raw = { ...withCwd(e, cwd), trajectory_id: id };
    // post_write_code arrives once the edit landed
    if (raw.agent_action_name === 'post_write_code' && raw.tool_info.file_path === a) fs.writeFileSync(a, 'b\n');
    if (raw.agent_action_name === 'post_write_code' && raw.tool_info.file_path === nw) fs.writeFileSync(nw, 'export const n = 1;\n');
    send(raw);
  }
  const r = lastRequest(store, cwd);
  assert.equal(r.agent, 'windsurf');
  assert.equal(r.sessionId, id);
  assert.equal(r.prompt, 'add codes to src/a.js and create src/new.js');
  assert.deepEqual(r.timeline.map((t) => t.k), ['READ', 'EDIT', 'CREATE', 'MCP', 'RUN']);
  assert.equal(r.timeline[1].note, '+1 −1');
  assert.equal(r.timeline[3].tool, 'mcp__linear__list_issues');
  assert.equal(Object.keys(r.files).length, 2);
  assert.equal(r.files[a].change, 'Modified');
  assert.ok(r.files[a].add > 0 && r.files[a].del > 0);
  assert.equal(r.files[nw].change, 'Added');
  assert.equal(r.status, 'done');
  assert.equal(r.summary, 'Done.');
  assert.deepEqual(r.decisions, ['Used b']);
});

test('field mapping: trajectory id, cwd from the forwarder, command and read', () => {
  const t = 'traj-map';
  const [p] = windsurf.normalize(mk('/w', t, 'pre_user_prompt', { user_prompt: 'hi' }));
  assert.deepEqual([p.hook_event_name, p.session_id, p.cwd, p.prompt], ['UserPromptSubmit', t, '/w', 'hi']);
  const [c] = windsurf.normalize(mk('/w', t, 'post_run_command', { command_line: 'npm test', cwd: '/w/sub' }));
  assert.equal(c.hook_event_name, 'PostToolUse');
  assert.equal(c.tool_name, 'Bash');
  assert.equal(c.tool_input.command, 'npm test');
  assert.equal(c.cwd, '/w');
  const [r] = windsurf.normalize(mk('/w', t, 'post_read_code', { file_path: '/w/a.js' }));
  assert.deepEqual([r.tool_name, r.tool_input.file_path], ['Read', '/w/a.js']);
  // no stepwise_cwd: the cwd seen earlier in the trajectory, else the command's cwd
  const [r2] = windsurf.normalize({ agent_action_name: 'post_read_code', trajectory_id: t, tool_info: { file_path: '/w/b.js' } });
  assert.equal(r2.cwd, '/w');
  const [c2] = windsurf.normalize({ agent_action_name: 'post_run_command', trajectory_id: 'fresh', tool_info: { command_line: 'ls', cwd: '/other' } });
  assert.equal(c2.cwd, '/other');
});

test('pre_write_code gives a plain disk snapshot (no supplied before)', () => {
  const cwd = tempProject({ 'a.js': 'a\n' });
  const abs = path.join(cwd, 'a.js');
  const t = traj();
  windsurf.normalize(mk(cwd, t, 'pre_user_prompt', { user_prompt: 'p' }));
  const [pre] = windsurf.normalize(mk(cwd, t, 'pre_write_code', { file_path: abs, edits: [{ old_string: 'a', new_string: 'b' }] }));
  assert.equal(pre.hook_event_name, 'PreToolUse');
  assert.equal(pre.tool_name, 'Edit');
  assert.equal(pre.stepwise_before, undefined);
  assert.equal(pre.stepwise_before_unknown, undefined);
  const [post] = windsurf.normalize(mk(cwd, t, 'post_write_code', { file_path: abs, edits: [{ old_string: 'a', new_string: 'b' }] }));
  assert.equal(post.hook_event_name, 'PostToolUse');
  assert.equal(post.tool_use_id, pre.tool_use_id, 'post pairs with its pre');
});

test('post_write_code without a pre supplies stepwise_before via beforeContent', () => {
  const cwd = tempProject({ 'a.js': 'b\n' });
  const abs = path.join(cwd, 'a.js');
  const t = traj();
  const out = windsurf.normalize(mk(cwd, t, 'post_write_code', { file_path: abs, edits: [{ old_string: 'a', new_string: 'b' }] }));
  assert.deepEqual(out.map((e) => e.hook_event_name), ['PreToolUse', 'PostToolUse']);
  assert.deepEqual(out[0].stepwise_before, { [abs]: 'a\n' });
  assert.equal(out[0].tool_use_id, out[1].tool_use_id);
});

test('unknown before side gives Before unknown, never a guessed diff', () => {
  const cwd = tempProject({ 'x.js': 'now\n' });
  const abs = path.join(cwd, 'x.js');
  const t = traj();
  send(mk(cwd, t, 'pre_user_prompt', { user_prompt: 'p' }));
  send(mk(cwd, t, 'post_write_code', { file_path: abs, edits: [{ old_string: 'old', new_string: 'not-there' }] }));
  send(mk(cwd, t, 'post_cascade_response', { response: 'ok' }));
  const f = lastRequest(store, cwd).files[abs];
  assert.equal(f.note, 'Before unknown');
  assert.deepEqual(f.lines, []);
});

test('binary file edit shows note', () => {
  const cwd = tempProject({ 'img.png': Buffer.from([0x89, 0x50, 0x00, 0x01, 0x62]) });
  const abs = path.join(cwd, 'img.png');
  const t = traj();
  send(mk(cwd, t, 'pre_user_prompt', { user_prompt: 'edit image' }));
  assert.doesNotThrow(() => send(mk(cwd, t, 'post_write_code', { file_path: abs, edits: [{ old_string: 'a', new_string: 'b' }] })));
  send(mk(cwd, t, 'post_cascade_response', { response: 'ok' }));
  assert.equal(lastRequest(store, cwd).files[abs].note, 'Binary or large file — no diff');
});

test('post_mcp_tool_use maps to mcp__server__tool', () => {
  const [m] = windsurf.normalize(mk('/w', 'tm', 'post_mcp_tool_use', { mcp_server_name: 'git hub', mcp_tool_name: 'list_commits', mcp_tool_arguments: { n: 1 }, mcp_result: '...' }));
  assert.equal(m.tool_name, 'mcp__git_hub__list_commits');
  assert.deepEqual(m.tool_input, { n: 1 });
});

test('post_cascade_response is the Stop with the response as final message', () => {
  const [s] = windsurf.normalize(mk('/w', 'ts', 'post_cascade_response', { response: 'Summary: x' }));
  assert.equal(s.hook_event_name, 'Stop');
  assert.equal(s.last_assistant_message, 'Summary: x');
  assert.equal(s.stepwise_interrupted, undefined);
});

test('unknown event is dropped', () => {
  assert.deepEqual(agents.normalizeEvent('windsurf', { ...events[1], agent_action_name: 'SomethingNew' }), []);
});

test('observation-only pre hooks and unregistered events are dropped', () => {
  for (const ev of ['pre_read_code', 'pre_run_command', 'pre_mcp_tool_use', 'post_setup_worktree', 'post_cascade_response_with_transcript']) {
    assert.deepEqual(windsurf.normalize(mk('/w', 'td', ev, { file_path: '/w/a', command_line: 'ls', transcript_path: '/x' })), [], ev);
  }
});

test('malformed payloads degrade without throwing', () => {
  const t = 'tbad';
  assert.deepEqual(agents.normalizeEvent('windsurf', { agent_action_name: 'post_write_code', trajectory_id: t }), []);
  assert.deepEqual(agents.normalizeEvent('windsurf', { agent_action_name: 'post_write_code', trajectory_id: t, tool_info: { file_path: 42, edits: 'x' } }), []);
  assert.deepEqual(agents.normalizeEvent('windsurf', { agent_action_name: 'post_read_code', trajectory_id: t, tool_info: null }), []);
  const [m] = agents.normalizeEvent('windsurf', { agent_action_name: 'post_mcp_tool_use', trajectory_id: t, tool_info: null });
  assert.equal(m.tool_name, 'mcp__unknown__unknown');
  assert.deepEqual(m.tool_input, {});
  const [s] = agents.normalizeEvent('windsurf', { agent_action_name: 'post_run_command', trajectory_id: t, tool_info: null });
  assert.equal(s.tool_name, 'Bash');
  assert.equal(s.tool_input.command, '');
  const [st] = agents.normalizeEvent('windsurf', { agent_action_name: 'post_cascade_response', trajectory_id: t });
  assert.equal(st.last_assistant_message, '');
  assert.deepEqual(agents.normalizeEvent('windsurf', { agent_action_name: null }), []);
  assert.deepEqual(agents.normalizeEvent('windsurf', { agent_action_name: 'pre_user_prompt' }).map((e) => e.prompt), ['']);
});

test('per-trajectory state is bounded', () => {
  for (let i = 0; i < windsurf.MAX_TRAJECTORIES + 50; i++) windsurf.normalize({ agent_action_name: 'pre_write_code', trajectory_id: `bulk-${i}`, stepwise_cwd: '/w', tool_info: { file_path: `/w/f${i}` } });
  assert.ok(windsurf.stateSize() <= windsurf.MAX_TRAJECTORIES * 2);
});

// ---- forwarder --------------------------------------------------------------
function closedPort() {
  return new Promise((resolve) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });
}

test('RESPONSES.windsurf prints nothing for every documented event (no approval semantics)', async () => {
  const { responseFor } = await import(pathToFileURL(TEMPLATE).href);
  const names = ['pre_user_prompt', 'pre_read_code', 'post_read_code', 'pre_write_code', 'post_write_code', 'pre_run_command', 'post_run_command',
    'pre_mcp_tool_use', 'post_mcp_tool_use', 'post_cascade_response', 'post_cascade_response_with_transcript', 'post_setup_worktree', 'SomethingNew'];
  for (const raw of [...names.map((a) => JSON.stringify({ agent_action_name: a })), '', 'garbage', 'null']) assert.equal(responseFor('windsurf', raw), '', raw);
});

test('forwarder adds stepwise_cwd for windsurf, exits 0 and prints nothing', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stepwise-fwd-'));
  const file = path.join(dir, 'hook.mjs');
  let got = null;
  const http = await import('node:http');
  const server = http.createServer((req, res) => { let b = ''; req.on('data', (d) => (b += d)); req.on('end', () => { got = { url: req.url, body: JSON.parse(b) }; res.end('{}'); }); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  fs.writeFileSync(file, fs.readFileSync(TEMPLATE, 'utf8').replace(/^const PORT = \d+;/m, `const PORT = ${server.address().port};`));
  const work = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'stepwise-ws-')));
  const res = await new Promise((resolve) => {
    const child = spawn(process.execPath, [file, 'windsurf'], { cwd: work, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.on('exit', (code) => resolve({ code, stdout }));
    child.stdin.end(JSON.stringify({ agent_action_name: 'pre_user_prompt', trajectory_id: 't', tool_info: { user_prompt: 'x' } }));
  });
  server.close();
  assert.deepEqual(res, { code: 0, stdout: '' });
  assert.equal(got.url, '/hooks?agent=windsurf');
  assert.equal(got.body.stepwise_cwd, work);
  assert.equal(got.body.tool_info.user_prompt, 'x');
});

test('forwarder survives garbage stdin for windsurf', async () => {
  const port = await closedPort();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stepwise-fwd-'));
  const file = path.join(dir, 'hook.mjs');
  fs.writeFileSync(file, fs.readFileSync(TEMPLATE, 'utf8').replace(/^const PORT = \d+;/m, `const PORT = ${port};`));
  const r = await new Promise((resolve) => {
    const child = spawn(process.execPath, [file, 'windsurf'], { stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.on('exit', (code) => resolve({ code, stdout }));
    child.stdin.end('not json');
  });
  assert.deepEqual(r, { code: 0, stdout: '' });
});
