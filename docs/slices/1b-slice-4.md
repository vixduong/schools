# Phase 1b, slice 4: Learning ratings, promotion and official awards

Slice 4 of `docs/phase-1b.md`. Standing rules: `backend/CODING_STANDARDS.md`, `frontend/CODING_STANDARDS.md`, `docs/slices/README.md`, `docs/roles.md`, ADR 0006 and 0007, Circular 22/2021 Art. 9.2, 9.3, 12, 15 (`docs/research/assessment-regulations.md`). Builds on slices 1 (averages), 2 (what a class is expected to have) and 3 (conduct).

Two parts, each committed on its own: **Part A, backend**, then **Part B, frontend**. The calculation carries the phase's risk: the fixture below is re-derived by someone who does not read the implementation before Part B starts.

Done when every fixture row matches, and the class results screen shows each student's ratings, absences, promotion and award, with "chưa đủ dữ liệu" and the subjects at fault for a student whose gradebooks are not all approved.

## Decisions

- **O3** (owner, 2026-12-23): no re-assessment records. A year that does not pass shows **"chờ xét lại"**, never "ở lại lớp".
- **O6** (owner, 2026-12-23): morning and afternoon are separate sessions; a session counts when every held period of it is marked absent, excused or not; late does not count. **To check with the pilot School**: Art. 12.1.c counts "theo kế hoạch giáo dục 01 buổi/ngày", which reads as one session for a whole day, so a School with afternoon lessons may reach 45 too early under this mapping. The mapping is one value in the rules (`half_day` or `day`), both tested.
- **O8, the one-step lift** (default, to confirm with the pilot School): "chỉ do kết quả của duy nhất một môn" is read as **the subject left out**: the rating without it, against the same thresholds, is the reference. The other reading (the subject as if it met the threshold) differs only when exactly five other subjects reach the count threshold (case F) and would rate the student higher. No official guidance was found.
- **O9, a class change inside a term** (changes slice 1, case J): the book of the class the student **ended the term in** is their book for the subject. Submitting it already needs a score in every column for them, so its average is complete. It is no longer `split` there, nor when semester 1 is read for the year average; the class they left still shows `split`. Without this a student who changed class could never be rated.
- **O10, a subject taught in one semester only**: no rule was found. A scored subject taught in either semester only, or a comment-only subject taught in semester 1 only, leaves the year "chưa đủ dữ liệu" naming the subject (a scored one taught in semester 2 only has no year average unless the previous School's counts). A comment-only subject taught in semester 2 only has that result for the year (Art. 9.1.a).
- **O11, no award after a conduct exception** (default, for the owner to confirm): the Art. 13 re-rating replaces the year's conduct for promotion only, so a year with an exception earns no official award. Read from `docs/research/assessment-regulations.md`, not from the circular's PDF.

## Rules as data

Migration `schools/0013` (in place, idempotent, reversible, as `0012`): `schema` 2; each `learning_ratings` entry gains `code` (`good`, `fair`, `pass`, `fail`); and

```
"learning_lift": {"references": ["good", "fair"], "min_drop": 2, "raise": 1},
"promotion": {"learning_min": "pass", "conduct_min": "pass",
              "absent_sessions_max": 45, "absence_session": "half_day"},
"awards": [  # best first, year only
  {"code": "excellent", "name": "Học sinh Xuất sắc", "learning": "good", "conduct": "good",
   "scored_at_least": {"subjects": 6, "score": 9.0}},
  {"code": "good", "name": "Học sinh Giỏi", "learning": "good", "conduct": "good",
   "scored_at_least": null}]
```

`rating_adjustment` (the prose) stays. A version missing a key gives `unavailable`, never a guess. Thresholds are compared as `Decimal(str(x))`, never as floats.

## Calculation (`backend/grades/ratings.py`, pure: no ORM, no clock)

- `learning(rules, subjects)`: `subjects` = (assessment, value or result) per subject. The first level whose conditions all hold; then the lift: for each single subject, the level without it; if that is a reference level and at least `min_drop` better than the actual one, raise the actual level by `raise`. Returns (level, lifted). With fewer scored subjects than `scored_at_least.subjects` of the levels (the largest) there is no level: `few_scored`, as the class's set-up is incomplete. The levels without one subject are not held to it.
- `promotion(rules, learning, conduct, absent_sessions, last_grade_of_level)`: `promoted`, `completed` (Grades 9 and 12) or `pending` with every failing reason (`learning`, `conduct`, `absence`).
- `award(rules, learning, conduct, subjects)`: a code or null; year only. A year with a conduct exception has none (O11).
- Nothing is stored; slice 6 freezes the result when a card is issued.

## Data (`backend/grades/results_data.py`)

- **Subjects of a class and term**: `semester_subjects` rows that count (approved, submitted, draft, not_opened), and `no_load` (a teacher in force, no subject load), which is always a cause. `not_taught` rows are left out and listed once for the class.
- **Semester**: every counted subject's average for the student must be `final`; otherwise state `insufficient` with the subjects and why (`not_approved`, `missing`, `not_opened`, `no_load`, or the average's own state); with every average final, `few_scored`.
- **Year** (last term of a two-term year only): the same over the year averages; a subject the class the student ended semester 1 in (their current class for an arrival) had then, and the current class does not have in semester 2, is `insufficient`, `one_semester` (O10); conduct from slice 3 with its exception; other years: `unavailable`, `terms`.
- A student not in the class on `D` (slice 2) is `left`: no rating.
- **Absences**: over the whole school year in any class of this School, grouped by day and bell session. A day before an arrival is not known here: the student's `arrived_on` is returned beside the count.
- `averages.roster_averages` runs once per subject, so queries grow with the number of subjects, never with students: `# shortcut:` comment, one pass over all books when a class page is slow.

