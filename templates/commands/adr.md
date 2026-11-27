---
description: Record an architecture decision in docs/adr/ that Stepwise can show
argument-hint: <decision to record>
---

Record this decision as an ADR: $ARGUMENTS

1. List `docs/adr/`. The new number is one higher than the highest existing number (`0001` if there are none; a template file doesn't count).
2. If `docs/adr/` has a template (for example `0000-template.md`), follow its layout. Otherwise use exactly this format (Stepwise parses it):

```
# ADR-NNNN: <short decision title>

Status: accepted
Date: YYYY-MM-DD

## Context
<the problem and the constraints that apply>

## Decision
<what we chose, in one or two short paragraphs>

## Consequences
<what gets easier, what gets harder, what we must now do>
```

3. Save it as `docs/adr/NNNN-<title-in-kebab-case>.md`, using today's date.
4. `Status:` is one of `proposed`, `accepted`, `deprecated`, `rejected`, or `superseded by ADR-NNNN`. If this decision replaces an earlier one, set the earlier ADR's status to `superseded by ADR-<new number>`.
5. Don't change any code. Reply with the file path and a one-line summary.
