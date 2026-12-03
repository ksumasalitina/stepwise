// Runs setup for one project and a list of agent ids. Each agent is a module in ./agents/
// exporting { id, label, needsForwarder?, install(ctx), uninstall(ctx), nextSteps?(ctx) }.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ensureGitignore, ensureStepwiseConfig, installForwarder, removeAgentsBlock, upsertAgentsBlock } from './common.js';
import { agentName, commandFor } from '../../web/src/agents.js';

const AGENTS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'agents');
const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

// Every agent id that has a module in ./agents/, sorted.
export async function listAgents() {
  return fs.readdirSync(AGENTS_DIR).filter((f) => f.endsWith('.js')).map((f) => path.basename(f, '.js')).sort();
}

export async function loadAgent(id) {
  const mod = await import(pathToFileURL(path.join(AGENTS_DIR, `${id}.js`)).href);
  return mod.default;
}

// Expands CLI agent names: 'all' → every hook agent (basic mode, 'other', must be named
// explicitly); duplicates dropped. Throws on unknown ids.
export async function expandAgents(names) {
  const known = await listAgents();
  const out = [];
  for (const n of names.length ? names : ['claude']) {
    const ids = n === 'all' ? known.filter((id) => id !== 'other') : [n];
    for (const id of ids) {
      if (!known.includes(id)) throw new Error(`Unknown agent: ${id}. Valid agents: ${[...known, 'all'].join(', ')}`);
      if (!out.includes(id)) out.push(id);
    }
  }
  return out;
}

export async function runSetup({ project, agents, shared = false, port = 4317, force = false, uninstall = false, root = DEFAULT_ROOT, log, logError }) {
  const lines = [];
  const ctx = { project, port: Number(port), shared, force, root, log: (msg) => { lines.push(msg); if (log) log(msg); } };
  const report = (msg) => { lines.push(msg); (logError || log)?.(msg); };
  const known = await listAgents();
  for (const id of agents) if (!known.includes(id)) throw new Error(`Unknown agent: ${id}. Valid agents: ${[...known, 'all'].join(', ')}`);
  const mods = [];
  for (const id of agents) mods.push(await loadAgent(id));

  if (uninstall) {
    // Uninstall always removes Stepwise from every agent module, whatever --agent says.
    // Each module only touches files that hold Stepwise's own entries. A module that fails
    // is reported and the rest still run; the error is thrown once everything has run.
    const failed = [];
    const step = async (name, fn) => {
      try { await fn(); } catch (e) {
        failed.push(name);
        report(`Couldn't uninstall ${name}: ${/^Couldn't parse /.test(e.message) ? `${e.message}; fix it and re-run` : e.message}`);
      }
    };
    for (const id of known) await step(id, async () => (await loadAgent(id)).uninstall(ctx));
    await step('the AGENTS.md block', () => removeAgentsBlock(ctx));
    await step('.stepwise/', () => {
      const dir = path.join(project, '.stepwise');
      if (fs.existsSync(dir)) { fs.rmSync(dir, { recursive: true, force: true }); ctx.log('Removed .stepwise/'); }
    });
    if (failed.length) {
      const err = new Error(`Uninstall finished with errors in: ${failed.join(', ')}. Fix the files above and re-run --uninstall.`);
      err.lines = lines;
      err.failed = failed;
      throw err;
    }
    return lines;
  }

  if (mods.some((m) => m.needsForwarder)) {
    installForwarder(ctx);
    ensureGitignore(ctx);
  }
  upsertAgentsBlock(ctx);
  for (const m of mods) await m.install(ctx);
  ensureStepwiseConfig(ctx);

  const steps = mods.map((m) => ({ m, s: m.nextSteps ? m.nextSteps(ctx) : [] })).filter((x) => x.s.length);
  if (steps.length === 1) {
    const [first, ...rest] = steps[0].s;
    ctx.log(`\nDone. Start Stepwise (npm run dev in the stepwise folder), then ${first}`);
    rest.forEach((l) => ctx.log(l));
  } else {
    ctx.log(`\nDone. Start Stepwise (npm run dev in the stepwise folder)${steps.length ? ', then:' : '.'}`);
    for (const { m, s } of steps) ctx.log(`- ${m.label || m.id}: ${s.join(' ')}`);
  }
  ctx.log('How to ask for the workflows:');
  for (const m of mods) ctx.log(`- ${howToAsk(m.id)}`);
  ctx.log('Full guide for each agent: docs/using-agents.md in the stepwise folder.');
  return lines;
}

// One line on how to start the interview → plan → step loop in the given agent.
function howToAsk(id) {
  const name = id === 'other' ? 'Basic mode' : agentName(id);
  const [i, p, st] = [commandFor(id, 'interview', '<feature>'), commandFor(id, 'plan'), commandFor(id, 'step', '1')];
  if (i.startsWith('/')) return `${name}: ${i}, then ${p}, then ${st}`;
  return `${name}: ask in plain words: "${i}", then "${p}", then "${st}"`;
}
