// Reads and writes the structured files that live in the user's project:
//   PLAN.md       — goal, steps, files each step may touch, acceptance criteria
//   INTERVIEW.md  — questions the AI asked, your answers, what it understood
//   .stepwise.json   — settings (test command)
// The /interview, /plan and /step slash commands tell Claude to keep these
// files in exactly this format.
import fs from 'node:fs';
import path from 'node:path';

const read = (file) => { try { return fs.readFileSync(file, 'utf8'); } catch { return null; } };

export function readConfig(cwd) {
  const raw = read(path.join(cwd, '.stepwise.json'));
  let cfg = {};
  if (raw) { try { cfg = JSON.parse(raw); } catch { /* ignore broken config */ } }
  return {
    testCommand: cfg.testCommand ?? null,
    runTestsAfterEachRequest: cfg.runTestsAfterEachRequest ?? true,
    testTimeoutSeconds: cfg.testTimeoutSeconds ?? 600,
    watch: cfg.watch ?? false,
    watchIdleSeconds: cfg.watchIdleSeconds ?? 30
  };
}

const splitList = (s) => s.split(',').map((x) => x.trim().replace(/^`|`$/g, '')).filter(Boolean);
const normStatus = (s) => {
  const v = (s || '').toLowerCase().trim();
  if (/^(done|complete|completed)/.test(v)) return 'done';
  if (/^(in[- ]?progress|doing|active)/.test(v)) return 'in-progress';
  if (/^next/.test(v)) return 'next';
  if (/^(blocked)/.test(v)) return 'blocked';
  return 'pending';
};

/*
# Plan: <goal>

Out of scope: a, b

## Step 1: Title
Status: done
Files: src/a.ts, src/b.ts
Description line(s)
- [x] Criterion (test: name of test)
*/
export function readPlan(cwd) {
  const raw = read(path.join(cwd, 'PLAN.md'));
  if (raw == null) return null;
  const plan = { goal: '', outOfScope: '', steps: [], raw };
  let cur = null;
  for (const line of raw.split(/\r?\n/)) {
    let m;
    if ((m = line.match(/^#\s+(?:Plan:\s*)?(.+)$/)) && !plan.goal) { plan.goal = m[1].trim(); continue; }
    if ((m = line.match(/^##\s+Step\s+(\d+)\s*[:.\-—]\s*(.+)$/i))) {
      cur = { n: Number(m[1]), title: m[2].trim(), status: 'pending', files: [], criteria: [], description: '' };
      plan.steps.push(cur);
      continue;
    }
    if (!cur) {
      if ((m = line.match(/^Out of scope:\s*(.+)$/i))) plan.outOfScope = m[1].trim();
      continue;
    }
    if ((m = line.match(/^Status:\s*(.+)$/i))) { cur.status = normStatus(m[1]); continue; }
    if ((m = line.match(/^Files:\s*(.+)$/i))) { cur.files = splitList(m[1]); continue; }
    if ((m = line.match(/^\s*[-*]\s*(?:\[( |x|X)\]\s*)?(.+)$/))) {
      let text = m[2].trim();
      let test = null;
      const t = text.match(/\(test:\s*([^)]+)\)\s*$/i);
      if (t) { test = t[1].trim(); text = text.slice(0, t.index).trim(); }
      cur.criteria.push({ text, test, checked: (m[1] || '').toLowerCase() === 'x' });
      continue;
    }
    if (line.trim() && !line.startsWith('#')) cur.description += (cur.description ? ' ' : '') + line.trim();
  }
  return plan;
}

/*
# Interview: <topic>

## Q1: Question?
A: Answer

## Understood
- Requirement (Q1)

## Out of scope
- Thing
*/
export function readInterview(cwd) {
  const raw = read(path.join(cwd, 'INTERVIEW.md'));
  if (raw == null) return null;
  const iv = { topic: '', questions: [], understood: [], outOfScope: [] };
  let section = null;
  let q = null;
  for (const line of raw.split(/\r?\n/)) {
    let m;
    if ((m = line.match(/^#\s+(?:Interview:\s*)?(.+)$/)) && !iv.topic) { iv.topic = m[1].trim(); continue; }
    if ((m = line.match(/^##\s+(Q\d+)\s*[:.\-—]\s*(.+)$/i))) {
      q = { id: m[1].toUpperCase(), q: m[2].trim(), a: '', why: '' };
      iv.questions.push(q);
      section = 'q';
      continue;
    }
    if (/^##\s+Understood/i.test(line)) { section = 'understood'; q = null; continue; }
    if (/^##\s+Out of scope/i.test(line)) { section = 'out'; q = null; continue; }
    if (/^##\s/.test(line)) { section = null; q = null; continue; }
    if (section === 'q' && q) {
      if ((m = line.match(/^A:\s*(.*)$/))) { q.a = m[1].trim(); continue; }
      if ((m = line.match(/^Why:\s*(.*)$/i))) { q.why = m[1].trim(); continue; }
      if (q.a && line.trim()) q.a += ' ' + line.trim();
    } else if (section === 'understood' && (m = line.match(/^\s*[-*]\s+(.+)$/))) {
      const t = m[1].trim();
      const src = t.match(/\((Q\d+)\)\s*$/i);
      iv.understood.push({ text: src ? t.slice(0, src.index).trim() : t, src: src ? src[1].toUpperCase() : '' });
    } else if (section === 'out' && (m = line.match(/^\s*[-*]\s+(.+)$/))) {
      iv.outOfScope.push(m[1].trim());
    }
  }
  return iv;
}

// Writes your answer under the matching "## Qn:" heading, replacing any existing "A:" line.
export function answerQuestion(cwd, qid, answer) {
  const file = path.join(cwd, 'INTERVIEW.md');
  const raw = read(file);
  if (raw == null) throw new Error('INTERVIEW.md not found');
  const lines = raw.split(/\r?\n/);
  const clean = String(answer).replace(/\s+/g, ' ').trim();
  const start = lines.findIndex((l) => new RegExp(`^##\\s+${qid}\\s*[:.\\-—]`, 'i').test(l));
  if (start < 0) throw new Error(`${qid} not found in INTERVIEW.md`);
  let end = lines.findIndex((l, i) => i > start && /^##\s/.test(l));
  if (end < 0) end = lines.length;
  const aIdx = lines.findIndex((l, i) => i > start && i < end && /^A:/.test(l));
  if (aIdx >= 0) {
    // drop continuation lines of the old answer; an empty answer clears it
    let stop = aIdx + 1;
    while (stop < end && lines[stop].trim() && !/^Why:/i.test(lines[stop])) stop++;
    lines.splice(aIdx, stop - aIdx, ...(clean ? [`A: ${clean}`] : []));
  } else if (clean) {
    lines.splice(start + 1, 0, `A: ${clean}`);
  }
  fs.writeFileSync(file, lines.join('\n'));
}

// Simple glob: `*` matches within a folder, `**` across folders; a trailing `/` matches the whole folder.
export function matchesAny(relPath, patterns) {
  return patterns.some((p) => {
    const pat = p.replace(/^\.\//, '');
    if (pat.endsWith('/')) return relPath.startsWith(pat);
    if (!pat.includes('*')) return relPath === pat;
    const re = new RegExp('^' + pat.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*/g, '\u0000').replace(/\*/g, '[^/]*').replace(/\u0000/g, '.*') + '$');
    return re.test(relPath);
  });
}
