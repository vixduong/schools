# Phase 1b, slice 3: Conduct rating

Slice 3 of `docs/phase-1b.md`. Standing rules: `backend/CODING_STANDARDS.md`, `frontend/CODING_STANDARDS.md`, `docs/slices/README.md`, `docs/roles.md` (row "Rate conduct"), `docs/research/assessment-regulations.md` (Circular 22/2021 Art. 8 and 13), ADR 0006. Builds on slice 2 (`semester_is_locked`).

Two parts, each committed on its own: **Part A, backend**, then **Part B, frontend**.

Done when a homeroom teacher rates every student of the class for a semester, another teacher is refused, a locked semester refuses a change, the year's rating follows the circular's table for all 16 pairs, and the principal board enters an exception after summer training with a reason.

## Terms (add to `GLOSSARY.md`)

- **Conduct rating** (kết quả rèn luyện): one of four levels per student per semester, set by the homeroom teacher; not a score. Codes and labels: `good` Tốt, `fair` Khá, `pass` Đạt, `fail` Chưa đạt.
- **Year conduct**: derived from the two semesters by the table in the Assessment Profile Version, never stored; a **Conduct exception** replaces it when it is Chưa đạt.
- **Conduct exception**: the principal board's re-rating of a student after summer training (Art. 13), with a reason.

## Rules as data

Migration `schools/0012` adds to the two secondary versions in place (pattern of `schools/0007`, reversible, idempotent) and the `AssessmentProfileVersion` docstring describes it:

```
"conduct": {
  "levels": ["good", "fair", "pass", "fail"],
  "year": {                      # semester 2 -> semester 1 -> year
    "good": {"good": "good", "fair": "good", "pass": "fair", "fail": "fair"},
    "fair": {"good": "fair", "fair": "fair", "pass": "fair", "fail": "pass"},
    "pass": {"good": "fair", "fair": "pass", "pass": "pass", "fail": "pass"},
    "fail": {"good": "fail", "fair": "fail", "pass": "fail", "fail": "fail"}
  }
}
```

The version is the one in force on the school year's first day for the class's Level kind: move that query out of `GradebooksView.open` into one function both use.

## Model (app `grades`, migration `0009`)

