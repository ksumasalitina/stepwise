// Gemini CLI: command hooks merged into <project>/.gemini/settings.json (only under "hooks")
// and slash commands as TOML in <project>/.gemini/commands/.
// Docs: https://geminicli.com/docs/hooks/reference/ , https://geminicli.com/docs/cli/custom-commands/
import fs from 'node:fs';
import path from 'node:path';
import { FORWARDER_MARKER, copyCommands, fileHasMarker, isStepwiseCommand, mergeJsonHooks } from '../common.js';

// Relative to the folder Gemini was started in (hooks run there, and Gemini reads
// .gemini/settings.json from there too). $GEMINI_PROJECT_DIR is that same folder in Gemini's
// source and would break under PowerShell, so it isn't used; an earlier build wrote
// 'node $GEMINI_PROJECT_DIR/.stepwise/hook.mjs gemini', and install/uninstall recognise both.
const COMMAND = 'node .stepwise/hook.mjs gemini';
// Never BeforeTool: its stdout can carry a decision and the docs don't say what empty stdout
// means. Edits are seen on AfterTool. Timeout is in milliseconds.
const EVENTS = ['SessionStart', 'BeforeAgent', 'AfterTool', 'AfterAgent', 'Notification'];
const MARKER = '# stepwise:command';
const ARGS_TOKEN = '{{args}}';

const file = (ctx) => path.join(ctx.project, '.gemini', 'settings.json');
const commandsDir = (ctx) => path.join(ctx.project, '.gemini', 'commands');
const BAD = 'Unexpected format in .gemini/settings.json; fix it and re-run.';
const isObj = (x) => x && typeof x === 'object' && !Array.isArray(x);
const isOurs = (h) => isObj(h) && isStepwiseCommand(h.command);
const groupHasOurs = (g) => g.hooks.some(isOurs);

function check(cfg) {
  if (!isObj(cfg)) throw new Error(BAD);
  if (cfg.hooks === undefined) return;
  if (!isObj(cfg.hooks)) throw new Error(BAD);
  for (const v of Object.values(cfg.hooks)) {
    if (!Array.isArray(v)) throw new Error(BAD);
    for (const g of v) if (!isObj(g) || (g.hooks !== undefined && !Array.isArray(g.hooks))) throw new Error(BAD);
  }
}

// What install created, so uninstall removes exactly that: { file, hooksKey, events }.
// Kept in .stepwise/ (local, removed on uninstall). Without a record, uninstall only removes
// our hooks (and event arrays they leave empty), never the file or its keys.
const recordFile = (ctx) => path.join(ctx.project, '.stepwise', 'gemini-created.json');
function readRecord(ctx) {
  try {
    const r = JSON.parse(fs.readFileSync(recordFile(ctx), 'utf8'));
    if (!isObj(r) || !Array.isArray(r.events)) return null;
    return { file: r.file === true, hooksKey: r.hooksKey === true, events: r.events.filter((x) => typeof x === 'string') };
  } catch { return null; }
}

// Removes our hook entries; groups that held only ours are dropped, foreign groups and
// foreign hooks in a mixed group stay. An event array left empty is deleted if we created
// it (`created` null = no record: delete it).
function strip(hooks, created) {
  for (const ev of Object.keys(hooks)) {
    if (!hooks[ev].some((g) => Array.isArray(g.hooks) && groupHasOurs(g))) continue;
    const groups = [];
    for (const g of hooks[ev]) {
      if (!Array.isArray(g.hooks) || !groupHasOurs(g)) { groups.push(g); continue; }
      const rest = g.hooks.filter((h) => !isOurs(h));
      if (rest.length) groups.push({ ...g, hooks: rest });
    }
    if (groups.length || (created && !created.includes(ev))) hooks[ev] = groups; else delete hooks[ev];
  }
}

const tomlStr = (s) => JSON.stringify(s);
// Gemini commands are TOML: description + a multi-line prompt, tagged with a comment so
// uninstall only removes the files we wrote.
const wrap = (_name, text) => {
  const desc = text.match(/^---\r?\n[\s\S]*?^description:\s*(.+?)\s*$/m)?.[1] ?? '';
  const body = text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n+/, '').trimEnd()
    .replaceAll('\\', '\\\\').replaceAll('"""', '""\\"');
  return `${desc ? `description = ${tomlStr(desc)}\n` : ''}prompt = """\n${body}\n"""\n\n${MARKER}\n`;
};

function removeCommands(ctx) {
  const dir = commandsDir(ctx);
  if (!fs.existsSync(dir)) return;
  const names = fs.readdirSync(path.join(ctx.root, 'templates', 'commands')).filter((f) => f.endsWith('.md'));
  let removed = 0;
  for (const n of names) {
    const f = path.join(dir, n.replace(/\.md$/, '.toml'));
    try {
      if (fs.readFileSync(f, 'utf8').includes(MARKER)) { fs.rmSync(f); removed++; }
    } catch { /* missing */ }
  }
  if (removed) ctx.log('Removed Stepwise commands from .gemini/commands/');
  try { fs.rmdirSync(dir); } catch { /* not empty */ }
}

export default {
  id: 'gemini',
  label: 'Gemini CLI',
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
        const group = { hooks: [{ name: 'stepwise', type: 'command', command: COMMAND, timeout: 5000 }] };
        cfg.hooks[ev].push(ev === 'AfterTool' ? { matcher: '*', ...group } : group);
      }
    });
    fs.mkdirSync(path.dirname(recordFile(ctx)), { recursive: true });
    fs.writeFileSync(recordFile(ctx), JSON.stringify(rec) + '\n');
    ctx.log('Added Stepwise hooks in .gemini/settings.json');
    copyCommands(ctx, commandsDir(ctx), { ext: '.toml', argsToken: ARGS_TOKEN, wrap });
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
      if (isObj(cur.hooks) && Object.values(cur.hooks).some((a) => a.some((g) => Array.isArray(g.hooks) && groupHasOurs(g)))) {
        let emptied = false;
        mergeJsonHooks(f, (cfg) => {
          strip(cfg.hooks, rec ? rec.events : null);
          if (rec?.hooksKey && Object.keys(cfg.hooks).length === 0) delete cfg.hooks;
          emptied = !!rec?.file && Object.keys(cfg).length === 0;
        });
        if (emptied) fs.rmSync(f);
        ctx.log('Removed Stepwise hooks in .gemini/settings.json');
      }
    }
    removeCommands(ctx);
    fs.rmSync(recordFile(ctx), { force: true });
    try { fs.rmdirSync(path.join(ctx.project, '.gemini')); } catch { /* missing or not empty */ }
  },
  nextSteps(ctx) {
    return [`run \`gemini\` in ${ctx.project}; check /hooks panel to see Stepwise hooks, and run /commands reload if it was already open.`];
  }
};
