#!/usr/bin/env node
// Replays a realistic Claude Code session against a throwaway sample project,
// so you can see Stepwise working before connecting a real project.
// Needs the server running (npm run dev). Usage: npm run demo
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

const PORT = Number(process.env.STEPWISE_PORT || 4317);
const URL_ = `http://localhost:${PORT}/hooks`;
const dir = path.join(os.tmpdir(), 'stepwise-demo-shop');
const session = crypto.randomUUID();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

fs.rmSync(dir, { recursive: true, force: true });
fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
fs.mkdirSync(path.join(dir, 'test'), { recursive: true });
const w = (rel, text) => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), text); };

w('package.json', JSON.stringify({ name: 'demo-shop', type: 'module', scripts: { test: 'node --test' } }, null, 2));
w('.stepwise.json', JSON.stringify({ testCommand: 'node --test', runTestsAfterEachRequest: true }, null, 2));
w('src/cart.js', `export function cartTotal(cart) {\n  const subtotal = cart.items.reduce((s, i) => s + i.price * i.qty, 0);\n  return round2(subtotal * (1 + cart.taxRate));\n}\n\nconst round2 = (n) => Math.round(n * 100) / 100;\n`);
w('src/flags.js', `export const flags = {\n  newCheckout: false,\n};\n`);
// a stand-in transcript, so the demo can show hooks that reported back
const transcript = path.join(dir, '.demo-transcript.jsonl');
const hookEntry = (hookName, hookEvent, command, type = 'hook_success') =>
  fs.appendFileSync(transcript, JSON.stringify({ type: 'attachment', timestamp: new Date().toISOString(), attachment: { type, hookName, hookEvent, command, exitCode: type === 'hook_success' ? 0 : 1 } }) + '\n');
// assistant turns with token usage, so the demo shows tokens and cost
let msgN = 0;
const usageEntry = (input, output, cacheRead = 0, cacheWrite = 0, model = 'claude-opus-5-5') =>
  fs.appendFileSync(transcript, JSON.stringify({ type: 'assistant', timestamp: new Date().toISOString(), message: { id: `msg_demo_${++msgN}`, model, usage: { input_tokens: input, output_tokens: output, cache_read_input_tokens: cacheRead, cache_creation_input_tokens: cacheWrite } } }) + '\n');
fs.writeFileSync(transcript, '');
hookEntry('SessionStart:startup', 'SessionStart', '~/.claude/hooks/load-context.sh');

w('docs/specs/discount-codes.md', `# Spec: Discount codes at checkout

Status: approved
Source: [[INTERVIEW]] Q1–Q4

## Summary
Customers enter one discount code at checkout. Codes are a percentage (max 50%) or a fixed amount, and apply before tax.

## Requirements
- [x] R1: Percentage capped at 50% (test: caps percentage at 50%)
- [x] R2: Total never below zero (test: fixed discount never goes below zero)
- [ ] R3: Discount applied before tax (test: applies discount before tax)
- [ ] R4: Expired codes are ignored (test: ignores expired code)

## Data model
\`\`\`ts
type DiscountCode = { code: string; kind: 'percent' | 'fixed'; value: number; expiresAt: string }
\`\`\`

## Rules
| Kind | Applies to | Limit |
|---|---|---|
| percent | subtotal, before tax | 50% |
| fixed | subtotal, before tax | never below 0 |
`);
w('docs/adr/0001-apply-discount-before-tax.md', `# ADR-0001: Apply discounts before tax

Status: accepted
Date: 2026-11-24

## Context
Tax rules differ by region, and most require tax on the discounted price. See [[discount-codes]].

## Decision
\`cartTotal\` applies the discount to the subtotal, then adds tax.

## Consequences
- Totals match what the payment provider expects.
- A future "after tax" promotion would need a separate code path.
`);
w('docs/PROGRESS.md', `# Progress

Related: [[discount-codes]] · [[0001-apply-discount-before-tax]]

## Done
- Interview and plan for discount codes
- Step 1: \`applyDiscount()\` with tests

## Next
- Step 2: apply the code in \`cartTotal\`

## Blocked
- Step 3 (admin) waits on Q5: usage limits

## Open questions
- Should codes be case-insensitive?
`);
w('docs/ARCHITECTURE.md', `# Architecture

- \`src/cart.js\` — cart totals
- \`src/discount.js\` — discount maths, no I/O
`);

w('test/cart.test.js', `import { test } from 'node:test';\nimport assert from 'node:assert';\nimport { cartTotal } from '../src/cart.js';\n\nconst cart = { items: [{ price: 50, qty: 2 }], taxRate: 0.08 };\n\ntest('totals items with tax', () => assert.equal(cartTotal(cart), 108));\n`);

