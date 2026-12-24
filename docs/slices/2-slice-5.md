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

## Deviations (Part A)

- **Which class decides.** As `1b-slice-10`: a term is shown in the form of the class the child ended it in, and `locked` is that class's. A year needs every term of it locked, in the class the child was in then, not the last term alone.
- **`results/`**: a Primary term adds `form` and has `semester` `{comments, traits}` and `year` `{rating, completion, award, absent_sessions}`. A secondary one is unchanged and has no `form`, as in the class results; nor has a term the child ended in no class. `form` is said before the lock too.
- **`scores/`**: every gradebook says its `form`, `secondary` too. That key is the only change to a secondary answer.
- **`comments`** holds the subjects that have one, of the approved gradebooks of the class the term ended in: a later term's lock also closes a term with a draft that has comments but no score, and that draft is not shown. A subject without a comment is left out: naming it would show a teacher's unfinished work. Gradebook comments are not in `scores/`.
- **`traits`**: `mid_term` and `end_term`, each `{levels, qualities_comment, competencies_comment}` or null when nothing was rated or the rating was cleared. `levels` has the code, group, name and level of each trait rated; one that is not rated is left out, for the same reason.
- **`rating` and `completion`** are null while the year is not final, whatever the cause. `completion` and `award` keep the class results' `unavailable`. An award nobody has decided reads as none.
- **Carried cells** count in the year's rating, unmarked. In `scores/` such a cell is blank, as in a secondary gradebook: a Guardian first reads it on the report card.
- **A student's own account.** The database gives none to a child in Primary, and refuses Primary to a student who has one (`student_membership_needs_secondary_level`, `enrollment_fits_student_membership`). One who reached Lower Secondary inside the year has one: for the term spent in Primary it is answered `locked` with both parts null, as `traits.rate` has no Student cell. The released levels in `scores/` they do see (`scores.view`).
- **A Primary class with no Assessment Profile Version** has nothing to show, as before.
- **Queries**: 52 for 13 subjects (the secondary form takes 153), whatever the size of the class; one more for each subject. Pinned in a test.
- **Frontend**: only what the new answer breaks. `guardian.tsx` goes on saying "Nhà trường đang hoàn tất kết quả" for a locked Primary term until Part B. **Điểm mới** lists the released Primary columns from now on, with the labels the gradebook has.

## Deviations (Part B)

- **Điểm mới** names a Primary column in the report card's words ("Mức đạt được giữa kỳ", "Điểm kiểm tra cuối kỳ"), not the gradebook's "Mức giữa kỳ". A released column with nothing in it keeps the dash of the secondary form: a carried result is blank there too, so it is not said to be missing.
- **Năng lực** is one list a checkpoint: the profile's general and specific competencies are not told apart, as their comment is not.
- **Each checkpoint has its own lists**, not two columns side by side: a blank cell would name a trait that was not rated, which the answer leaves out on purpose.
- **Not rated** reads "Chưa có đánh giá phẩm chất và năng lực giữa học kỳ", or of one group "Chưa có đánh giá năng lực giữa học kỳ" above its comment, and, with no comment at all, "Chưa có nhận xét môn học nào".
- **Danh hiệu** is left out when null, as in the secondary form: the answer does not tell "none" from "not decided yet".
- **Cả năm** also has "Số buổi nghỉ tại trường", from the table above.
- **The year's rating** is labelled "Đánh giá cả năm", as in the report card's PDF.
- **A student's own account** reads "Kết quả bậc Tiểu học được gửi cho phụ huynh." for the term they spent in Primary. The screen knows it by a locked Primary term with no `semester`, which a Guardian never gets.
