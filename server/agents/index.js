// Adapter registry: turns each agent's raw hook payload into canonical events
// (Claude Code's hook payload shape, see the plan). New adapters plug in here.
import * as claude from './claude.js';
import * as codex from './codex.js';
import * as cursor from './cursor.js';
import * as copilot from './copilot.js';
import * as gemini from './gemini.js';
import * as windsurf from './windsurf.js';
import * as cline from './cline.js';
import * as opencode from './opencode.js';
import * as grok from './grok.js';

const ADAPTERS = { claude, codex, cursor, copilot, gemini, windsurf, cline, opencode, grok };
// The hook agents ('watch' basic mode has no hook payloads).
export const AGENT_IDS = Object.keys(ADAPTERS);

// Extra adapters registered at runtime. Used by tests only; production code
// never calls it.
const extra = new Map();
export function registerAdapter(id, mod) { extra.set(id, mod); }

const adapterFor = (agent) => (Object.hasOwn(ADAPTERS, agent) ? ADAPTERS[agent] : extra.get(agent));

export function normalizeEvent(agent, raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return [];
  const mod = adapterFor(agent);
  if (!mod) return [];
  try {
    const out = mod.normalize(raw);
    return Array.isArray(out) ? out.filter((e) => e && typeof e === 'object') : [];
  } catch (e) {
    console.error(`[hook:${agent}]`, e.message);
    return [];
  }
}

export function idleCloseMinutes(agent) {
  const m = adapterFor(agent)?.idleCloseMinutes;
  return typeof m === 'number' ? m : null;
}
