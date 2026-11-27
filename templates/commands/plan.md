---
description: Turn INTERVIEW.md into a step-by-step PLAN.md
argument-hint: [extra instructions]
---

Read `INTERVIEW.md` and the relevant code, then write `PLAN.md` at the project root. Do NOT change any other file.

$ARGUMENTS

Use exactly this format (Stepwise reads it):

```
# Plan: <one-line goal>

Out of scope: <comma-separated list>

## Step 1: <title>
Status: next
Files: src/path/a.ts, src/path/a.test.ts
<one or two sentences on what this step does>
- [ ] <acceptance criterion> (test: <exact name of the test that proves it>)
- [ ] <acceptance criterion> (test: <...>)

## Step 2: <title>
Status: pending
Files: ...
...
```

Rules:
- Small steps: each should be one focused request and leave the tests green.
- `Files:` lists every file the step may create or change, including test files. Globs like `src/admin/*` are allowed. Edits outside this list will be flagged.
- Every criterion should name the test that proves it. Use the test's name as the test runner prints it.
- If an interview question is still unanswered and blocks a step, say so in that step's description.

When done, summarise the plan in a few lines and stop. Don't start implementing.
