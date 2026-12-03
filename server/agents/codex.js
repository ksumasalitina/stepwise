// OpenAI Codex CLI hooks -> canonical events.
// Docs: https://developers.openai.com/codex/hooks
// Event names match Claude's. Shell is `Bash` (tool_input.command); file edits are
// `apply_patch` (tool_input.command holds the patch text). Codex has no read tool, so
// plain read-only shell commands (cat, head, ...) are shown as READ.

const PATCH_HEADER = /^\*\*\* (?:(?:Update|Add|Delete) File|Move to):\s*(.+?)\s*$/gm;

// Paths named by the headers of an apply_patch patch, in order, without duplicates.
export function patchPaths(patchText) {
  if (typeof patchText !== 'string') return [];
  return [...new Set([...patchText.matchAll(PATCH_HEADER)].map((m) => m[1]))];
}

const SHELL_TOOLS = new Set(['Bash', 'shell', 'local_shell', 'container.exec', 'exec_command', 'shell_command']);
const PATCH_TOOLS = new Set(['apply_patch', 'ApplyPatch']);
const READ_CMD = /^(?:cat|head|tail|nl|less|more|bat)\s+(?:-[-\w=]+\s+)*([^\s|;&<>$`*?'"]+)\s*$/;
const SED_READ = /^sed\s+-n\s+'?[\d,$p;]+'?\s+([^\s|;&<>$`*?'"]+)\s*$/;

const commandText = (c) => {
  if (typeof c === 'string') return c;
  if (!Array.isArray(c)) return '';
  // ["bash", "-lc", "<cmd>"]: the script is the command
  if (c.length === 3 && /^(?:bash|sh|zsh)$/.test(c[0]) && /^-l?c$/.test(c[1]) && typeof c[2] === 'string') return c[2];
  return c.join(' ');
};

function toolResponse(r) {
  if (r == null) return r;
  if (typeof r === 'string') return { stdout: r };
  if (typeof r === 'object') {
    // tolerate {output}/{stdout}/{content}
    const out = r.stdout ?? r.output ?? r.content;
    return typeof out === 'string' && r.stdout === undefined ? { ...r, stdout: out } : r;
  }
  return { stdout: String(r) };
}

function mapTool(raw) {
  const name = raw.tool_name;
  const input = raw.tool_input && typeof raw.tool_input === 'object' ? raw.tool_input : {};
  if (PATCH_TOOLS.has(name)) {
    const text = [input.command, input.input, input.patch].find((x) => typeof x === 'string') ?? commandText(input.command);
    return { tool_name: 'Edit', tool_input: { file_paths: patchPaths(text) } };
  }
  if (SHELL_TOOLS.has(name)) {
    const command = commandText(input.command ?? input.cmd);
    // `bash -lc "<cmd>"` wrappers: look inside for the read test
    const inner = command.replace(/^(?:bash|sh|zsh)\s+-l?c\s+/, '').replace(/^(['"])(.*)\1$/s, '$2').trim();
    const m = inner.match(READ_CMD) || inner.match(SED_READ);
    if (m) return { tool_name: 'Read', tool_input: { file_path: m[1] } };
    return { tool_name: 'Bash', tool_input: { ...input, command } };
  }
  return { tool_name: name, tool_input: input };
}

const PASS = new Set(['SessionStart', 'UserPromptSubmit', 'Stop']);

export function normalize(raw) {
  const name = raw.hook_event_name;
  const base = { hook_event_name: name, session_id: raw.session_id, cwd: raw.cwd, transcript_path: raw.transcript_path ?? undefined };
  if (PASS.has(name)) {
    const ev = { ...base };
    if (name === 'UserPromptSubmit') ev.prompt = raw.prompt;
    if (name === 'Stop') ev.last_assistant_message = raw.last_assistant_message ?? '';
    return [ev];
  }
  if (name === 'PreToolUse' || name === 'PostToolUse') {
    const t = mapTool(raw);
    const ev = { ...base, ...t, tool_use_id: raw.tool_use_id };
    if (name === 'PostToolUse') ev.tool_response = toolResponse(raw.tool_response);
    return [ev];
  }
  if (name === 'PermissionRequest') {
    const input = raw.tool_input && typeof raw.tool_input === 'object' ? raw.tool_input : {};
    const what = input.description || commandText(input.command) || raw.tool_name || 'a tool';
    return [{ ...base, hook_event_name: 'Notification', notification_type: 'permission', message: `Codex needs permission: ${what}` }];
  }
  return [];
}
