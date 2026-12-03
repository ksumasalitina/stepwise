// Pure helpers for the agent fields that view() adds.
import fs from 'node:fs';
import path from 'node:path';

export const agentOf = (r) => (r && r.agent) || 'claude';

// Distinct agents across requests, most recent first.
export function agentsOf(requests) {
  const out = [];
  for (const r of [...requests].reverse()) {
    const a = agentOf(r);
    if (!out.includes(a)) out.push(a);
  }
  return out;
}

// Show Claude's setup only where Claude is used: it ran here, or nothing has run yet
// and the project has a .claude folder. A .claude folder alone in a project other
// agents use (e.g. committed team config) doesn't count.
export function hasClaudeConfig(cwd, agents) {
  if (agents.includes('claude')) return true;
  if (agents.length) return false;
  try { return fs.existsSync(path.join(cwd, '.claude')); } catch { return false; }
}

// The agent that raised the alert: the one owning that session, else the latest agent.
export function attentionView(attention, requests) {
  if (!attention) return null;
  const owner = [...requests].reverse().find((r) => r.sessionId === attention.sessionId);
  return { ...attention, agent: owner ? agentOf(owner) : (agentsOf(requests)[0] || 'claude') };
}
