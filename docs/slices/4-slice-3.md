# Phase 4, slice 3: Group library

Slice 3 of `docs/phase-4.md`. Standing rules: `backend/CODING_STANDARDS.md`, `frontend/CODING_STANDARDS.md`, `docs/slices/README.md`, `docs/roles.md`. Builds on slices 1 and 2.

Two parts, each committed on its own: **Part A, backend**, then **Part B, frontend**.

Done when a colleague copies a shared lesson and edits the copy, and the original does not change.

## Rules

- **`LessonShare`** (append-only but for the end): `lesson`, `version` (what colleagues see), `by`, `at`, `ended_at`. One in force per lesson (partial unique). Only the author shares or ends it; sharing again moves it to a newer version. Trigger: the version is the lesson's.
- Who sees a shared version: the readers of the question bank for that subject (`permissions`, the scope of `question.view`): the group's teachers of secondary classes. The author's later draft stays theirs.
- **Copy**: a new `Lesson` of the copier in a subject they teach, version 1 with the shared content, `copied_from` (the version). Images, figures and files are used by reference: the copier may read the version, so may read them; the use table keeps that right after the share ends.
- Ending a share or archiving the original changes no copy.
- Who copied is not shown to anyone but the copier (the author sees a count).

## API and screen

- `POST lessons/<id>/share/` {version}, `/unshare/`, `/copy/` {subject, grade_number}; `GET lessons/library/?subject=&grade=&chapter=&q=` (cursor; title, author, chapter, day; no content), `GET lessons/library/<id>/`.
- `/lessons` gains the tab **Của tổ** with the filters of the question bank; a shared lesson opens to read, with **Chép về của tôi**. The editor says "Tổ đang thấy bản 2" and offers to update.

## Checks

As slice 1, and: a colleague of another group, a teacher with no group, a Primary teacher; the draft's images after a share of an older version; a copy after the share ended, of an archived one; the copier leaves; two shares at once; search without accents; query counts.

## Not in this slice

Sharing between Schools or groups; approval; co-editing; merging changes back; ratings and comments.