## API and permission

`GET /api/setup/class-results/?term=&school_class=` with `conduct.rate` on the class, `read=True` (principal board, the class's homeroom teacher; it shows conduct, so other teachers are refused). No new matrix row. Returns `locked`, `is_last_term`, `subjects`, `not_taught` (this class and term), and per student: `left_on`, `arrived_on`, `averages` (per subject, semester and year), `semester` {learning {state, level, lifted, missing}, conduct}, `year` (null outside the last term) {learning, conduct, absent_sessions, promotion {result, reasons}, award}.

## Screen (Part B)

`/classes/$classId/results`, **Kết quả lớp 7A**: term picker; one row per student: Học tập, Rèn luyện, and in the last term Cả năm (học tập, rèn luyện), Số buổi nghỉ, Kết quả (Được lên lớp, Hoàn thành chương trình, **Chờ xét lại** with its reasons in words), Danh hiệu. A row opens the student's averages per subject. "Chưa đủ dữ liệu" names the subjects (a `no_load` one with its cause); `few_scored` has no subject to name and is said in words. The `not_taught` subjects are listed once for the class, in a note naming the term (the year can still wait for one). A cause and subject that every student of the class has is said once above the list, apart for the semester and the year; each row then shows "Chưa đủ dữ liệu" and what is that student's own. A code the screen does not know reads "Không rõ". A lifted level says "đã điều chỉnh lên một mức (Điều 9.3)". Until the semester is locked a line says the results may still change. Linked from the conduct page, the teacher home and `/semester-locks`.

## Fixture (`backend/grades/tests/fixtures/ratings_cases.json`)

"8.0 x7" = seven scored subjects at 8.0. CO = comment-only subjects.

| Case | Scored | CO | Expected |
|---|---|---|---|
| A | 8.0 x6, 6.5 x2 | pass, pass | good |
| B | 8.0 x5, 7.9, 7.0 x2 | pass, pass | fair |
| C | 8.0 x7, 6.4 | pass, pass | fair, not lifted |
| D | 8.0 x7, 4.9 | pass, pass | fair, lifted (pass; good without it) |
| E | 8.0 x7, 3.4 | pass, pass | pass, lifted (fail; one step only) |
| F | 8.0 x5, 7.0 x2, 4.9 | pass, pass | pass, not lifted (fair without it) |
| G | 8.0 x6, 7.0 x2 | pass, fail | fair, lifted |
| H | 8.0 x6, 7.0 x2 | fail, fail | fail, not lifted |
| I | 6.5 x7, 3.4 | pass, pass | pass, lifted (fail; fair without it) |
| J | 6.5 x7, 4.9 | pass, pass | pass, not lifted |
| K | 6.5 x7, 5.0 | pass, pass | fair |
| L | 8.0 x7, 4.9 x2 | pass, pass | pass, not lifted |
| M | 8.0 x6, 4.9 | pass, fail | pass, not lifted |
| N | 5.0 x5, 4.0 x3 | pass, pass | fail |
| O | 9.0 x6, 8.0 x2; conduct good | pass, pass | good; award excellent |
| P | 9.0 x5, 8.9, 8.0 x2; conduct good | pass, pass | good; award good |
| Q | as O; conduct fair | pass, pass | good; no award |
| R | as D; conduct good | pass, pass | fair; no award |
| S | learning pass, conduct pass, 45 sessions, Grade 7 / 46 sessions / Grade 9 with 45 | | promoted / pending (absence) / completed |
| T | learning fail, conduct fail, 0 sessions | | pending (learning, conduct) |
| U | learning pass, conduct fail with exception pass | | promoted |
| V | 8.0 x5 | pass, pass | few_scored |
| W | 8.0 x6 | pass, fail | fair, lifted |
| X | 9.0 x6, 8.0 x2; conduct fail with exception good | pass, pass | good; promoted, no award |

Absences for one day: morning 5 of 5 absent and afternoon 2 of 2 absent → 2 (`day`: 1); morning 4 absent, 1 late → 0; only 2 morning periods taken, both absent → 1; one excused and one unexcused → 1; morning all absent, afternoon present → 1 (`day`: 0).

## Checks

1. `make check` green; new tests seen failing first. The fixture was re-derived on 2026-12-23 from the rules alone, without the expected values, and every row matched; repeat this if a row changes.
2. `test_ratings.py` (pure, the fixture, a rules dict missing each key) and `test_class_results.py` (API: each `insufficient` cause and `few_scored`, subjects `not_taught`, a class change between two classes with different subjects, left, arrival with carried averages and conduct, class change inside a term in both semesters, exception, a year without two terms, absences across two classes, roles as on conduct, query count not growing with students, School B).
3. Frontend tests per state; screenshots at 375, 768 and desktop, light and dark, viewed.

## Not in this slice

Re-assessment and held-back students (O3); a rating per subject group or a rank in class; internal schemes (slice 5); Guardian and student views (slice 10); absences brought from the previous School; storing any result (slice 6); Upper Secondary topic clusters (`not_modelled`).

## Deviations (Part A)

- The endpoint's view is `backend/grades/results_views.py`; names, `left_on`, conduct and the lock come from the conduct sheet of slice 3, so the two screens agree.
- `learning` also has `reason` (`rules`, `terms` for `unavailable`; `few_scored` for `insufficient`), and each entry of `missing` a `subject_name` and a `cause`: `not_approved`, `not_opened`, `no_load`, `missing`, `split`, `unavailable`, or `one_semester` (O10).
- A class with no counted subject is `insufficient`, `few_scored`, with an empty `missing`, not Chưa đạt.
- `promotion.result` and `award` are null until the year's learning and conduct are both final, so a student without enough data is never `pending`. A version lacking `promotion` or `awards` gives the value `unavailable` there; `absent_sessions` is then null.
- `year` is null, and the semester's conduct too, for a student who left. An exception shows as `excepted` on the year's conduct; its reason stays on the conduct sheet.
- `ENUM_NAME_OVERRIDES` pins `ResultEnum`, `ConductYearStateEnum` and `ConductYearReasonEnum` (with a `CONDUCT_REASONS` constant in `serializers.py`), so the client's existing type names stay.
- `subjects` holds the `no_load` ones too, with that state. One taught without a load in semester 1 only holds the year as `one_semester`. `not_taught` is of the asked term only.
- Rules with no `scored_at_least` on any level need no number of scored subjects; a class with no subject is still `few_scored`.
- A `not_taught` subject can still make a rating too high: it is listed, not waited for. `unused` drafts are left out and not listed.

## Deviations (Part B)

- The results endpoint names no class or terms, so the screen reads them from `GET /api/setup/conduct/` without a term (the conduct screen's query), which the same members may read.
- The students are a list with labelled values, not a table, so that every state reads on a phone; the averages per subject are a table under the row opened by the name. A student who left shows the date and has nothing to open.
- "Chưa đủ dữ liệu" groups the subjects under each cause.
- "Every student" is every one who did not leave, matched on cause and subject together; a class with one such student keeps the causes in its row.
- Danh hiệu shows only once there is a promotion result ("Không có" for none). The absence reason names no number of sessions, which is in the rules.
