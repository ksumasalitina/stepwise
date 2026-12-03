// Cline: one executable script per event in <project>/.clinerules/hooks/ (named exactly after the
// event, no extension; JSON on stdin; empty stdout means "no control"), and slash commands as
// workflows in <project>/.clinerules/workflows/<name>.md.
// Docs: https://docs.cline.bot/customization/hooks, https://cline.bot/blog/cline-v3-36-hooks
// Cline hooks only run on macOS and Linux. PreToolUse is never registered (it can cancel a call).
import fs from 'node:fs';
import path from 'node:path';
import { copyCommands } from '../common.js';

const EVENTS = ['TaskStart', 'TaskResume', 'UserPromptSubmit', 'PostToolUse', 'TaskComplete', 'TaskCancel'];
const HOOK_MARKER = '# stepwise:hook';
const MARKER = '<!-- stepwise:command -->';
const ARGS_TOKEN = 'the text after the command';
const WIN = "Cline hooks don't run on Windows; use --agent other.";

// Never fails the hook: without node (or the forwarder) it drains stdin (shell builtins only) and prints nothing,
// which Cline reads as "no control". The forwarder prints nothing either.
const SCRIPT = `#!/bin/sh
${HOOK_MARKER}
cd "\${0%/*}/../.." 2>/dev/null
if command -v node >/dev/null 2>&1 && [ -f .stepwise/hook.mjs ]; then
  exec node .stepwise/hook.mjs cline
fi
while read -r _; do :; done
exit 0
`;

const hooksDir = (ctx) => path.join(ctx.project, '.clinerules', 'hooks');
const commandsDir = (ctx) => path.join(ctx.project, '.clinerules', 'workflows');
const recordFile = (ctx) => path.join(ctx.project, '.stepwise', 'cline-created.json');
const isOurs = (f) => { try { const t = fs.readFileSync(f, 'utf8'); return t.includes(HOOK_MARKER) && t.includes('.stepwise/hook.mjs'); } catch { return false; } };

// Workflows are plain markdown (no frontmatter), tagged so uninstall only removes what we wrote.
const wrap = (_name, text) => `${text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n+/, '').trimEnd()}\n\n${MARKER}\n`;

function readRecord(ctx) {
  try {
    const r = JSON.parse(fs.readFileSync(recordFile(ctx), 'utf8'));
    return { dirs: Array.isArray(r.dirs) ? r.dirs.filter((x) => typeof x === 'string') : [] };
  } catch { return { dirs: [] }; }
}

function removeCommands(ctx) {
  const dir = commandsDir(ctx);
  if (!fs.existsSync(dir)) return;
  const names = fs.readdirSync(path.join(ctx.root, 'templates', 'commands')).filter((f) => f.endsWith('.md'));
  let removed = 0;
  for (const n of names) {
    const f = path.join(dir, n);
    try { if (fs.readFileSync(f, 'utf8').includes(MARKER)) { fs.rmSync(f); removed++; } } catch { /* missing */ }
  }
  if (removed) ctx.log('Removed Stepwise workflows from .clinerules/workflows/');
  try { fs.rmdirSync(dir); } catch { /* not empty */ }
}

export default {
  id: 'cline',
  label: 'Cline',
  needsForwarder: true,
  install(ctx) {
    if (process.platform === 'win32') ctx.log(WIN);
    else {
      const dir = hooksDir(ctx);
      const rec = readRecord(ctx);
      for (const d of [path.join(ctx.project, '.clinerules'), dir]) {
        if (!fs.existsSync(d) && !rec.dirs.includes(d)) rec.dirs.push(d);
      }
      fs.mkdirSync(dir, { recursive: true });
      let added = 0;
      for (const ev of EVENTS) {
        const f = path.join(dir, ev);
        if (fs.existsSync(f) && !isOurs(f)) {
          ctx.log(`Skipped .clinerules/hooks/${ev}: you already have a hook with that name. Stepwise won't overwrite it.`);
          continue;
        }
        fs.writeFileSync(f, SCRIPT, { mode: 0o755 });
        fs.chmodSync(f, 0o755);
        added++;
      }
      fs.mkdirSync(path.dirname(recordFile(ctx)), { recursive: true });
      fs.writeFileSync(recordFile(ctx), JSON.stringify(rec) + '\n');
      if (added) ctx.log('Added Stepwise hooks in .clinerules/hooks/');
    }
    copyCommands(ctx, commandsDir(ctx), { argsToken: ARGS_TOKEN, wrap });
  },
  uninstall(ctx) {
    const dir = hooksDir(ctx);
    if (fs.existsSync(dir)) {
      let removed = 0;
      for (const ev of EVENTS) {
        const f = path.join(dir, ev);
        if (isOurs(f)) { fs.rmSync(f); removed++; }
      }
      if (removed) ctx.log('Removed Stepwise hooks in .clinerules/hooks/');
    }
    removeCommands(ctx);
    const rec = readRecord(ctx);
    for (const d of [dir, path.join(ctx.project, '.clinerules')]) {
      if (rec.dirs.includes(d)) { try { fs.rmdirSync(d); } catch { /* missing or not empty */ } }
    }
    fs.rmSync(recordFile(ctx), { force: true });
  },
  nextSteps(ctx) {
    return [`open ${ctx.project} in Cline; hooks load from .clinerules/hooks/ (macOS and Linux) and the workflows appear as /plan.md, /step.md, ... If it was already open, restart it.`];
  }
};
