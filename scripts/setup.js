#!/usr/bin/env node
// Connects a project to Stepwise:
//   - adds HTTP hooks to .claude/settings.local.json (or settings.json with --shared)
//   - copies the /interview, /plan, /step, /spec, /adr and /progress commands into .claude/commands/
//   - creates .stepwise.json with a guessed test command
//
// Usage: npm run setup -- /path/to/project [--shared] [--port 4317] [--force] [--uninstall]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const flag = (f) => args.includes(f);
const opt = (f, d) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : d; };
const target = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--port');

if (!target) {
  console.log('Usage: npm run setup -- /path/to/your/project [--shared] [--port 4317] [--force] [--uninstall]');
  process.exit(1);
}

const project = path.resolve(target);
if (!fs.existsSync(project)) { console.error(`Not found: ${project}`); process.exit(1); }
const port = Number(opt('--port', 4317));
const url = `http://localhost:${port}/hooks`;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const claudeDir = path.join(project, '.claude');
fs.mkdirSync(claudeDir, { recursive: true });
const settingsFile = path.join(claudeDir, flag('--shared') ? 'settings.json' : 'settings.local.json');

let settings = {};
if (fs.existsSync(settingsFile)) {
  try { settings = JSON.parse(fs.readFileSync(settingsFile, 'utf8')); }
  catch { console.error(`Couldn't parse ${settingsFile}; fix it and re-run.`); process.exit(1); }
}
settings.hooks ||= {};

const isOurs = (h) => h && h.type === 'http' && typeof h.url === 'string' && /^http:\/\/(localhost|127\.0\.0\.1):\d+\/hooks$/.test(h.url);

// remove any previous Stepwise hooks so re-running is safe
for (const ev of Object.keys(settings.hooks)) {
  settings.hooks[ev] = (settings.hooks[ev] || [])
    .map((group) => ({ ...group, hooks: (group.hooks || []).filter((h) => !isOurs(h)) }))
    .filter((group) => group.hooks.length > 0);
  if (settings.hooks[ev].length === 0) delete settings.hooks[ev];
}

if (!flag('--uninstall')) {
  const hook = { type: 'http', url, timeout: 5 };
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
fs.writeFileSync(settingsFile, JSON.stringify(settings, null, 2) + '\n');
console.log(`${flag('--uninstall') ? 'Removed' : 'Added'} Stepwise hooks in ${path.relative(project, settingsFile)}`);

if (flag('--uninstall')) process.exit(0);

// slash commands
const cmdDir = path.join(claudeDir, 'commands');
fs.mkdirSync(cmdDir, { recursive: true });
for (const f of fs.readdirSync(path.join(ROOT, 'templates', 'commands'))) {
  const dest = path.join(cmdDir, f);
  if (fs.existsSync(dest) && !flag('--force')) { console.log(`Kept existing .claude/commands/${f} (use --force to replace)`); continue; }
  fs.copyFileSync(path.join(ROOT, 'templates', 'commands', f), dest);
  console.log(`Added /${path.basename(f, '.md')} command`);
}

// .stepwise.json
const cfgFile = path.join(project, '.stepwise.json');
if (!fs.existsSync(cfgFile)) {
  let testCommand = null;
  const has = (f) => fs.existsSync(path.join(project, f));
  if (has('package.json')) {
    try {
      const pkg = JSON.parse(fs.readFileSync(path.join(project, 'package.json'), 'utf8'));
      const t = pkg.scripts?.test;
      if (t && !/no test specified/.test(t)) testCommand = has('pnpm-lock.yaml') ? 'pnpm test' : has('yarn.lock') ? 'yarn test' : 'npm test';
    } catch { /* ignore */ }
  } else if (has('pyproject.toml') || has('pytest.ini') || has('setup.cfg')) testCommand = 'pytest -q';
  else if (has('go.mod')) testCommand = 'go test ./... -v';
  else if (has('Cargo.toml')) testCommand = 'cargo test';
  fs.writeFileSync(cfgFile, JSON.stringify({ testCommand, runTestsAfterEachRequest: true, testTimeoutSeconds: 600 }, null, 2) + '\n');
  console.log(testCommand ? `Created .stepwise.json (tests: ${testCommand})` : 'Created .stepwise.json — set "testCommand" to enable test runs');
}

console.log(`\nDone. Start Stepwise (npm run dev in the stepwise folder), then run \`claude\` in ${project}.`);
console.log('If Claude Code was already running there, restart it so it picks up the hooks.');
