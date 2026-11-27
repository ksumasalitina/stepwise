// Runs the project's test command and pulls pass/fail counts and failing
// test names out of the output. Understands Vitest, Jest, pytest, Go and
// Mocha summaries; anything else falls back to the exit code.
import { spawn } from 'node:child_process';

const strip = (s) => s.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');

export function parseTestOutput(out, exitCode) {
  const text = strip(out);
  const r = { passed: null, failed: null, skipped: null, total: null, failures: [] };
  let m;
  // Vitest: "Tests  15 passed | 1 failed (16)"
  if ((m = text.match(/Tests\s+(.+?)\((\d+)\)/))) {
    r.total = Number(m[2]);
    r.passed = Number((m[1].match(/(\d+)\s+passed/) || [])[1] || 0);
    r.failed = Number((m[1].match(/(\d+)\s+failed/) || [])[1] || 0);
    r.skipped = Number((m[1].match(/(\d+)\s+skipped/) || [])[1] || 0);
  // Jest: "Tests:       1 failed, 15 passed, 16 total"
  } else if ((m = text.match(/Tests:\s+(.+?)(\d+)\s+total/))) {
    r.total = Number(m[2]);
    r.passed = Number((m[1].match(/(\d+)\s+passed/) || [])[1] || 0);
    r.failed = Number((m[1].match(/(\d+)\s+failed/) || [])[1] || 0);
    r.skipped = Number((m[1].match(/(\d+)\s+skipped/) || [])[1] || 0);
  // pytest: "==== 1 failed, 15 passed in 0.52s ===="
  } else if ((m = text.match(/=+\s+((?:\d+\s+\w+,?\s*)+)in\s+[\d.]+s/))) {
    r.passed = Number((m[1].match(/(\d+)\s+passed/) || [])[1] || 0);
    r.failed = Number((m[1].match(/(\d+)\s+(?:failed|error)/) || [])[1] || 0);
    r.skipped = Number((m[1].match(/(\d+)\s+skipped/) || [])[1] || 0);
    r.total = r.passed + r.failed + r.skipped;
  // node --test: "ℹ tests 4 / ℹ pass 3 / ℹ fail 1" (spec) or "# tests 4 / # pass 3 / # fail 1" (TAP)
  } else if ((m = text.match(/^[#ℹ]\s*tests\s+(\d+)/m))) {
    r.total = Number(m[1]);
    r.passed = Number((text.match(/^[#ℹ]\s*pass\s+(\d+)/m) || [])[1] || 0);
    r.failed = Number((text.match(/^[#ℹ]\s*fail\s+(\d+)/m) || [])[1] || 0);
    r.skipped = Number((text.match(/^[#ℹ]\s*skipped\s+(\d+)/m) || [])[1] || 0);
  // Mocha: "15 passing" / "1 failing"
  } else if ((m = text.match(/(\d+)\s+passing/))) {
    r.passed = Number(m[1]);
    r.failed = Number((text.match(/(\d+)\s+failing/) || [])[1] || 0);
    r.total = r.passed + r.failed;
  } else {
    // Go: count "--- PASS" / "--- FAIL"
    const gp = (text.match(/^\s*--- PASS/gm) || []).length;
    const gf = (text.match(/^\s*--- FAIL/gm) || []).length;
    if (gp + gf > 0) { r.passed = gp; r.failed = gf; r.total = gp + gf; }
  }

  const names = new Set();
  for (const line of text.split('\n')) {
    let f;
    if ((f = line.match(/^\s*●\s+(.+?)\s*$/)) && !/Test suite failed/.test(f[1])) names.add(f[1]);        // jest
    else if ((f = line.match(/^\s*(?:FAIL|×|✗)\s+(\S+\.\w+\s+>\s+.+?)(?:\s+\d+ms)?\s*$/))) names.add(f[1]); // vitest
    else if ((f = line.match(/^FAILED\s+(\S+)/))) names.add(f[1]);                                       // pytest
    else if ((f = line.match(/^\s*✖\s+(.+?)\s+\([\d.]+m?s\)\s*$/)) && !/^failing tests/i.test(f[1])) names.add(f[1]); // node --test
    else if ((f = line.match(/^\s*not ok \d+ - (.+)$/))) names.add(f[1]);                                   // TAP
    else if ((f = line.match(/^\s*--- FAIL:\s+(\S+)/))) names.add(f[1]);                                 // go
  }
  r.failures = [...names].slice(0, 50);
  if (r.failed == null && exitCode !== 0) r.failed = r.failures.length || null;
  return r;
}

export function runTests(command, cwd, timeoutSeconds = 600) {
  return new Promise((resolve) => {
    const started = Date.now();
    let out = '';
    const child = spawn(command, { cwd, shell: true, env: { ...process.env, CI: '1', FORCE_COLOR: '0' } });
    const keep = (d) => { out += d.toString(); if (out.length > 400000) out = out.slice(-200000); };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    const timer = setTimeout(() => { out += `\n[stepwise] stopped after ${timeoutSeconds}s`; child.kill('SIGTERM'); }, timeoutSeconds * 1000);
    child.on('close', (code) => {
      clearTimeout(timer);
      const parsed = parseTestOutput(out, code);
      resolve({ exitCode: code, ok: code === 0, durationMs: Date.now() - started, ...parsed, outputTail: strip(out).split('\n').slice(-80).join('\n') });
    });
    child.on('error', (e) => {
      clearTimeout(timer);
      resolve({ exitCode: -1, ok: false, durationMs: Date.now() - started, passed: null, failed: null, total: null, failures: [], outputTail: String(e) });
    });
  });
}
