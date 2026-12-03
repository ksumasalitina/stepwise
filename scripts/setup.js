#!/usr/bin/env node
// Connects a project to Stepwise. One module per agent lives in scripts/setup/agents/.
//   --agent claude (default): HTTP hooks in .claude/settings.local.json (settings.json with --shared)
//                             and the /interview, /plan, /step, /spec, /adr, /progress commands
//   --agent other:            basic mode (Stepwise watches file changes)
//   --agent all:              every hook agent (not basic mode: name `other` explicitly)
// Every setup also adds the Stepwise workflows block to AGENTS.md and creates .stepwise.json.
//
// Usage: npm run setup -- /path/to/project [--agent <id>[,<id>]]... [--shared] [--port 4317] [--force] [--uninstall]
import fs from 'node:fs';
import path from 'node:path';
import { expandAgents, runSetup } from './setup/run.js';

const USAGE = 'Usage: npm run setup -- /path/to/your/project [--agent claude|codex|cursor|copilot|gemini|windsurf|cline|opencode|other|all (all = every hook agent, not other)] [--shared] [--port 4317] [--force] [--uninstall]';
const args = process.argv.slice(2);
const flag = (f) => args.includes(f);
const opt = (f, d) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : d; };
const VALUED = new Set(['--port', '--agent']);
const target = args.find((a, i) => !a.startsWith('--') && !VALUED.has(args[i - 1]));

if (!target) { console.log(USAGE); process.exit(1); }

const names = [];
args.forEach((a, i) => {
  if (a === '--agent') names.push(...String(args[i + 1] ?? '').split(','));
  else if (a.startsWith('--agent=')) names.push(...a.slice('--agent='.length).split(','));
});

let agents;
try { agents = await expandAgents(names.map((n) => n.trim()).filter(Boolean)); }
catch (e) { console.error(e.message); process.exit(1); }

const project = path.resolve(target);
if (!fs.existsSync(project)) { console.error(`Not found: ${project}`); process.exit(1); }

try {
  await runSetup({
    project,
    agents,
    shared: flag('--shared'),
    port: Number(opt('--port', 4317)),
    force: flag('--force'),
    uninstall: flag('--uninstall'),
    log: (msg) => console.log(msg),
    logError: (msg) => console.error(msg)
  });
} catch (e) {
  console.error(/^Couldn't parse /.test(e.message) ? `${e.message}; fix it and re-run.` : e.message);
  process.exit(1);
}