async function send(ev) {
  try {
    await fetch(URL_, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ session_id: session, cwd: dir, transcript_path: transcript, ...ev }) });
  } catch {
    console.error(`Can't reach Stepwise on ${URL_}. Start it first with: npm run dev`);
    process.exit(1);
  }
}
const prompt = (p) => send({ hook_event_name: 'UserPromptSubmit', prompt: p });
const stop = (msg) => {
  // two API calls per request: the tool-calling turn and the final answer
  usageEntry(1200, 900 + msg.length * 4, 18000 + msgN * 6000, 4000);
  usageEntry(300, msg.length * 2, 24000 + msgN * 6000, 1500);
  return send({ hook_event_name: 'Stop', last_assistant_message: msg });
};
let tid = 0;
async function tool(name, input, response = {}, change) {
  const id = `toolu_${++tid}`;
  if (['Edit', 'Write', 'MultiEdit'].includes(name)) await send({ hook_event_name: 'PreToolUse', tool_name: name, tool_input: input, tool_use_id: id });
  if (change) change();
  await send({ hook_event_name: 'PostToolUse', tool_name: name, tool_input: input, tool_response: response, tool_use_id: id });
  await sleep(350);
}
const edit = (rel, from, to) => tool('Edit', { file_path: path.join(dir, rel), old_string: from, new_string: to }, {}, () => {
  const f = path.join(dir, rel); fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace(from, to));
});
const write = (rel, text) => tool('Write', { file_path: path.join(dir, rel), content: text }, {}, () => w(rel, text));
const read = (rel) => tool('Read', { file_path: path.join(dir, rel) });

console.log(`Sample project: ${dir}`);
await send({ hook_event_name: 'SessionStart', source: 'startup' });

// 1. Interview
await prompt('/interview customers can apply a discount code at checkout');
await tool('Skill', { skill: 'brainstorming' });
await read('src/cart.js');
await tool('Agent', { subagent_type: 'Explore', description: 'Find checkout and pricing code', prompt: 'Find where totals are computed' });
await tool('Grep', { pattern: 'cartTotal' }, { numFiles: 2 });
await write('INTERVIEW.md', `# Interview: Discount codes at checkout

## Q1: Who creates discount codes?
Why: Decides whether we need an admin screen in this feature
A: Only admins, from the existing admin panel.

## Q2: Can a customer combine several codes on one order?
Why: Stacking changes the data model and the total calculation
A: No, one code per order.

## Q3: Percentage off, a fixed amount, or both?
Why: Determines the discount types to support
A: Both. Cap percentage codes at 50%.

## Q4: Does the discount apply before or after tax?
Why: Changes every total
A: Before tax.

## Q5: Should admins be able to limit how many times a code can be used?
Why: Step 3 (admin) needs to know whether to store a usage counter
A:

## Understood
- One code per order (Q2)
- Percentage (max 50%) or fixed amount (Q3)
- Discount is applied before tax (Q4)

## Out of scope
- Stacking codes
- Per-customer limits
`);
await stop('I read the checkout code and wrote 5 questions to INTERVIEW.md. 4 are answered; Q5 is still open.');
console.log('  #1 interview');
await sleep(800);

// 2. Plan
await prompt('/plan');
await read('INTERVIEW.md');
await write('PLAN.md', `# Plan: Customers can apply a discount code at checkout

Out of scope: stacking codes, per-customer limits

## Step 1: Discount calculation
Status: next
Files: src/discount.js, test/discount.test.js
A pure function that applies a percentage or fixed code to an amount.
- [ ] Percentage capped at 50% (test: caps percentage at 50%)
- [ ] Total never below zero (test: fixed discount never goes below zero)

## Step 2: Apply discount in cart total
Status: pending
Files: src/cart.js, test/cart.test.js
cartTotal takes an optional code and applies it before tax.
- [ ] Discount applied before tax (test: applies discount before tax)
- [ ] Expired codes are ignored (test: ignores expired code)

## Step 3: Admin: create and disable codes
Status: pending
Files: src/admin/*
Blocked on Q5 (usage limits).
- [ ] Only admins can create codes
`);
await stop('Summary:\nWrote a 3-step plan from the interview.\n\nDecisions:\n- Put the admin screen last because Q5 is still open.');
console.log('  #2 plan');
await sleep(800);

