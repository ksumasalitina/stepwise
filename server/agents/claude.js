// Claude Code hook payloads are already the canonical event shape.
// Grok also runs the hooks in .claude/settings*.json; a project set up for Grok gets those
// events on its own route, so Grok's copies (only Grok sends camelCase hookEventName) are dropped.
export const normalize = (raw) => (Object.hasOwn(raw, 'hookEventName') ? [] : [raw]);
