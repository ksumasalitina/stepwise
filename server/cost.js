// Token usage and estimated cost per request, read from the Claude Code transcript.
// Prices are Anthropic API list prices in USD per 1M tokens. On a Claude
// subscription you don't pay per token, so treat the cost as an estimate of
// "what this would cost on the API". Override or add models in .stepwise.json:
//   "prices": { "claude-opus-5-5": { "input": 4, "output": 20, "cacheRead": 0.2 } }

// cacheWrite defaults to 1.25 × input (5-minute cache), cacheRead to 0.1 × input.
export const DEFAULT_PRICES = {
  'claude-fable-5-2': { input: 8, output: 40, cacheRead: 0.2 },
  'claude-mythos-5-2': { input: 8, output: 40, cacheRead: 0.2 },
  'claude-fable-5-1': { input: 10, output: 50 },
  'claude-mythos-5-1': { input: 10, output: 50 },
  'claude-fable-5': { input: 10, output: 50 },
  'claude-opus-5-5': { input: 4, output: 20, cacheRead: 0.2 },
  'claude-opus-5': { input: 5, output: 25 },
  'claude-opus-4-8': { input: 5, output: 25 },
  'claude-opus-4-7': { input: 5, output: 25 },
  'claude-opus-4-6': { input: 5, output: 25 },
  'claude-sonnet-5-5': { input: 2, output: 10, cacheRead: 0.1 },
  'claude-sonnet-5': { input: 2, output: 10 },
  'claude-sonnet-4-6': { input: 3, output: 15 },
  'claude-haiku-5-5': { input: 0.1, output: 0.5 },
  'claude-haiku-4-5': { input: 1, output: 5 }
};

// "claude-opus-5-5-20260101", "anthropic.claude-opus-5-5" or "claude-opus-5-5[1m]" -> price of claude-opus-5-5
export function priceFor(model, overrides = {}) {
  if (!model) return null;
  const table = { ...DEFAULT_PRICES, ...overrides };
  const m = String(model).toLowerCase().replace(/^.*?(claude-)/, '$1').replace(/\[.*\]$/, '');
  const key = Object.keys(table).filter((k) => m === k || m.startsWith(k + '-') || m.startsWith(k + '@')).sort((a, b) => b.length - a.length)[0];
  return key ? table[key] : null;
}

export function costOf(t, price) {
  if (!price) return null;
  const cw = price.cacheWrite ?? price.input * 1.25;
  const cr = price.cacheRead ?? price.input * 0.1;
  return (t.input * price.input + t.output * price.output + t.cacheWrite * cw + t.cacheRead * cr) / 1e6;
}

const empty = () => ({ input: 0, output: 0, cacheWrite: 0, cacheRead: 0 });

// Sums assistant-message usage in the transcript between `from` and `to` (ms).
// One API response can be written as several lines (one per content block)
// with the same usage, so each message id is counted once.
// Subagents write their own transcripts, so their tokens aren't included.
export function readTokens(transcriptPath, from, to, readTail, overrides) {
  const byModel = {};
  const seen = new Set();
  let text;
  try { text = readTail(transcriptPath); } catch { return null; }
  for (const line of text.split('\n')) {
    if (!line.includes('"usage"')) continue;
    let o;
    try { o = JSON.parse(line); } catch { continue; }
    const msg = o.message;
    if (o.type !== 'assistant' || !msg?.usage || o.isSidechain || msg.model === '<synthetic>') continue;
    const t = Date.parse(o.timestamp);
    if (!(t >= from) || (to && t > to)) continue;
    const id = msg.id || o.requestId || o.uuid;
    if (id) { if (seen.has(id)) continue; seen.add(id); }
    const u = msg.usage;
    const m = byModel[msg.model || 'unknown'] ||= empty();
    m.input += u.input_tokens || 0;
    m.output += u.output_tokens || 0;
    m.cacheWrite += u.cache_creation_input_tokens || 0;
    m.cacheRead += u.cache_read_input_tokens || 0;
  }
  const models = Object.keys(byModel);
  if (models.length === 0) return null;
  const total = empty();
  let cost = 0, priced = true;
  for (const [model, t] of Object.entries(byModel)) {
    for (const k of Object.keys(total)) total[k] += t[k];
    const c = costOf(t, priceFor(model, overrides));
    if (c == null) priced = false; else cost += c;
  }
  return { ...total, models, cost: priced ? cost : (cost || null), partial: !priced };
}

