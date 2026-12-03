// Cursor: command hooks in <project>/.cursor/hooks.json ({ version: 1, hooks: { <event>: [{ command }] } })
// and slash commands as plain Markdown in <project>/.cursor/commands/.
import fs from 'node:fs';
import path from 'node:path';
import { FORWARDER_MARKER, copyCommands, fileHasMarker, isStepwiseCommand, mergeJsonHooks, nodeBin } from '../common.js';

// The full node path, not `node`: see nodeBin in ../common.js.
const command = (ctx) => `${nodeBin(ctx)} .stepwise/hook.mjs cursor`;
// Never a permission hook (beforeShellExecution, beforeMCPExecution, beforeReadFile): answering
// them could bypass Cursor's own approvals. So reads aren't shown for Cursor.
const EVENTS = ['beforeSubmitPrompt', 'afterFileEdit', 'afterShellExecution', 'afterMCPExecution', 'afterAgentResponse', 'stop'];
const MARKER = '<!-- stepwise:command -->';
const ARGS_TOKEN = 'the text after the command';

const file = (ctx) => path.join(ctx.project, '.cursor', 'hooks.json');
const commandsDir = (ctx) => path.join(ctx.project, '.cursor', 'commands');
const BAD = 'Unexpected format in .cursor/hooks.json; fix it and re-run.';
const isObj = (x) => x && typeof x === 'object' && !Array.isArray(x);
const isOurs = (h) => isObj(h) && isStepwiseCommand(h.command);

function check(cfg) {
  if (!isObj(cfg)) throw new Error(BAD);
  if (cfg.hooks === undefined) return;
  if (!isObj(cfg.hooks)) throw new Error(BAD);
  for (const v of Object.values(cfg.hooks)) if (!Array.isArray(v)) throw new Error(BAD);
}

// What install created, so uninstall removes exactly that and a user's own content
// (an empty event array, an empty "hooks", a file holding only "version") survives:
// { file, hooksKey, versionKey: boolean, events: string[] }. Kept in .stepwise/, which
// is local and removed on uninstall. Without a record, uninstall only removes our
// entries (and event arrays they leave empty), never the file or its keys.
const recordFile = (ctx) => path.join(ctx.project, '.stepwise', 'cursor-created.json');
function readRecord(ctx) {
  try {
    const r = JSON.parse(fs.readFileSync(recordFile(ctx), 'utf8'));
    if (!isObj(r) || !Array.isArray(r.events)) return null;
    return { file: r.file === true, hooksKey: r.hooksKey === true, versionKey: r.versionKey === true, events: r.events.filter((x) => typeof x === 'string') };
  } catch { return null; }
}

// Removes our entries; only event arrays that held one of ours are touched. An array
// left empty is deleted if we created it (`created` null = no record: delete it).
function strip(hooks, created) {
  let touched = false;
  for (const ev of Object.keys(hooks)) {
    if (!hooks[ev].some(isOurs)) continue;
    touched = true;
    const rest = hooks[ev].filter((h) => !isOurs(h));
    if (rest.length || (created && !created.includes(ev))) hooks[ev] = rest; else delete hooks[ev];
  }
  return touched;
}

// Cursor commands are plain Markdown sent as the prompt: drop the Claude frontmatter
// and tag the file so uninstall only removes what we wrote.
const wrap = (_name, text) => `${text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n+/, '').trimEnd()}\n\n${MARKER}\n`;

function removeCommands(ctx) {
  const dir = commandsDir(ctx);
  if (!fs.existsSync(dir)) return;
  const names = fs.readdirSync(path.join(ctx.root, 'templates', 'commands')).filter((f) => f.endsWith('.md'));
  let removed = 0;
  for (const n of names) {
    const f = path.join(dir, n);
    try {
      if (fs.readFileSync(f, 'utf8').includes(MARKER)) { fs.rmSync(f); removed++; }
    } catch { /* missing */ }
  }
  if (removed) ctx.log('Removed Stepwise commands from .cursor/commands/');
  try { fs.rmdirSync(dir); } catch { /* not empty */ }
}

export default {
  id: 'cursor',
  label: 'Cursor',
  needsForwarder: true,
  install(ctx) {
    const f = file(ctx);
    const prev = readRecord(ctx);
    const existed = fs.existsSync(f);
    const rec = { file: prev ? prev.file : !existed, hooksKey: prev?.hooksKey ?? false, versionKey: prev?.versionKey ?? false, events: prev?.events ?? [] };
    mergeJsonHooks(f, (cfg) => {
      check(cfg);
      if (!prev) { rec.hooksKey = cfg.hooks === undefined; rec.versionKey = cfg.version === undefined; }
      let out = cfg;
      // add "version" first, as in the docs; a user's own "version" stays where it is
      if (cfg.version === undefined) out = { version: 1, ...cfg };
      out.hooks ||= {};
      strip(out.hooks, rec.events);
      rec.events = rec.events.filter((ev) => Object.hasOwn(out.hooks, ev));
      for (const ev of EVENTS) {
        if (!Object.hasOwn(out.hooks, ev)) { out.hooks[ev] = []; if (!rec.events.includes(ev)) rec.events.push(ev); }
        out.hooks[ev].push({ command: command(ctx) });
      }
      return out;
    });
    fs.mkdirSync(path.dirname(recordFile(ctx)), { recursive: true });
    fs.writeFileSync(recordFile(ctx), JSON.stringify(rec) + '\n');
    ctx.log('Added Stepwise hooks in .cursor/hooks.json');
    copyCommands(ctx, commandsDir(ctx), { argsToken: ARGS_TOKEN, wrap });
  },
  uninstall(ctx) {
    const f = file(ctx);
    // a file without our command is left byte for byte
    if (fileHasMarker(f, FORWARDER_MARKER)) {
      const rec = readRecord(ctx);
      let emptied = false;
      mergeJsonHooks(f, (cfg) => {
        check(cfg);
        if (cfg.hooks) strip(cfg.hooks, rec ? rec.events : null);
        if (rec?.hooksKey && isObj(cfg.hooks) && Object.keys(cfg.hooks).length === 0) delete cfg.hooks;
        if (rec?.versionKey && cfg.version === 1) delete cfg.version;
        emptied = !!rec?.file && Object.keys(cfg).length === 0;
      });
      if (emptied) fs.rmSync(f);
      ctx.log('Removed Stepwise hooks in .cursor/hooks.json');
    }
    removeCommands(ctx);
    fs.rmSync(recordFile(ctx), { force: true });
    try { fs.rmdirSync(path.join(ctx.project, '.cursor')); } catch { /* missing or not empty */ }
  },
  nextSteps(ctx) {
    return [`open ${ctx.project} in Cursor; the hooks load from .cursor/hooks.json (check Settings → Hooks). If it was already open, restart it.`];
  }
};
