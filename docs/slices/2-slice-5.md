# Phase 2, slice 5: Guardian view for Primary

Slice 5 of `docs/phase-2.md`. Standing rules as slice 1. Builds on slices 1 to 4 and on `docs/slices/1b-slice-10.md`, whose endpoints, permissions and blocks it extends.

Two parts, each committed on its own: **Part A, backend**, then **Part B, frontend**.

Done when a Guardian with a child in Primary and one in Lower Secondary sees each in its own form, and nothing before it is released.

## What is shown, and when (P12 in `docs/phase-2.md`)

| Item | From when |
|---|---|
| Levels and test scores of a gradebook | the column is released, as a secondary score |
| Comments of a gradebook; qualities, competencies and their comments, of both checkpoints | the semester is locked for the class |
| Annual rating, completion, award, absent sessions | the year's last term is locked |
| The report card as PDF | as `1b-slice-10` |

An unlock hides the locked ones again. "Chưa đủ dữ liệu" shows as "Nhà trường đang hoàn tất kết quả". Never shown: causes, teachers' unfinished work, who entered what, another student's anything.

## API

- `GET children/<id>/scores/`: Primary books are no longer left out; each says its `form`, and a level column carries `result`, a test column `value`.
- `GET children/<id>/results/?term=`: `form` `primary` with `comments` per subject, `traits` per checkpoint (names from the profile) and `year`; null while not locked. Values come from `primary_results` for this one student.
- A child who changed Level inside a year: each term is shown in the form of the class the student ended it in.
- Students in Primary have no account (roles.md); a test keeps it so.

## Permissions

`traits.rate` gets the Guardian cell "linked, once released" (released = locked), as `conduct.rate` in 1b-10, and joins the post-leave reads; no Student cell. `docs/roles.md` (the line that no endpoint shows these ratings), the matrix and the pinned tests change together.

## Screen (Part B)

`/guardian`, by the child's form: **Điểm mới** shows levels in words ("Hoàn thành tốt") and scores as whole numbers; **Kết quả học kỳ** shows comments per subject, then Phẩm chất and Năng lực by checkpoint, levels in words with only "Cần cố gắng" marked; in the last term **Cả năm**: rating, completion, award. Phone first: 375 px, no sideways scroll. Switching between children of two forms leaves nothing of the other on screen.

## Checks

1. `make check` green; new tests seen failing first; the secondary answers do not change.
2. Backend: before release, after it, before the lock, after it, after an unlock; class change; arrival with carried cells; left; another Guardian's child, an ended link; a teacher who is also a Guardian; no field of the "never shown" list in the JSON; query counts.
3. Frontend tests per state, both forms in one session; screenshots at 375, 768 and desktop, light and dark, viewed.

## Not in this slice

Telling families when something appears; a mid-term slip; replies to a comment; Preschool (phase 6).
