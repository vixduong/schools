# School Platform

Multi-tenant school management SaaS for Vietnamese schools. Phases 0 to 6 (`docs/phase-*.md`) are built, except the Ministry export of phase 1b; what the owner has still to decide is in `docs/open-decisions.md`: Django API in `backend/`, React SPA in `frontend/`, one plan per slice in `docs/slices/`.

- Read `GLOSSARY.md` and `docs/adr/` before naming domain concepts.
- Build plans: `docs/phase-*.md`; slice plans in `docs/slices/`, written per `docs/slices/README.md`. The planning map (`.scratch/school-platform/map.md`) is closed.
- Docs are in English; UI copy is in Vietnamese. Everything in code is English: route paths and names (`/login`, not `/dang-nhap`), API paths, identifiers, file names.
- Commit as soon as a plan is written or a slice is implemented and its checks pass, before review; review fixes land as their own commits.
- Research findings behind decisions are in `docs/research/`; the planning tickets are in `.scratch/school-platform/issues/`.
- Several agents at work at once: one git worktree each (`.claude/worktrees/`), and `scripts/gate.sh PORT` for the whole check on a database of its own.
- Run `make hooks` once per clone (fast lint and typecheck on commit; `make check`, which includes `make smoke`, on push). For a reviewer agent, which cannot run git, hand it `make review-diff BASE=<sha> NAME=<slice>` and point it at `backend/CODING_STANDARDS.md` (and `frontend/CODING_STANDARDS.md` for frontend changes).
