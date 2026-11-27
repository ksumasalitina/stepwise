---
description: Interview me about a feature before any code is written, and record it in INTERVIEW.md
argument-hint: <what you want to build>
---

I want to build: $ARGUMENTS

Do NOT write or change any code in this step.

1. Read the parts of the codebase that matter for this (README, related modules) so your questions are specific.
2. Write your questions into `INTERVIEW.md` at the project root, in exactly this format (Stepwise reads it):

```
# Interview: <short topic>

## Q1: <question>
Why: <one line: what decision this unblocks>
A:

## Q2: <question>
Why: <...>
A:

## Understood
- <requirement you are confident about> (Q1)

## Out of scope
- <thing we agreed not to do>
```

3. Ask 4–8 questions that would change the design if answered differently. Skip anything you can learn from the code.
4. If `INTERVIEW.md` already has answers (lines starting `A:` with text), keep them, update `## Understood` from them, and add only new questions.
5. Then stop and tell me how many questions are open. I'll answer them in Stepwise or here.
