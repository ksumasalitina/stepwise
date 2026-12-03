// OpenAI Codex CLI: command hooks in <project>/.codex/hooks.json (a trusted project layer).
// Codex has no project command dir; it relies on AGENTS.md.
import fs from 'node:fs';
import path from 'node:path';
import { FORWARDER_MARKER, fileHasMarker, isStepwiseCommand, mergeJsonHooks } from '../common.js';

// Codex runs hook commands in the session cwd, which may be a subdirectory of the project, and its
// docs (https://learn.chatgpt.com/docs/hooks) say to resolve repo-local hooks from the git root.
// The forwarder is taken from the cwd when it's there (Codex started at the project root, which
// may itself be a subfolder of the repo), else from the git root, else the relative path.
// Older setups wrote 'node .stepwise/hook.mjs codex'; both contain the marker uninstall looks for.
const COMMAND = 'node "$([ -f .stepwise/hook.mjs ] && echo . || git rev-parse --show-toplevel 2>/dev/null || echo .)/.stepwise/hook.mjs" codex';
const isOurs = (h) => h && isStepwiseCommand(h.command);
const file = (ctx) => path.join(ctx.project, '.codex', 'hooks.json');

const BAD = 'Unexpected format in .codex/hooks.json; fix it and re-run.';
const isObj = (x) => x && typeof x === 'object' && !Array.isArray(x);

// Validate the shape before touching anything.
function check(cfg) {
  if (cfg.hooks === undefined) return;
  if (!isObj(cfg.hooks)) throw new Error(BAD);
  for (const v of Object.values(cfg.hooks)) if (!Array.isArray(v)) throw new Error(BAD);
}

// Remove our entries; only groups that held one of ours are modified.
function strip(hooks) {
  for (const ev of Object.keys(hooks)) {
    if (!hooks[ev].some((g) => isObj(g) && Array.isArray(g.hooks) && g.hooks.some(isOurs))) continue;
    const out = [];
    for (const g of hooks[ev]) {
      if (!isObj(g) || !Array.isArray(g.hooks) || !g.hooks.some(isOurs)) { out.push(g); continue; }
      const rest = g.hooks.filter((h) => !isOurs(h));
      if (rest.length > 0) out.push({ ...g, hooks: rest });
    }
    if (out.length === 0) delete hooks[ev]; else hooks[ev] = out;
  }
}

export default {
  id: 'codex',
  label: 'Codex CLI',
  needsForwarder: true,
  install(ctx) {
    mergeJsonHooks(file(ctx), (cfg) => {
      check(cfg);
      cfg.hooks ||= {};
      strip(cfg.hooks);
      const hook = { type: 'command', command: COMMAND, timeout: 10 };
      const add = (ev, matcher) => {
        cfg.hooks[ev] ||= [];
        cfg.hooks[ev].push(matcher === undefined ? { hooks: [hook] } : { matcher, hooks: [hook] });
      };
      add('SessionStart');
      add('UserPromptSubmit');
      add('PreToolUse', '^(apply_patch|Edit|Write)$'); // snapshot files before the patch lands
      add('PostToolUse', '*');
      add('PermissionRequest', '*');
      add('Stop');
    });
    ctx.log('Added Stepwise hooks in .codex/hooks.json');
    ctx.log('Open Codex and run /hooks to trust the Stepwise hooks.');
  },
  uninstall(ctx) {
    const f = file(ctx);
    // a file without our command (never set up, or a user's own) is left byte for byte
    if (!fileHasMarker(f, FORWARDER_MARKER)) return;
    let emptied = false;
    mergeJsonHooks(f, (cfg) => {
      check(cfg);
      if (cfg.hooks) {
        strip(cfg.hooks);
        if (Object.keys(cfg.hooks).length === 0) delete cfg.hooks;
      }
      emptied = Object.keys(cfg).length === 0;
    });
    if (emptied) {
      fs.rmSync(f);
      try { fs.rmdirSync(path.dirname(f)); } catch { /* not empty */ }
    }
    ctx.log('Removed Stepwise hooks in .codex/hooks.json');
  },
  nextSteps(ctx) {
    return [`run \`codex\` in ${ctx.project}, then run /hooks and trust the Stepwise hooks. Codex reads hooks at start: if it was already open, restart it.`];
  }
};
