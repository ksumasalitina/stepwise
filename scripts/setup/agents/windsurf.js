// Windsurf (Cascade): command hooks in <project>/.windsurf/hooks.json
// ({ hooks: { <event>: [{ command }] } }) and slash commands as workflows in
// <project>/.windsurf/workflows/<name>.md. Docs: https://docs.windsurf.com/windsurf/cascade/hooks
import fs from 'node:fs';
import path from 'node:path';
import { FORWARDER_MARKER, copyCommands, fileHasMarker, isStepwiseCommand, mergeJsonHooks } from '../common.js';

const COMMAND = 'node .stepwise/hook.mjs windsurf';
// Exit 0 always means "proceed" for Windsurf and the forwarder always exits 0, so the two pre
// hooks (prompt text, snapshot before an edit) carry no approval semantics. pre_read_code,
// pre_run_command and pre_mcp_tool_use are never registered: they can block, so their post_*
// twins are used. No show_output: nothing from Stepwise shows in the Cascade UI.
const EVENTS = ['pre_user_prompt', 'pre_write_code', 'post_write_code', 'post_read_code', 'post_run_command', 'post_mcp_tool_use', 'post_cascade_response'];
const MARKER = '<!-- stepwise:command -->';
const ARGS_TOKEN = 'the text after the command';

const file = (ctx) => path.join(ctx.project, '.windsurf', 'hooks.json');
const commandsDir = (ctx) => path.join(ctx.project, '.windsurf', 'workflows');
const BAD = 'Unexpected format in .windsurf/hooks.json; fix it and re-run.';
const isObj = (x) => x && typeof x === 'object' && !Array.isArray(x);
const isOurs = (h) => isObj(h) && isStepwiseCommand(h.command);

function check(cfg) {
  if (!isObj(cfg)) throw new Error(BAD);
  if (cfg.hooks === undefined) return;
  if (!isObj(cfg.hooks)) throw new Error(BAD);
  for (const v of Object.values(cfg.hooks)) if (!Array.isArray(v)) throw new Error(BAD);
}

// What install created, so uninstall removes exactly that: { file, hooksKey, events }.
// Kept in .stepwise/ (local, removed on uninstall). Without a record, uninstall only removes
// our entries (and event arrays they leave empty), never the file or its keys.
const recordFile = (ctx) => path.join(ctx.project, '.stepwise', 'windsurf-created.json');
function readRecord(ctx) {
  try {
    const r = JSON.parse(fs.readFileSync(recordFile(ctx), 'utf8'));
    if (!isObj(r) || !Array.isArray(r.events)) return null;
    return { file: r.file === true, hooksKey: r.hooksKey === true, events: r.events.filter((x) => typeof x === 'string') };
  } catch { return null; }
}

// Removes our entries; only event arrays that held one of ours are touched. An array
// left empty is deleted if we created it (`created` null = no record: delete it).
function strip(hooks, created) {
  for (const ev of Object.keys(hooks)) {
    if (!hooks[ev].some(isOurs)) continue;
    const rest = hooks[ev].filter((h) => !isOurs(h));
    if (rest.length || (created && !created.includes(ev))) hooks[ev] = rest; else delete hooks[ev];
  }
}

// Workflows keep only a `description` frontmatter (Windsurf has no argument-hint) and are
// tagged so uninstall only removes what we wrote.
const wrap = (_name, text) => {
  const desc = text.match(/^---\r?\n[\s\S]*?^description:\s*(.+?)\s*$/m)?.[1];
  const body = text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n+/, '').trimEnd();
  return `${desc ? `---\ndescription: ${desc}\n---\n\n` : ''}${body}\n\n${MARKER}\n`;
};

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
  if (removed) ctx.log('Removed Stepwise workflows from .windsurf/workflows/');
  try { fs.rmdirSync(dir); } catch { /* not empty */ }
}

export default {
  id: 'windsurf',
  label: 'Windsurf',
  needsForwarder: true,
  install(ctx) {
    const f = file(ctx);
    const prev = readRecord(ctx);
    const existed = fs.existsSync(f);
    const rec = { file: prev ? prev.file : !existed, hooksKey: prev?.hooksKey ?? false, events: prev?.events ?? [] };
    mergeJsonHooks(f, (cfg) => {
      check(cfg);
      if (!prev) rec.hooksKey = cfg.hooks === undefined;
      cfg.hooks ||= {};
      strip(cfg.hooks, rec.events);
      rec.events = rec.events.filter((ev) => Object.hasOwn(cfg.hooks, ev));
      for (const ev of EVENTS) {
        if (!Object.hasOwn(cfg.hooks, ev)) { cfg.hooks[ev] = []; if (!rec.events.includes(ev)) rec.events.push(ev); }
        cfg.hooks[ev].push({ command: COMMAND });
      }
    });
    fs.mkdirSync(path.dirname(recordFile(ctx)), { recursive: true });
    fs.writeFileSync(recordFile(ctx), JSON.stringify(rec) + '\n');
    ctx.log('Added Stepwise hooks in .windsurf/hooks.json');
    copyCommands(ctx, commandsDir(ctx), { argsToken: ARGS_TOKEN, wrap });
  },
  uninstall(ctx) {
    const f = file(ctx);
    // checked on the raw text first: a file without our command is never parsed or rewritten
    if (fileHasMarker(f, FORWARDER_MARKER)) {
      const rec = readRecord(ctx);
      let cur;
      try { cur = JSON.parse(fs.readFileSync(f, 'utf8')); } catch { throw new Error(`Couldn't parse ${f}`); }
      check(cur);
      // a file without our entries is left byte for byte
      if (isObj(cur.hooks) && Object.values(cur.hooks).some((a) => a.some(isOurs))) {
        let emptied = false;
        mergeJsonHooks(f, (cfg) => {
          strip(cfg.hooks, rec ? rec.events : null);
          if (rec?.hooksKey && Object.keys(cfg.hooks).length === 0) delete cfg.hooks;
          emptied = !!rec?.file && Object.keys(cfg).length === 0;
        });
        if (emptied) fs.rmSync(f);
        ctx.log('Removed Stepwise hooks in .windsurf/hooks.json');
      }
    }
    removeCommands(ctx);
    fs.rmSync(recordFile(ctx), { force: true });
    try { fs.rmdirSync(path.join(ctx.project, '.windsurf')); } catch { /* missing or not empty */ }
  },
  nextSteps(ctx) {
    return [`open ${ctx.project} in Windsurf; hooks load from .windsurf/hooks.json and the workflows appear as /plan, /step, ... If it was already open, restart it.`];
  }
};
