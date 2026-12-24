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

## Deviations (Part A)

- **The version is the lesson's** by a foreign key of three columns (`lessons_lessonshare_version_id_same_lesson`), as a publication's, not by a trigger. Triggers hold that the author shares it (`lessonshare_by_author`), that a share is only ended, once (`lessonshare_frozen`), and that a lesson is copied from a version shared at that moment (`lesson_copied_from_shared`).
- **View only**: who reads and copies (the engine's scopes are Python), that the author still teaches the subject when sharing, and that an archived lesson is not copied.
- **An archived original** leaves the library for everybody, its page, images and copying included; its share is kept, so that restoring the lesson brings it back. `shared_version` still names the version then: Part B looks at `archived` too.
- **Ending a share** is open to the author also once they no longer teach the subject, when they share nothing any more; to nobody else. `can.edit` says who shares; there is no flag for who ends it. When the author leaves the School the share stays, as a question does.
- **Any version** may be shared, an older one too; the one in force again changes nothing, and neither does ending what is not shared.
- **Copying** takes the shared version alone, whoever asks: the author, the board and the group leader get 404 for a lesson that is not shared, though they read it. When the version was replaced while the copy waited, the copy is of the new one.
- **Who copied**: `copied_from` is in no answer, the copier's included, and hidden from the audit log, which the School admin reads; so are the title and chapter of every lesson version, which a copy shares with its original. `copies` is null for all but the author, whose own copies it leaves out. The board and the group leader still read the copy itself, as every lesson of the subject.
- **In the answers of `lessons/<id>/`**: `shared_version` and `copies`. The library's answers name neither a version's number nor that a later one exists. `shared_at` is the day of the list, which is ordered by it.
- **The library holds the member's own shared lessons too**, as the bank does. Who has no bank gets 403 for the list, whoever may not read a lesson 404.
- **Chapters**: `?chapter=` is an exact match, and no endpoint names the chapters of the library; Part B decides whether it needs one.
- Figures and files of slice 2 are used by reference as images are, through `write_version` and the rule for images: when both slices are merged, `library_shares` belongs in `lesson_stored`.

## Deviations (Part B)

- **Chapters**: `GET lessons/library/chapters/?subject=&grade=` was added, by the right of the library (`question.view`): the chapters of the versions shared now, none of a draft, of a sharing that ended or of a lesson put away.
- **Filters** are those the library has: subject, Grade, chapter and words. The bank's level, kind, "Của tôi" and "Đã cất" have no meaning here or no parameter.
- **The first tab is "Bài soạn"**, not "Của tôi": the board and a group leader find others' lessons there. The tab is in the address (`/lessons?tab=library`), and keeps subject, Grade and words when it is changed. A shared lesson is read at `/lessons/library/$lessonId`.
- **Only the latest version is offered** for sharing, the one on the page, though the API takes any. The dialog names its number, and that number is what is sent, also when a later one is saved elsewhere meanwhile.
- **Who may end a sharing** has no flag: the button goes by `copies`, which only the author is given. The same tells one's own lesson ("bài của bạn" in place of the author's name).
- **A copy says that it is one**, and whose the original is, on the page that opens after copying, a reload included. Opened later from the list it does not: the API names no original, to the copier either.
- **One's own shared lesson** in the library also offers the copy, as the API does: neither `me` nor the library says that it is one's own.
- **A copy whose answer was lost** is held as a new lesson is, until told that it is not in the list, with the subject and Grade it was sent with; also when the page was left and opened again. Reloading the browser forgets it. One that went through after the page was left is said on the next visit, with a link to it.
- **An inactive subject** is not offered for a copy: `can_author` of `online-tests/subjects/` is false for one, so neither for a new lesson, question or online test, which the server refuses.
