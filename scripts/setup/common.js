// Shared setup steps used by scripts/setup/run.js and the agent modules in ./agents/.
// Every function takes a ctx = { project, port, shared, force, root, log(msg) }.
import fs from 'node:fs';
import path from 'node:path';

export const START_MARKER = '<!-- stepwise:start -->';
export const END_MARKER = '<!-- stepwise:end -->';
const PORT_LINE = /^const PORT = \d+; \/\/ stepwise:port$/m;

const rel = (ctx, file) => path.relative(ctx.project, file);

// Copies the hook forwarder to <project>/.stepwise/hook.mjs with ctx.port baked in.
export function installForwarder(ctx) {
  const src = fs.readFileSync(path.join(ctx.root, 'templates', 'hook', 'stepwise-hook.mjs'), 'utf8');
  if (!PORT_LINE.test(src)) throw new Error('Forwarder template has no "// stepwise:port" line');
  const dest = path.join(ctx.project, '.stepwise', 'hook.mjs');
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, src.replace(PORT_LINE, `const PORT = ${Number(ctx.port)}; // stepwise:port`));
  ctx.log(`Installed hook forwarder in ${rel(ctx, dest)}`);
}

// The well-formed Stepwise block: the first end marker together with the start marker nearest
// before it. A stray marker on its own never matches, so user text around it is never touched.
function findBlock(text) {
  for (let e = text.indexOf(END_MARKER); e >= 0; e = text.indexOf(END_MARKER, e + 1)) {
    const s = text.lastIndexOf(START_MARKER, e);
    if (s >= 0) return { start: s, end: e + END_MARKER.length };
  }
  return null;
}

// Adds the Stepwise workflow block to AGENTS.md, or refreshes it in place.
// Uses the file's own line ending (CRLF or LF).
export function upsertAgentsBlock(ctx) {
  const file = path.join(ctx.project, 'AGENTS.md');
  const existing = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
  const eol = existing && existing.includes('\r\n') ? '\r\n' : '\n';
  const block = fs.readFileSync(path.join(ctx.root, 'templates', 'AGENTS.block.md'), 'utf8').trim().replace(/\r?\n/g, eol);
  const found = existing ? findBlock(existing) : null;
  let next;
  if (existing === null || existing === '') next = block + eol;
  else if (found) next = existing.slice(0, found.start) + block + existing.slice(found.end);
  else next = existing + (existing.endsWith('\n') ? '' : eol) + eol + block + eol;
  if (next === existing) return;
  fs.writeFileSync(file, next);
  ctx.log(existing === null ? 'Created AGENTS.md with the Stepwise workflows' : 'Updated the Stepwise block in AGENTS.md');
}

// Removes the block (and the blank line added before it); deletes AGENTS.md if nothing else is left.
export function removeAgentsBlock(ctx) {
  const file = path.join(ctx.project, 'AGENTS.md');
  if (!fs.existsSync(file)) return;
  const text = fs.readFileSync(file, 'utf8');
  const found = findBlock(text);
  if (!found) return;
  const next = text.slice(0, found.start).replace(/\r?\n$/, '') + text.slice(found.end).replace(/^\r?\n/, '');
  if (next.trim() === '') fs.rmSync(file);
  else fs.writeFileSync(file, next);
  ctx.log('Removed the Stepwise block from AGENTS.md');
}

// Keeps the forwarder out of git unless the setup is --shared (then it must be committed).
export function ensureGitignore(ctx) {
  if (ctx.shared) return;
  const file = path.join(ctx.project, '.gitignore');
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  if (text.split(/\r?\n/).some((l) => ['.stepwise/', '.stepwise', '/.stepwise/', '/.stepwise'].includes(l.trim()))) return;
  fs.writeFileSync(file, text + (text && !text.endsWith('\n') ? '\n' : '') + '.stepwise/\n');
  ctx.log('Added .stepwise/ to .gitignore');
}

// Adds one line to the project's .gitignore unless it's already there (or --shared, where the
// file is meant to be committed).
export function ensureGitignoreLine(ctx, line) {
  if (ctx.shared) return;
  const file = path.join(ctx.project, '.gitignore');
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  if (text.split(/\r?\n/).some((l) => l.trim() === line)) return;
  fs.writeFileSync(file, text + (text && !text.endsWith('\n') ? '\n' : '') + line + '\n');
  ctx.log(`Added ${line} to .gitignore`);
}

function guessTestCommand(project) {
  const has = (f) => fs.existsSync(path.join(project, f));
  if (has('package.json')) {
    try {
      const pkg = JSON.parse(fs.readFileSync(path.join(project, 'package.json'), 'utf8'));
      const t = pkg.scripts?.test;
      if (t && !/no test specified/.test(t)) return has('pnpm-lock.yaml') ? 'pnpm test' : has('yarn.lock') ? 'yarn test' : 'npm test';
    } catch { /* ignore */ }
    return null;
  }
  if (has('pyproject.toml') || has('pytest.ini') || has('setup.cfg')) return 'pytest -q';
  if (has('go.mod')) return 'go test ./... -v';
  if (has('Cargo.toml')) return 'cargo test';
  return null;
}

