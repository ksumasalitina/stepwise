// Recovers a file's content from before an edit, for agents with no pre-edit hook
// (Cursor reports edits only after they land). Order: undo the reported edits on the
// current file, else the committed version (git HEAD), else say it's unknown.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const MAX_FILE = 1024 * 1024;
const validEdits = (edits) => Array.isArray(edits) && edits.length > 0
  && edits.every((e) => e && typeof e.old_string === 'string' && typeof e.new_string === 'string');

// Undoes the edits, last first: each new_string becomes its old_string again.
// Returns null whenever that isn't certain: a new_string that's missing or occurs more
// than once (the wrong occurrence would give a plausible but false "before"), or an
// empty new_string in a non-empty text (its position is unknown).
export function reverseEdits(afterText, edits) {
  if (typeof afterText !== 'string' || !validEdits(edits)) return null;
  let text = afterText;
  for (let i = edits.length - 1; i >= 0; i--) {
    const { old_string: from, new_string: to } = edits[i];
    if (to === '') {
      if (text !== '') return null;
      text = from;
      continue;
    }
    const at = text.indexOf(to);
    if (at < 0 || at !== text.lastIndexOf(to)) return null;
    text = text.slice(0, at) + from + text.slice(at + to.length);
  }
  return text;
}

// The committed (HEAD) text of absPath, or null (not a repo, untracked, outside cwd, git missing).
export function gitHeadContent(cwd, absPath) {
  try {
    const rel = path.relative(cwd, absPath);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
    const out = execFileSync('git', ['show', `HEAD:./${rel.split(path.sep).join('/')}`], {
      cwd, stdio: ['ignore', 'pipe', 'ignore'], timeout: 3000, maxBuffer: MAX_FILE * 2, windowsHide: true
    });
    return out.toString('utf8');
  } catch {
    return null;
  }
}

// → { text: string|null } (null = the file didn't exist) | { unknown: true }
export function beforeContent(cwd, absPath, edits) {
  let buf = null, missing = false;
  try { buf = fs.readFileSync(absPath); } catch (e) { missing = e?.code === 'ENOENT'; }
  const binary = !!buf && buf.includes(0);
  if (buf && !binary && buf.length <= MAX_FILE) {
    const text = buf.toString('utf8');
    const reversed = reverseEdits(text, edits);
    if (reversed !== null) {
      // A whole-file write (every old_string empty) leaves '': the file was most
      // likely created by this edit, unless git has it.
      const creation = reversed === '' && text !== '' && edits.every((e) => e.old_string === '');
      if (!creation) return { text: reversed };
      const head = gitHeadContent(cwd, absPath);
      return { text: head };
    }
  }
  const head = gitHeadContent(cwd, absPath);
  if (head !== null) return { text: head };
  if (missing) return { text: null };
  return { unknown: true };
}