- **`ConductRating`** (tenant, append-only: INSERT and SELECT only; the latest row by id per student x term is current): `school_year`, `term`, `school_class`, `student`, `level`, `comment` (≤ 500, may be blank), `carried` (default false), `rated_by`, `rated_at` (`db_default now()`). Check `conductrating_level_is_known`. No clearing: a rating is replaced, never removed. FKs as `SemesterLockStep`.
- Triggers (BEFORE INSERT, SQLSTATE 23514, the class row `FOR SHARE` first, parents `FOR SHARE`):
  - `conductrating_secondary_level`: the class is Lower or Upper Secondary.
  - `conductrating_student_in_class`: not carried: the term has started and the student is enrolled in the class on `D = least(today, the term's last day)`. So a student who left before the term ended needs none, and after a class change the class they end the term in rates them. The class that decides is the student's class on D, whoever wrote the rating.
  - Carried (the previous School's semester 1 for a student who arrived in semester 2; without it their year conduct could never exist): the student has a `transfer_in` Enrollment, in any class of the School, starting in a **later** term of the year, no Enrollment in the School overlapping `term`, and is enrolled in this class on D of the arrival's term (today while that term has not started). After a class change the old class can no longer write it (grades `0010`).
  - `conductrating_semester_open`: `semester_is_locked` is false for `term`; for a carried row, for the term of the arrival and the class writing it (semester 1 is normally locked by then).
- **`ConductException`** (tenant, append-only; the latest per student x year is current): `school_year`, `school_class`, `student`, `level` (the four; `fail` again undoes a wrong one), `reason` (not blank), `entered_by`, `entered_at`. Trigger `conductexception_after_failed_year`: the student is enrolled in the class on the last term's D (the enrollment taken `FOR SHARE`), that term is locked for the class and the student's current rating of it, from any class, is `fail` (in the circular's table the year is Chưa đạt exactly when semester 2 is). A student who left before the term ended takes none. It is entered after the lock, so the lock does not refuse it. An exception derives from a failed year: the API also refuses when `conduct.year` without exception does not give `fail` (semester 1 missing, not two terms) (view only, because the table is in the profile's rules and calculated in Python). It applies only while it is newer than the student's current rating of the last term: if semester 2 is unlocked and re-rated, `good` or `fail` again, the old exception is ignored (view only, a read rule).
- **Audit**: both tables on INSERT, with `level` and `comment` / `reason` hidden: the School admin reads the log and sees no student results (roles.md, Least data). The exception's row also hides `student_id` (that one exists says who failed); `target_id` names the row. The rows themselves are the history.

## Calculation (`backend/grades/conduct.py`, pure)

`year(rules, terms_in_year, first, second, exception)` returns `(level, state, reason, excepted)`: `final` with a level; `missing` (`no_first`, `no_second`); `unavailable` (`terms` when the year has not two terms, `rules` when the version lacks `conduct`). An exception applies only when the derived level is `fail`.

## Permissions

`conduct.rate` exists. New row after it: **Enter a conduct exception after summer training (reason required, logged)** (`conduct.exception`): ✔ principal board, ✘ others. The Student and Guardian cells of "Rate conduct" are 👁 with no release gate: **no endpoint shows them conduct before slice 10**, which shows it only after the lock.

## API (under `/api/setup/`)

- `GET conduct/?school_class=&term=` (`conduct.rate` on the class, `read=True`): `class_name`, `terms` (id and name of the class's school year, in date order), `term` (the one answered; without one asked, the latest started, else the first; null, with no students, when the year has none), `locked`, `can_rate`, `can_except`, `last_term`, and per student enrolled in the class during the term (name order): `id`, `name`, `left_on`, `rateable`, `rating` (id, level, comment, rated_by_name, rated_at, or null), `first_semester` (level, carried, `can_carry`; null outside semester 2) and `year` (null outside semester 2 and for a student not rateable in the class; level, state, reason, exception with its reason, who and when). Fixed number of queries.
- `PUT conduct/` `{term, school_class, ratings: [{student, level, comment, expected, carried_term?}]}` (`conduct.rate` on the class, write), all or nothing, unchanged rows not written; per-row errors `{student, code}`: `conflict` (the current row is not `expected`), `not_in_class`, `not_arrived`. 400 `{"status": ["semester_locked"]}`.
- `GET conduct/history/?term=&school_class=&student=`: every row, oldest first.
- `POST conduct/exceptions/` `{school_class, student, level, reason}` (`conduct.exception` on the class). 400 `{"student": ["year_not_failed"]}`, `{"status": ["semester_open"]}`, `{"reason": ["required"]}`.
- `GET semester-locks/` entries gain `unrated`: how many rateable students of the class have no rating in the term. It does not block a lock (the phase plan locks on gradebooks); the lock dialog warns.
- `GET semester-locks/` entries also gain `closed`: `semester_is_locked` holds for the class and term (its own lock or a later term's). `can` offers no `lock` of a term a later lock closed.

As built (where the text above was silent or could not be followed):

- `PUT` answers with the sheet; `POST conduct/exceptions/` answers 201 with `{level, reason, by_name, at}`. Per-row errors come under `ratings`; two rows for one student and term answer `{"ratings": ["duplicate"]}`. `first_semester` also carries the rating's `id`, which a carried row sends as `expected`.
- A row is unchanged when level, comment **and class** are the current ones: after a class change the new class's save writes its own row.
- A student not rateable in the class shows only what that class wrote (sheet and history): a rating given by their next class stays there.
- An arrival between the two terms counts as an arrival in the later one; with more than one arrival, the latest.

## Screen (Part B)

- `/classes/$classId/conduct`: **Rèn luyện lớp 7A**, term picker, one row per student: name, four radio buttons (Tốt, Khá, Đạt, Chưa đạt, in words, keyboard reachable as one group), a comment field. In semester 2 also Học kỳ I and Cả năm, worked out as the server says, not in the browser. **Lưu** saves all changed rows; a refused row is marked and focused.
- An arriving student's Học kỳ I is a picker labelled "Trường cũ". A left student's row is read only with the day.
- Locked: read only, "Học kỳ đã khóa". Principal board: read only, and in semester 2 a **Xếp loại lại sau rèn luyện hè** action on a Chưa đạt year, with level and reason.
- Entry points: the teacher home beside "Chuyên cần lớp chủ nhiệm"; for the board, each class on `/semester-locks`. The lock dialog says "Còn 3 học sinh chưa xếp loại rèn luyện" when `unrated` > 0.

As built (Part B):

- The class name and the term picker are the sheet's (`class_name`, `terms`), for teacher and board alike: a teacher may not read `setup/terms/` or `setup/classes/`. The page opens without a term and keeps the one the server picked on every refetch.
- The teacher home shows the conduct link only where the homeroom class's sheet answers: `me/` carries no Level kind, so the link asks `GET conduct/`, which refuses a class that is not Lower or Upper Secondary.
- A save is held, and the first such row focused, while a row is stale or holds typing the sheet no longer takes (not rateable, or no longer an arrival); such a row offers only **Bỏ thay đổi**. Typing for a student no longer listed is dropped, with a form message naming them.
- A confirmed save leaves the draft even after the page or term was left, for conduct and gradebook cells alike (`lib/drafts.ts`).
- The exception action is also offered on a year an exception already changed, to correct or undo it.
- Unsaved ratings are kept as a draft in the browser, as gradebook cells are; the sign-out prompt counts both as "ô".

## Checks

1. `make check` green; new tests seen failing first.
2. Backend `grades/tests/test_conduct.py`: all 16 pairs written out from the circular's table apart from the seed; missing and terms cases; the role table (another class's homeroom teacher, a subject teacher of the class, the School admin, a student, a Guardian: 403; the board reads and cannot rate); API and direct INSERT for each trigger; class change inside the term; leaving; carried only for a semester 2 arrival, also while semester 1 is locked; lock refusal and a lock racing a save; exception before the lock, on a non-failed year, undone, and ignored after a re-rating; audit rows hold no level, comment or reason; RLS; query count; both migrations reverse.
3. Frontend tests per state; screenshots at 375, 768 and desktop, light and dark, viewed.

## Not in this slice

- The learning rating, promotion and awards (slice 4); subject teachers' input on conduct (outside the app); re-rating after a disciplinary measure (O3); summer training tasks and the parents' report; conduct in the Guardian and student views (slice 10).
