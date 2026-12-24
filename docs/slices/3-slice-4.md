# Phase 3, slice 4: Grading, release and the gradebook

Slice 4 of `docs/phase-3.md`. Standing rules as slice 1; `docs/roles.md` ("Grade, release results, push to a gradebook column": ✔ subject teacher, own tests). Builds on slice 3 and on the gradebook of phase 1a.

Two parts, each committed on its own: **Part A, backend**, then **Part B, frontend**. A wrong score in the gradebook is this slice's failure.

Done when a pushed column holds the released scores and follows the gradebook workflow from there, and a second push does not overwrite an edited cell silently.

## Rules

- **An attempt's result** is worked out on read, never stored: the sum of the latest `ItemMark` per item over the test's total points, times 10, rounded half up once to one decimal (Q8). None while a written item has no mark. `Decimal` only.
- **A student's result** is the best finished attempt (Q7); an attempt with an unmarked item holds it back when it could be the best (its points so far plus the unmarked maximum exceed the best).
- **Marking**: the author of the test, or another subject teacher in force of that subject × class, for their class's students. A mark is 0 to the item's points, two decimals; a new row each time, with a comment (at most 1,000). An objective mark may be corrected by a person with a reason (a wrong key); correcting **the key** of a published question: `KeyCorrection` (append-only: item, new answer, reason, by) re-marks every attempt in one transaction; person-given marks stay.
- **Release** per class: `OnlineTestRelease` (append-only: test, class, `show_answers`, by, at, or withdrawn): only when the class's window is over and no attempt runs or lacks a mark (view and trigger). Withdrawing hides the results again; it does not touch the gradebook.
- **What a student sees** after release: their result, points per item, the teacher's comments; with `show_answers` also the right answers and the solutions. **A Guardian** sees the title, the date and the result only (Q9).
- A mark or a key changed after the release shows at once, and the class page says "đã sửa sau khi trả bài".

## Push to the gradebook

- `POST tests/<id>/classes/<class>/push/` {gradebook, column, expected: [{student, entry}], replace: [student]}: into a column of that subject × class × the test's term that fits: regular for a regular test, mid-term or end-of-term for those. The class's results must be released.
- It writes `ScoreEntry` rows **through the function a teacher's save uses**, as that teacher, with `scores.enter`: a submitted, approved or locked book refuses as it does today. No second way into the gradebook.
- Preview first (`GET …/push/?column=`): per student: result, what the cell holds, what will happen: `write`, `same`, `differs` (needs the student in `replace`), `no_result` (left alone; the teacher writes what the School's rules say), `not_in_class`.
- `ScorePush` (append-only): test, class, column, by, at, and per student the result and the entry written: so that the class page says "đã đưa vào TX2 lúc …" and which results have changed since.
- Release of the column stays the gradebook's own step.

## API

- `GET tests/<id>/attempts/<attempt>/` (staff: answers beside the key), `PUT …/marks/` {marks: [{item, points, comment, expected}]}; `GET tests/<id>/marking/?item=`: one written item across the class, names hidden on request; `POST items/<id>/correct-key/` {answer, reason, expected}.
- `POST tests/<id>/classes/<class>/release/` {show_answers}, `/withdraw-release/`. Student: `GET my-tests/<id>/result/`. Portal: `GET children/<id>/test-results/`.

## Screen (Part B)

- `/tests/$testId/results`: per class: who sat it, results, what waits for marking; **Chấm** by student or by question, with keyboard entry; **Trả bài** with the choice about answers; **Đưa vào sổ điểm**: column, the preview as a table, differences to tick one by one.
- Student: **Xem kết quả** on `/my-tests`. Guardian: a line under **Điểm mới**.

## Checks

1. `make check` green; new tests seen failing first.
2. Backend: a hand-computed fixture for results and rounding (2.25, 7.949…, 7.95, thirds) written before the code; best attempt with one unmarked; key correction with person-given marks; release refused in each case; JSON of the student and the Guardian with and without `show_answers`; push into each state of a book, a wrong column, a changed cell, twice, two teachers at once, a student who left; another teacher, class, School; audit; RLS; query counts for a class of 45.
3. Frontend tests per state; screenshots at 375, 768 and desktop, light and dark, viewed.

## Not in this slice

Item statistics; rubrics; comments on a place in a written answer; a second marker; appeals; results of a test for Primary.
