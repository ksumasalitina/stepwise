---
description: Write a feature spec in docs/specs/ that Stepwise can show
argument-hint: <feature>
---

Write a spec for: $ARGUMENTS

1. Read `INTERVIEW.md` (if it exists), `docs/PROGRESS.md` and the code that this feature touches. Don't write any code.
2. Create `docs/specs/<feature-in-kebab-case>.md`. If that file exists, update it instead. If the project keeps a single `docs/SPEC.md` and the user didn't name a feature, update that file.
3. Use exactly this format (Stepwise parses it):

```
# Spec: <feature name>

Status: draft
Source: <where the requirements came from, e.g. [[INTERVIEW]] Q1–Q5>

## Summary
<2–4 sentences: who it's for and what it does>

## Requirements
- [ ] R1: <one testable requirement> (test: <exact test name, if known>)
- [ ] R2: …

## Data model
<types or tables, in a fenced code block>

## Out of scope
- …
```

Rules:
- `Status:` is one of `draft`, `approved`, `implemented`.
- One requirement per line, each one testable. Tick `- [x]` only when it is implemented and its test passes.
- Add other `## ` sections (Money rules, API, UI states…) when they help. Stepwise shows them as written.
- End with a short list of open questions, if any, so I can answer them.
