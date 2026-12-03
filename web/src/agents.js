const NAMES = {
  claude: 'Claude Code', codex: 'Codex', cursor: 'Cursor', copilot: 'Copilot', gemini: 'Gemini CLI',
  windsurf: 'Windsurf', cline: 'Cline', opencode: 'OpenCode', grok: 'Grok CLI', watch: 'Watched changes'
};

export const agentName = (id) => NAMES[id] || 'your agent';

// The agent the user works in: the latest one that isn't basic mode; Claude Code before anything ran.
export function primaryAgent(data) {
  const agents = data?.agents || [];
  if (!agents.length) return 'claude';
  return agents.find((a) => a !== 'watch') || 'other';
}
export const primaryAgentName = (data) => agentName(primaryAgent(data));

// How to ask for a Stepwise workflow in a given agent. Agents with project commands get the
// slash command (Cline calls workflows by file name); Codex and basic mode use the plain-words
// requests the AGENTS.md block teaches.
const SLASH = new Set(['claude', 'cursor', 'copilot', 'gemini', 'windsurf', 'opencode', 'grok']);
const WORDS = {
  interview: (a) => `interview me about ${a || '<feature>'}`,
  plan: () => 'plan it',
  step: (a) => `do step ${a || 'N'}`,
  spec: (a) => `write a spec for ${a || '<feature>'}`,
  adr: (a) => `record the decision ${a || '<decision>'}`,
  progress: () => 'update progress'
};
export function commandFor(agent, name, arg) {
  const tail = arg ? ` ${arg}` : '';
  if (SLASH.has(agent)) return `/${name}${tail}`;
  if (agent === 'cline') return `/${name}.md${tail}`;
  return WORDS[name](arg);
}
export const commandIn = (data, name, arg) => commandFor(primaryAgent(data), name, arg);

// The stored view may be 'setup' for a project that has no Claude config; show Activity then.
export const visibleView = (view, data) => (view === 'setup' && !data?.hasClaudeConfig ? 'activity' : view);
