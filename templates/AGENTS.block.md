<!-- stepwise:start -->
## Stepwise workflows

This project uses Stepwise, which reads the files below. When asked for one of these workflows (by name, by slash command, or in plain words), follow it and keep the formats exactly, because Stepwise parses them.

**Interview** ("interview me about <topic>"): don't change any code. Read the relevant code, then write `INTERVIEW.md` at the project root with 4–8 questions that would change the design, skipping what the code already answers. Keep any existing answers, update `## Understood` from them and add only new questions. Then say how many questions are open and stop.

```
# Interview: <short topic>

## Q1: <question>
Why: <one line: what decision this unblocks>
A:

## Understood
- <requirement you are confident about> (Q1)

## Out of scope
- <thing we agreed not to do>
```

**Plan** ("plan it"): read `INTERVIEW.md` and the code, then write `PLAN.md` and change no other file. Small steps, each one focused request that leaves tests green. `Files:` lists every file the step may create or change (globs allowed). Each criterion names the test that proves it, as the test runner prints it. Mention unanswered blocking questions in the step's description. Summarise and stop; don't implement.

```
# Plan: <one-line goal>

Out of scope: <comma-separated list>

## Step 1: <title>
Status: next
Files: src/path/a.ts, src/path/a.test.ts
<one or two sentences on what this step does>
- [ ] <acceptance criterion> (test: <exact test name>)

## Step 2: <title>
Status: pending
Files: ...
```

**Step N** ("do step N"): set step N's `Status:` to `in-progress`. Only create or change the files in that step's `Files:`; if you truly need another file, do it and explain why under `Decisions:`. Write the named tests, run them and fix failures you caused. When the criteria are met, set `Status: done`, tick its criteria (`- [x]`) and set the next pending step to `Status: next`. If `docs/PROGRESS.md` exists, add the step under `## Done` and update `## Next`.

**Spec** ("write a spec for <feature>"): no code. Create or update `docs/specs/<feature-in-kebab-case>.md` (or `docs/SPEC.md` if the project keeps one and no feature was named). `Status:` is `draft`, `approved` or `implemented`; one testable requirement per line, ticked only when implemented and its test passes. Extra `## ` sections are fine. End with open questions, if any.

```
# Spec: <feature name>

Status: draft
Source: <where the requirements came from, e.g. [[INTERVIEW]] Q1–Q5>

## Summary
<2–4 sentences>

## Requirements
- [ ] R1: <one testable requirement> (test: <exact test name, if known>)

## Data model
<types or tables, in a fenced code block>

## Out of scope
- …
```

**ADR** ("record the decision <x>"): no code. Number = highest in `docs/adr/` plus one (`0001` if none; a template doesn't count). Follow the folder's template if it has one. Save as `docs/adr/NNNN-<title-in-kebab-case>.md` with today's date. `Status:` is `proposed`, `accepted`, `deprecated`, `rejected` or `superseded by ADR-NNNN`; mark an ADR this one replaces as superseded. Reply with the path and a one-line summary.

```
# ADR-NNNN: <short decision title>

Status: accepted
Date: YYYY-MM-DD

## Context
## Decision
## Consequences
```

**Progress** ("update progress"): no code. Update `docs/PROGRESS.md` (create it if missing) from `PLAN.md` and this session's changes. Add new items under `## Done` without deleting old ones; rewrite `## Next`, `## Blocked` and `## Open questions`. If the file uses dated `## YYYY-MM-DD` sections, add one for today instead. Sections: `# Progress`, `## Done`, `## Next`, `## Blocked`, `## Open questions`. Reply with the lines you changed.

**Every reply that changes code** ends with exactly these two sections:

```
Summary:
<2–4 sentences: what changed and why>

Decisions:
- <each assumption or choice the user didn't explicitly ask for, or "None">
```
<!-- stepwise:end -->
