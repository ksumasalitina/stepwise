// OpenCode has no command hooks: setup copies the Stepwise plugin (templates/opencode/stepwise.js, port
// rewritten) to <project>/.opencode/plugins/stepwise.js and the slash commands to .opencode/commands/.
// Docs: https://opencode.ai/docs/plugins/ (".opencode/plugins/" is auto-loaded),
// https://opencode.ai/docs/commands/ ("$ARGUMENTS"; ".opencode/commands/", the singular "command/" is legacy).
// The plugin posts straight to the server, so no forwarder is needed.
import fs from 'node:fs';
import path from 'node:path';
import { copyCommands } from '../common.js';

const PLUGIN_MARKER = '// stepwise:plugin';
const COMMAND_MARKER = '<!-- stepwise:command -->';
const ARGS_TOKEN = '$ARGUMENTS';
const PORT_LINE = /^const PORT = \d+; \/\/ stepwise:port$/m;

const base = (ctx) => path.join(ctx.project, '.opencode');
// Current docs name the plural dirs; uninstall also checks the legacy singular ones.
const pluginFile = (ctx) => path.join(base(ctx), 'plugins', 'stepwise.js');
const commandsDir = (ctx) => path.join(base(ctx), 'commands');

const isOurPlugin = (f) => { try { return fs.readFileSync(f, 'utf8').includes(PLUGIN_MARKER); } catch { return false; } };
const wrap = (_name, text) => `${text.trimEnd()}\n\n${COMMAND_MARKER}\n`;
const rmdirQuiet = (d) => { try { fs.rmdirSync(d); } catch { /* missing or not empty */ } };

function removeCommands(ctx, dir) {
  if (!fs.existsSync(dir)) return 0;
  const names = fs.readdirSync(path.join(ctx.root, 'templates', 'commands')).filter((f) => f.endsWith('.md'));
  let removed = 0;
  for (const n of names) {
    const f = path.join(dir, n);
    try { if (fs.readFileSync(f, 'utf8').includes(COMMAND_MARKER)) { fs.rmSync(f); removed++; } } catch { /* missing */ }
  }
  rmdirQuiet(dir);
  return removed;
}

export default {
  id: 'opencode',
  label: 'OpenCode',
  needsForwarder: false,
  install(ctx) {
    const src = fs.readFileSync(path.join(ctx.root, 'templates', 'opencode', 'stepwise.js'), 'utf8');
    if (!PORT_LINE.test(src)) throw new Error('OpenCode plugin template has no "// stepwise:port" line');
    const dest = pluginFile(ctx);
    if (fs.existsSync(dest) && !isOurPlugin(dest)) {
      ctx.log('Skipped .opencode/plugins/stepwise.js: a file you wrote is already there. Stepwise won\'t overwrite it.');
    } else {
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, src.replace(PORT_LINE, `const PORT = ${Number(ctx.port)}; // stepwise:port`));
      ctx.log('Installed the Stepwise plugin in .opencode/plugins/stepwise.js');
    }
    copyCommands(ctx, commandsDir(ctx), { argsToken: ARGS_TOKEN, wrap });
  },
  uninstall(ctx) {
    for (const dir of ['plugins', 'plugin']) {
      const f = path.join(base(ctx), dir, 'stepwise.js');
      if (isOurPlugin(f)) {
        fs.rmSync(f);
        ctx.log(`Removed the Stepwise plugin from .opencode/${dir}/`);
      }
      rmdirQuiet(path.dirname(f));
    }
    let removed = 0;
    for (const d of ['commands', 'command']) removed += removeCommands(ctx, path.join(base(ctx), d));
    if (removed) ctx.log('Removed Stepwise commands from .opencode/commands/');
    rmdirQuiet(base(ctx));
  },
  nextSteps(ctx) {
    return [`run \`opencode\` in ${ctx.project}; the plugin in .opencode/plugins/ loads at start (restart it if it was already open).`];
  }
};
