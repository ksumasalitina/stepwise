---
description: Implement one step of PLAN.md
argument-hint: <step number>
---

Implement step $ARGUMENTS of `PLAN.md`.

1. Read `PLAN.md` (and `INTERVIEW.md` for context). Set this step's `Status:` to `in-progress`.
2. Only create or change the files listed in this step's `Files:`. If you truly need another file, do it, and explain why under Decisions below.
3. Write or update the tests named in this step's criteria.
4. Run the tests and fix failures caused by your change.
5. When the criteria are met, set `Status:` to `done`, tick its criteria (`- [x]`), and set the next pending step to `Status: next`.
6. If `docs/PROGRESS.md` exists, add this step under `## Done` and update `## Next` (or add a dated entry if that's the file's style).

End your reply with exactly these two sections (Stepwise shows them):

Summary:
<2–4 sentences: what changed and why>

Decisions:
- <each assumption or choice you made that I didn't explicitly ask for, or "None">