// 3. Step 1
await prompt('/step 1');
await read('PLAN.md');
await edit('PLAN.md', '## Step 1: Discount calculation\nStatus: next', '## Step 1: Discount calculation\nStatus: in-progress');
await write('src/discount.js', `const MAX_PERCENT = 50; // agreed in interview (Q3)

export function applyDiscount(amount, code) {
  if (!code) return amount;
  if (code.kind === 'percent') {
    const pct = Math.min(code.value, MAX_PERCENT);
    return amount * (1 - pct / 100);
  }
  return Math.max(0, amount - code.value);
}
`);
await write('test/discount.test.js', `import { test } from 'node:test';
import assert from 'node:assert';
import { applyDiscount } from '../src/discount.js';

test('caps percentage at 50%', () => assert.equal(applyDiscount(100, { kind: 'percent', value: 80 }), 50));
test('fixed discount never goes below zero', () => assert.equal(applyDiscount(10, { kind: 'fixed', value: 25 }), 0));
`);
await tool('Bash', { command: 'node --test' }, { stdout: '# tests 3\n# pass 3\n# fail 0' });
hookEntry('PostToolUse:Bash', 'PostToolUse', 'npx prettier --check src', 'hook_non_blocking_error');
await tool('Agent', { subagent_type: 'code-reviewer', description: 'Review discount.js' });
await edit('PLAN.md', 'Status: in-progress', 'Status: done');
await edit('PLAN.md', '## Step 2: Apply discount in cart total\nStatus: pending', '## Step 2: Apply discount in cart total\nStatus: next');
await stop('Summary:\nAdded applyDiscount() for percentage and fixed codes, with tests for both criteria.\n\nDecisions:\n- Percentage values above 50 are silently capped rather than rejected.');
console.log('  #3 step 1');
await sleep(2500);

// 4. Step 2 — introduces a failing test and touches a file outside the plan
await prompt('/step 2');
await read('src/cart.js');
await edit('src/cart.js', `export function cartTotal(cart) {\n  const subtotal = cart.items.reduce((s, i) => s + i.price * i.qty, 0);\n  return round2(subtotal * (1 + cart.taxRate));\n}`,
  `import { applyDiscount } from './discount.js';\n\nexport function cartTotal(cart, code, now = new Date()) {\n  const subtotal = cart.items.reduce((s, i) => s + i.price * i.qty, 0);\n  const usable = code && new Date(code.expiresAt) >= now;\n  const base = usable ? applyDiscount(subtotal, code) : subtotal;\n  return round2(base * (1 + cart.taxRate));\n}`);
await edit('src/flags.js', '  newCheckout: false,\n', '  newCheckout: false,\n  // roll out discounts gradually\n  discountCodes: true,\n');
await edit('test/cart.test.js', `test('totals items with tax', () => assert.equal(cartTotal(cart), 108));\n`,
  `test('totals items with tax', () => assert.equal(cartTotal(cart), 108));
test('applies discount before tax', () => assert.equal(cartTotal(cart, { kind: 'percent', value: 10, expiresAt: '2999-01-01' }), 97.2));
test('ignores expired code', () => {
  const code = { kind: 'percent', value: 10, expiresAt: '2026-01-01T00:00:00Z' };
  assert.equal(cartTotal(cart, code, new Date('2026-01-01T00:00:00Z')), 108);
});
`);
await send({ hook_event_name: 'Notification', message: 'Claude needs your permission to use Bash', notification_type: 'permission_prompt' });
console.log('  … waiting for permission (see the alert in Stepwise)');
await sleep(3000);
await tool('Bash', { command: 'node --test' }, { stdout: 'not ok 4 - ignores expired code\n# tests 5\n# pass 4\n# fail 1' });
await stop('Summary:\ncartTotal() now accepts an optional code and applies it before tax. One test fails: an expired code is still applied on its expiry day.\n\nDecisions:\n- Discount applies before tax (Q4).\n- Added a discountCodes feature flag in src/flags.js so it can be rolled out gradually — not in the plan.');
console.log('  #4 step 2 (1 failing test, 1 file outside plan)');
await sleep(2500);

// 5. Fix
await prompt('Test "ignores expired code" failed for step 2 — fix it');
await read('src/cart.js');
await edit('src/cart.js', `  const usable = code && new Date(code.expiresAt) >= now;`,
  `  const usable = code && new Date(code.expiresAt) > now; // expired from expiresAt onward`);
await tool('Bash', { command: 'node --test' }, { stdout: '# tests 5\n# pass 5\n# fail 0' });
await edit('PLAN.md', '## Step 2: Apply discount in cart total\nStatus: next', '## Step 2: Apply discount in cart total\nStatus: done');
await stop('Summary:\nThe expiry check used >=, so a code was still applied at the exact moment it expired. Switched to > and kept the boundary test.\n\nDecisions:\n- A code stops working at the exact expiresAt instant.');
console.log('  #5 fix');
console.log('\nDone. Open http://localhost:5173 and pick "stepwise-demo-shop".');
