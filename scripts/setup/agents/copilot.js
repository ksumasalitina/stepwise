// GitHub Copilot (CLI + VS Code): command hooks in <project>/.github/hooks/stepwise.json
// (Stepwise's own file) and prompt files in <project>/.github/prompts/<name>.prompt.md.
// Docs: https://docs.github.com/en/copilot/reference/hooks-reference
import fs from 'node:fs';
import path from 'node:path';
import { FORWARDER_MARKER, copyCommands, fileHasMarker, isStepwiseCommand, mergeJsonHooks } from '../common.js';

const COMMAND = 'node .stepwise/hook.mjs copilot';
// PascalCase keys (the docs table pairs each event with a PascalCase alias; only Stop and
// UserPromptSubmit are confirmed by payloads) make Copilot send snake_case payloads with hook_event_name. `notification` is the documented
// camelCase key (the docs list no PascalCase config key for it); its payload carries hook_event_name "Notification". preToolUse and
// permissionRequest are never registered: their stdout can carry a permission decision.
const EVENTS = ['UserPromptSubmit', 'PostToolUse', 'PostToolUseFailure', 'Stop', 'SessionEnd', 'notification'];
const MARKER = '<!-- stepwise:command -->';
const ARGS_TOKEN = 'the text after the command';

const file = (ctx) => path.join(ctx.project, '.github', 'hooks', 'stepwise.json');

// The documented per-hook `cwd` ("relative to repository root or absolute") pins the command to the
// project folder wherever Copilot was started. Relative to the nearest folder holding .git, so a
// committed (--shared) file works on every clone; no repository: no cwd (the command's own cwd).
function hookCwd(project) {
  for (let d = path.resolve(project); ; d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, '.git'))) return path.relative(d, project).split(path.sep).join('/') || '.';
    if (path.dirname(d) === d) return null;
  }
}
const promptsDir = (ctx) => path.join(ctx.project, '.github', 'prompts');
const BAD = 'Unexpected format in .github/hooks/stepwise.json; fix it and re-run.';
const isObj = (x) => x && typeof x === 'object' && !Array.isArray(x);
const isOurs = (h) => isObj(h) && [h.bash, h.powershell, h.command].some(isStepwiseCommand);

function check(cfg) {
  if (!isObj(cfg)) throw new Error(BAD);
  if (cfg.hooks === undefined) return;
  if (!isObj(cfg.hooks)) throw new Error(BAD);
  for (const v of Object.values(cfg.hooks)) if (!Array.isArray(v)) throw new Error(BAD);
}

// Removes our entries from event arrays that held one; arrays we leave empty are dropped.
function strip(hooks) {
  for (const ev of Object.keys(hooks)) {
    if (!hooks[ev].some(isOurs)) continue;
    const rest = hooks[ev].filter((h) => !isOurs(h));
    if (rest.length) hooks[ev] = rest; else delete hooks[ev];
  }
}

// VS Code prompt files: frontmatter (description, agent) + the body, tagged so uninstall
// only removes the files we wrote.
const wrap = (_name, text) => {
  const desc = text.match(/^---\r?\n[\s\S]*?^description:\s*(.+?)\s*$/m)?.[1] ?? '';
  const body = text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n+/, '').trimEnd();
  return `---\n${desc ? `description: ${desc}\n` : ''}agent: agent\n---\n\n${body}\n\n${MARKER}\n`;
};

function removePrompts(ctx) {
  const dir = promptsDir(ctx);
  if (!fs.existsSync(dir)) return;
  const names = fs.readdirSync(path.join(ctx.root, 'templates', 'commands')).filter((f) => f.endsWith('.md'));
  let removed = 0;
  for (const n of names) {
    const f = path.join(dir, n.replace(/\.md$/, '.prompt.md'));
    try {
      if (fs.readFileSync(f, 'utf8').includes(MARKER)) { fs.rmSync(f); removed++; }
    } catch { /* missing */ }
  }
  if (removed) ctx.log('Removed Stepwise prompts from .github/prompts/');
  try { fs.rmdirSync(dir); } catch { /* not empty */ }
}

export default {
  id: 'copilot',
  label: 'GitHub Copilot',
  needsForwarder: true,
  install(ctx) {
    mergeJsonHooks(file(ctx), (cfg) => {
      check(cfg);
      const out = cfg.version === undefined ? { version: 1, ...cfg } : cfg;
      out.hooks ||= {};
      strip(out.hooks);
      const cwd = hookCwd(ctx.project);
      for (const ev of EVENTS) {
        if (!Object.hasOwn(out.hooks, ev)) out.hooks[ev] = [];
        out.hooks[ev].push({ type: 'command', bash: COMMAND, powershell: COMMAND, ...(cwd ? { cwd } : {}), timeoutSec: 10 });
      }
      return out;
    });
    ctx.log('Added Stepwise hooks in .github/hooks/stepwise.json');
    copyCommands(ctx, promptsDir(ctx), { ext: '.prompt.md', argsToken: ARGS_TOKEN, wrap });
  },
  uninstall(ctx) {
    const f = file(ctx);
    // checked on the raw text first: a file without our command is never parsed or rewritten
    if (fileHasMarker(f, FORWARDER_MARKER)) {
      let drop = false, touched = false;
      let cur;
      try { cur = JSON.parse(fs.readFileSync(f, 'utf8')); } catch { throw new Error(`Couldn't parse ${f}`); }
      check(cur);
      // a file without our entries (not ours after all) is left byte for byte
      if (cur.hooks && Object.values(cur.hooks).some((a) => a.some(isOurs))) mergeJsonHooks(f, (cfg) => {
        touched = true;
        strip(cfg.hooks);
        // our own file: delete it once nothing but our scaffolding is left
        drop = Object.keys(cfg.hooks).length === 0 && Object.keys(cfg).every((k) => k === 'version' || k === 'hooks');
      });
      if (drop) fs.rmSync(f);
      if (touched) ctx.log('Removed Stepwise hooks in .github/hooks/stepwise.json');
    }
    removePrompts(ctx);
    for (const d of [path.join(ctx.project, '.github', 'hooks'), path.join(ctx.project, '.github')]) {
      try { fs.rmdirSync(d); } catch { /* missing or not empty */ }
    }
  },
  nextSteps() {
    return ['open the project in Copilot CLI or VS Code agent mode; the hooks load from .github/hooks/stepwise.json. If it was already open, restart it.'];
  }
};