// Creates .stepwise.json (guessing the test command) if missing, then shallow-merges `patch`.
export function ensureStepwiseConfig(ctx, patch) {
  const file = path.join(ctx.project, '.stepwise.json');
  if (!fs.existsSync(file)) {
    const testCommand = guessTestCommand(ctx.project);
    fs.writeFileSync(file, JSON.stringify({ testCommand, runTestsAfterEachRequest: true, testTimeoutSeconds: 600 }, null, 2) + '\n');
    ctx.log(testCommand ? `Created .stepwise.json (tests: ${testCommand})` : 'Created .stepwise.json — set "testCommand" to enable test runs');
  }
  if (!patch || Object.keys(patch).length === 0) return;
  const before = fs.readFileSync(file, 'utf8');
  mergeJsonHooks(file, (cfg) => { Object.assign(cfg, patch); });
  if (fs.readFileSync(file, 'utf8') !== before) ctx.log(`Updated .stepwise.json (${Object.keys(patch).join(', ')})`);
}

// Replaces the {{ARGS}} placeholder with the agent's own argument token.
export function renderCommand(templateText, argsToken) {
  return templateText.split('{{ARGS}}').join(argsToken);
}

// Renders templates/commands/*.md into `dir` as <name><ext>. Existing files are kept unless ctx.force.
export function copyCommands(ctx, dir, { ext = '.md', argsToken, wrap } = {}) {
  const srcDir = path.join(ctx.root, 'templates', 'commands');
  fs.mkdirSync(dir, { recursive: true });
  for (const f of fs.readdirSync(srcDir).filter((x) => x.endsWith('.md')).sort()) {
    const name = path.basename(f, '.md');
    const dest = path.join(dir, name + ext);
    if (fs.existsSync(dest) && !ctx.force) { ctx.log(`Kept existing ${rel(ctx, dest)} (use --force to replace)`); continue; }
    const text = renderCommand(fs.readFileSync(path.join(srcDir, f), 'utf8'), argsToken);
    fs.writeFileSync(dest, wrap ? wrap(name, text) : text);
    ctx.log(`Added /${name} command`);
  }
}

// Reads `file` as JSON ({} if missing), lets `mutate` change it (or return a replacement), writes it back.
// Throws `Couldn't parse <file>` without touching the file if it isn't valid JSON.
export function mergeJsonHooks(file, mutate) {
  let obj = {};
  if (fs.existsSync(file)) {
    try { obj = JSON.parse(fs.readFileSync(file, 'utf8')); }
    catch { throw new Error(`Couldn't parse ${file}`); }
  }
  const out = mutate(obj);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(out === undefined ? obj : out, null, 2) + '\n');
}

// Matches every form of the forwarder command Stepwise has written: the plain relative
// `node .stepwise/hook.mjs <agent>` and the root-resolving forms (Codex git root; an earlier
// build's `node $GEMINI_PROJECT_DIR/.stepwise/hook.mjs gemini`).
export const FORWARDER_MARKER = '.stepwise/hook.mjs';

// The node to put in a hook command. Editors started from the Dock (Cursor) don't get the
// shell's PATH, so a node installed by nvm/fnm/volta isn't found and the hook fails silently:
// use the absolute path of the node running setup. With --shared the config is committed for
// the team, so keep plain `node`. Re-run setup after switching Node versions.
export function nodeBin(ctx) {
  if (ctx.shared) return 'node';
  const bin = process.execPath;
  return /[^\w./+@-]/.test(bin) ? JSON.stringify(bin) : bin;
}

export function isStepwiseCommand(cmd) {
  return typeof cmd === 'string' && cmd.includes(FORWARDER_MARKER);
}

// True if `file` exists and its raw text contains `marker` (a string or RegExp). Uninstall
// checks this before parsing, so a file Stepwise never wrote to is never parsed or rewritten.
export function fileHasMarker(file, marker) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return false; }
  return typeof marker === 'string' ? text.includes(marker) : marker.test(text);
}

// Adds or removes ctx.project in <DATA_DIR>/watch-projects.json (the projects basic mode watches).
export function registerWatch(ctx, on) {
  const dataDir = process.env.STEPWISE_DATA_DIR || path.join(ctx.root, 'data');
  const file = path.join(dataDir, 'watch-projects.json');
  let list = [];
  try { list = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* missing or broken: start fresh */ }
  if (!Array.isArray(list)) list = [];
  let project = ctx.project;
  try { project = fs.realpathSync(project); } catch { /* keep as given */ }
  const has = list.includes(project);
  if (on === has) return;
  list = on ? [...list, project] : list.filter((p) => p !== project);
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(file, JSON.stringify(list, null, 2) + '\n');
  ctx.log(on ? 'Registered the project for basic mode (file watching)' : 'Unregistered the project from basic mode');
}
