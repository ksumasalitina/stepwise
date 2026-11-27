# Changelog

## 1.0.0 — 2026-11-27

First release for the team.

### Workflow pages
- **Interview**: answer Claude's questions in the browser; edit or clear answers later.
- **Plan**: steps from `PLAN.md`, the files each step may touch, and acceptance criteria linked to tests.
- **Activity**: every prompt with a timeline of reads, searches, commands and edits, changed files with diffs, and a flag for edits outside the plan.
- **Tests**: a test run after each request that changes code, failing tests and plan coverage (Vitest, Jest, pytest, Go, Mocha, `node --test`).
- **Docs**: specs with requirement status, ADRs, progress and other markdown in `docs/`.
- **Claude setup**: skills, subagents, slash commands and hooks, with usage counts.

### Also included
- Tokens and estimated cost per request, per day, per plan step and all time.
- "Claude is waiting" banner, tab title and optional desktop notifications.
- Copy a request or a whole plan step as a PR description.
- `npm run setup` connects a project (`--shared`, `--port`, `--force`, `--uninstall`).
- `npm run demo` replays a sample session.
- Light and dark themes, and a layout that works on narrow screens.
