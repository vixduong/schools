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

## Deviations (Part A)

- **Best attempt, whichever class** (after slice 3's review: attempts count per student): a student's result is the best of all their attempts at the test. It is shown and pushed only when **every** class they sat it in has been released; otherwise a release of 7B would show or push a result that 7A's teacher has not finished.
- **Who marks**: whoever holds `tests.grade` today for the subject × the class the attempt was sat in. That is the plan's "author or another subject teacher", except an author who no longer teaches that class, who marks nothing there. The principal board and the group leader see the list of slice 3 without results (`grading` is null).
- **The key** is corrected by the author alone, while they still write for the subject: it changes every class's results. The correction has the answer in the shape of the question's kind, by the options' own ids. The question in the bank keeps its own answer: the author corrects it there by a new version, and until then a copy of the test has the old key.
- **A person's mark holds**, were it only a comment on the app's points: the app's row has four decimals and no comment, so a comment makes it the teacher's mark (another shape needs a flag, and the trigger and a constraint changed). A later correction of the key does not reach it, so the reply counts those that hold other points than the new key gives (`person_differs`), beside `changed`, for the author to look at.
- **Migration 0005 goes back** only while no question was marked again by a corrected key: `itemmark_once_by_the_app` then allows one mark of the app, and marks are never deleted for it. Going back also drops the keys, releases and pushes. After a correction: restore a backup, or go forward. (Written here, for a committed migration is not edited.)
- **Marked again** means a new mark only where the points change and where no person gave the mark. An attempt that runs is marked by the corrected key when it ends.
- **A mark over the app's** needs a comment (`comment_required`); one on a written answer does not. The student reads both. A mark is refused with the marks of the same request, none saved. `expected` is the id of the mark that was seen; one that says what already counts writes nothing.
- **A blank written answer** also waits for a person's mark: nothing gives 0 by itself.
- **Release**: `onlinetestrelease_window_open`, `_attempt_running`, `_unmarked`, `_not_released` are the database's. While a class is released its window opens no more (`onlinetestclass_released`): withdraw first. Another release changes `show_answers`.
- **Without the answers** a student sees neither the questions nor their own answers: per question its kind, points, what they earned and the comment. Q9 has questions and answers shown together. With them, the images of the question and its solution are readable too.
- **`show_answers` is per class**: releasing 7A with the answers while 7B has not sat the test yet gives 7B the key. The plan allows it and nothing warns; the screen (Part B) should.
- **A Guardian's date** is the day the attempt that counts was handed in.
- **The push** refuses whole when any cell is not as the page showed it (`cells`, code `conflict`, as a save of the gradebook), and when it would write nothing (`nothing_to_push`). `expected` is {student, entry, result} of each line: a result that changed since the preview is a conflict as well, for the teacher never saw it. A cell the teacher has cleared `differs`: it was edited. So does an empty cell that a result carried from the previous School fills (`carried`, with its value), for the average counts it: only `replace` writes there. A column that does not fit is `{"column": ["does_not_fit"]}`, results not released `{"status": ["not_released"]}`. The gradebook's save was made callable (`GradebookCellsView.save`); its rules did not change.
- **`ScorePushRow`** is also kept for a cell that held the `same`: it is now one of the test's. `changed` on the class page names the students whose result is no longer the one last pushed for them.
- **`GET tests/<id>/marking/`** takes the class as well (`?item=&school_class=&hide_names=`): marking is per class. With the names hidden the answers come in the order they were started, without the student's id; the attempt's id is there, for the mark. `PUT …/marks/?hide_names=1` leaves the student out of its reply too.

## Deviations (Part B)

- **Marking has its own page**, `/tests/$testId/marking?class=&attempt=`, reached from the results. The address names the paper it was opened on; the paper chosen after that, and marking by question, are not in it.
- **By question** needs one finished paper of the class first: only a paper gives the ids of the test's questions.
- **The key** is corrected from a paper, by the author, so only once somebody has handed one in. After it the page says how many papers changed, and how many marked by a person differ from the new key at that question (`person_differs`). It cannot name those papers: the reply has only their number. When the answer to a correction is lost and the key read again has changed, the dialog says that it may have been saved, without a number.
- **The answers warning** names every other class not released yet, with its closing time. It does not say whether a class is over: that would be the device's clock. Of a class the member does not mark, it says that a release is not known.
- **Marks typed and not saved** are kept on the device per account, test and class, by attempt and question, as the drafts of the gradebook are. A save sends one request per paper, one after the other: a later one may fail when the first is saved, and its marks stay.
- **A mark of the app with more than two decimals** (a third of a point) is shown rounded; a person who corrects it types the points again.
- **The push** opens on the column that the test was last put into, and says so when another one is chosen: the test would count twice. A tick to replace a score is put on the figures shown, and is void once one of them changes.
- **Student and Guardian**: a result that cannot be read again, for whatever reason, leaves the page; it may have been withdrawn.
- **The focus after a refusal** (`useFocusRefused`, every form that uses it) goes to the refused field only from the save button, the page, or the field Enter was pressed in and not typed in since. One who has gone on typing keeps it.
- **`/tests/$testId`** keeps the list of slice 3 and links to the results above it.

## Not in this slice

Item statistics; rubrics; comments on a place in a written answer; a second marker; appeals; results of a test for Primary.
