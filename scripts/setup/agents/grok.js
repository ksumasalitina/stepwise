// Grok CLI: HTTP hooks in <project>/.grok/hooks/stepwise.json (a file that holds only Stepwise's
// hooks) and slash commands in <project>/.grok/commands/. Docs: ~/.grok/docs/user-guide/10-hooks.md.
// Grok posts to loopback http itself, so there is no forwarder and no `node` on the PATH needed.
// Grok skips project hooks until the folder is trusted (/hooks-trust or `grok --trust`).
import fs from 'node:fs';
import path from 'node:path';
import { copyCommands, ensureGitignoreLine } from '../common.js';

const MARKER = '<!-- stepwise:command -->';
const OURS = /\/hooks\?agent=grok"/;
const grokDir = (ctx) => path.join(ctx.project, '.grok');
const hooksFile = (ctx) => path.join(grokDir(ctx), 'hooks', 'stepwise.json');
const commandsDir = (ctx) => path.join(grokDir(ctx), 'commands');
const IGNORE_LINE = '.grok/hooks/stepwise.json';

function hooksConfig(port) {
  const hook = { type: 'http', url: `http://127.0.0.1:${port}/hooks?agent=grok`, timeout: 5 };
  const all = [{ hooks: [hook] }];
  return {
    hooks: {
      SessionStart: all,
      UserPromptSubmit: all,
      // Grok maps Claude's Edit/Write to its own edit tools; Stepwise reads the "before" here
      PreToolUse: [{ matcher: 'Edit|Write', hooks: [hook] }],
      PostToolUse: all,
      PostToolUseFailure: all,
      Stop: all,
      StopCancelled: all,
      Notification: all
    }
  };
}

const wrap = (_name, text) => `${text.trimEnd()}\n\n${MARKER}\n`;
const rmdirIfEmpty = (d) => { try { fs.rmdirSync(d); } catch { /* missing or not empty */ } };

function removeCommands(ctx) {
  const dir = commandsDir(ctx);
  if (!fs.existsSync(dir)) return;
  const names = fs.readdirSync(path.join(ctx.root, 'templates', 'commands')).filter((f) => f.endsWith('.md'));
  let removed = 0;
  for (const n of names) {
    const f = path.join(dir, n);
    try { if (fs.readFileSync(f, 'utf8').includes(MARKER)) { fs.rmSync(f); removed++; } } catch { /* missing */ }
  }
  if (removed) ctx.log('Removed Stepwise commands from .grok/commands/');
  rmdirIfEmpty(dir);
}

export default {
  id: 'grok',
  label: 'Grok CLI',
  needsForwarder: false,
  install(ctx) {
    const f = hooksFile(ctx);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, JSON.stringify(hooksConfig(ctx.port), null, 2) + '\n');
    ctx.log('Added Stepwise hooks in .grok/hooks/stepwise.json');
    ensureGitignoreLine(ctx, IGNORE_LINE);
    copyCommands(ctx, commandsDir(ctx), { argsToken: '$ARGUMENTS', wrap });
  },
  // Only a stepwise.json that holds our hook URL is removed; the .gitignore line is left (harmless).
  uninstall(ctx) {
    const f = hooksFile(ctx);
    try {
      if (OURS.test(fs.readFileSync(f, 'utf8'))) { fs.rmSync(f); ctx.log('Removed .grok/hooks/stepwise.json'); }
    } catch { /* missing */ }
    rmdirIfEmpty(path.dirname(f));
    removeCommands(ctx);
    rmdirIfEmpty(grokDir(ctx));
  },
  nextSteps(ctx) {
    return [
      `run \`grok\` in ${ctx.project}, then \`/hooks-trust\` once: Grok skips project hooks until the folder is trusted (or start it with \`grok --trust\`).`,
      'Check `/hooks` to see the Stepwise hooks. If Grok was already running there, restart it.'
    ];
  }
};
