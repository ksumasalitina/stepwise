// Claude Code: HTTP hooks in .claude/settings.local.json (settings.json with --shared)
// and the slash commands in .claude/commands/.
import fs from 'node:fs';
import path from 'node:path';
import { copyCommands, fileHasMarker, mergeJsonHooks } from '../common.js';

const isOurs = (h) => h && h.type === 'http' && typeof h.url === 'string' && /^http:\/\/(localhost|127\.0\.0\.1):\d+\/hooks$/.test(h.url);
// The raw-text form of the hook URL Stepwise installs; a settings file without it is never touched.
const URL_MARKER = /http:\/\/(localhost|127\.0\.0\.1):\d+\/hooks"/;

function writeHooks(ctx, install, settingsFile) {
  mergeJsonHooks(settingsFile, (settings) => {
    settings.hooks ||= {};
    // remove any previous Stepwise hooks so re-running is safe
    for (const ev of Object.keys(settings.hooks)) {
      settings.hooks[ev] = (settings.hooks[ev] || [])
        .map((group) => ({ ...group, hooks: (group.hooks || []).filter((h) => !isOurs(h)) }))
        .filter((group) => group.hooks.length > 0);
      if (settings.hooks[ev].length === 0) delete settings.hooks[ev];
    }
    if (install) {
      const hook = { type: 'http', url: `http://localhost:${ctx.port}/hooks`, timeout: 5 };
      const add = (ev, matcher) => {
        settings.hooks[ev] ||= [];
        settings.hooks[ev].push(matcher === undefined ? { hooks: [hook] } : { matcher, hooks: [hook] });
      };
      add('SessionStart');
      add('UserPromptSubmit');
      add('PreToolUse', 'Edit|MultiEdit|Write|NotebookEdit'); // snapshot files before they change
      add('PostToolUse', '*');
      add('PostToolUseFailure', '*');
      add('Stop');
      add('Notification'); // Claude is waiting for permission or input
    }
    if (Object.keys(settings.hooks).length === 0) delete settings.hooks;
  });
  ctx.log(`${install ? 'Added' : 'Removed'} Stepwise hooks in ${path.relative(ctx.project, settingsFile)}`);
}

export default {
  id: 'claude',
  label: 'Claude Code',
  needsForwarder: false,
  install(ctx) {
    writeHooks(ctx, true, path.join(ctx.project, '.claude', ctx.shared ? 'settings.json' : 'settings.local.json'));
    copyCommands(ctx, path.join(ctx.project, '.claude', 'commands'), { argsToken: '$ARGUMENTS' });
  },
  // Cleans both settings files; a file that doesn't exist or holds no Stepwise hook URL is
  // left byte for byte (never created, parsed or reformatted).
  uninstall(ctx) {
    for (const name of ['settings.local.json', 'settings.json']) {
      const file = path.join(ctx.project, '.claude', name);
      if (fileHasMarker(file, URL_MARKER)) writeHooks(ctx, false, file);
    }
  },
  nextSteps(ctx) {
    return [
      `run \`claude\` in ${ctx.project}.`,
      'If Claude Code was already running there, restart it so it picks up the hooks.'
    ];
  }
};
