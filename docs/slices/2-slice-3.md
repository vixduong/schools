# Phase 2, slice 3: Annual rating, completion and awards at Primary

Slice 3 of `docs/phase-2.md`. Standing rules as slice 1; Circular 27/2020 Art. 9.2.a, 11, 13 (`docs/research/assessment-regulations.md`, "Primary"). Builds on slices 1 and 2 and on the class results of `docs/slices/1b-slice-4.md`.

Two parts, each committed on its own: **Part A, backend**, then **Part B, frontend**. A wrong annual rating is this phase's failure: the fixture is re-derived by someone who does not read the code before Part B starts.

Done when every fixture row matches and a class shows its results, with "chưa đủ dữ liệu" and the reason where a book is not approved or a rating is missing.

## Terms (`GLOSSARY.md`)

- **Annual rating** (Primary): Hoàn thành xuất sắc, Hoàn thành tốt, Hoàn thành, Chưa hoàn thành, from the end of the year's levels, qualities, competencies and test scores. **Completion**: a student rated at least Hoàn thành has completed the class programme, and in Grade 5 Primary.

## Rules as data (in the Primary profile)

```
"annual_ratings": [
  {"code": "excellent", "name": "Hoàn thành xuất sắc", "subjects": ["well_done"], "traits": ["good"], "tests_at_least": 9},
  {"code": "well_done", "name": "Hoàn thành tốt", "subjects": ["well_done"], "traits": ["good"], "tests_at_least": 7},
  {"code": "done", "name": "Hoàn thành", "subjects": ["well_done", "done"], "traits": ["good", "met"], "tests_at_least": 5},
  {"code": "not_done", "name": "Chưa hoàn thành", "otherwise": true}],
"completion_min": "done",
"awards": [{"code": "excellent", "name": "Học sinh Xuất sắc", "rating": "excellent"},
           {"code": "outstanding", "name": "Học sinh Tiêu biểu hoàn thành tốt trong học tập và rèn luyện",
            "rating": "well_done", "entered": true}]
```

## Calculation (`backend/grades/primary_ratings.py`, pure)

- `annual(rules, levels, traits, tests)`: the first rating all of whose conditions hold. `levels`: the end-of-year level of every counted subject; `traits`: all fifteen at the end of the year; `tests`: the end-of-year score of every subject that has a test (P2). A missing key gives `unavailable`.
- Only the **last term's end checkpoint** counts. Nothing of the first term enters (Art. 9.2.a speaks of the end of the year), so an arrival is rated like the others.
- `insufficient`, naming the cause: a counted subject whose book is not approved or not opened, `no_load`, a missing level or test, a missing trait. Counted subjects as slice 1b-4 (`semester_subjects`); `not_taught` is listed once. No subject counted at all: `insufficient`.
- Two terms only (P3), otherwise `unavailable`, `terms`.
- Completion: `promoted`, in Grade 5 `completed`, or `pending` (**chờ xét lại**, P4). Absences do not enter (no such rule at Primary); the count is shown.

## Award "Tiêu biểu" (P5)

**`PrimaryAward`** (tenant, append-only): school_year, school_class, student, `given` (bool), entered_by, entered_at; the latest row per student x year is current. Only for a student whose rating is `well_done` now (view, because the rating is worked out on read and never stored), in the class on D, after the last term is locked (trigger). If the rating changes later the award is not shown. By the homeroom teacher (`traits.rate`). Audit with `student_id` hidden.

## API

`GET class-results/` answers for a Primary class with `form` `primary`: subjects, not_taught, per student the levels and tests of both checkpoints of the term, traits, and in the last term {rating, state, missing, completion, award, absent_sessions}. The secondary answer does not change. `PUT class-results/award/` {student, given, expected}.

## Screen (Part B)

`/classes/$classId/results` for a Primary class: per student the annual rating, completion, award (a switch **Đề nghị danh hiệu Tiêu biểu** where it may be given) and absences; opening one shows subjects (Giữa kỳ, Cuối kỳ: level and score) and traits. Causes said once for the class when shared, as today. One route, two views by `form`.

## Fixture (`fixtures/primary_ratings_cases.json`)

Written before the code; T, H, C are levels; traits all good unless said; tests are end-of-year.

| Case | Levels | Traits | Tests | Expected |
|---|---|---|---|---|
| A | all T | all good | 9, 9, 10 | excellent, award excellent |
| B | all T | all good | 9, 8, 10 | well_done |
| C | all T | all good | 7, 7, 7 | well_done |
| D | all T | all good | 6, 9, 9 | done |
| E | one H, others T | all good | 10, 10, 10 | done |
| F | all T | one met | 10, 10, 10 | done |
| G | all H | all met | 5, 5, 5 | done |
| H | all H | all met | 4, 5, 5 | not_done, pending |
| I | one C, others T | all good | 10, 10, 10 | not_done, pending |
| J | all T | one needs_effort | 10, 10, 10 | not_done, pending |
| K | all T, a subject without a test at H | all good | 9, 9, 9 | done |
| L | all T, no subject with a test counted | all good | none | insufficient (P9: a class always has Tiếng Việt and Toán) |
| M | one level missing | all good | 9, 9, 9 | insufficient |
| N | all T | one missing | 9, 9, 9 | insufficient |
| O | all T | all good | one missing | insufficient |
| P | Grade 5, as G | | | done, completed |

## Checks

1. `make check` green; no secondary result changes.
2. Every row; `test_primary_results.py`: causes, class change, arrival, left, locked, award rules and history, who may read, RLS, query count.
3. Frontend tests per state; screenshots at 375, 768 and desktop, light and dark, viewed.

## Not in this slice

The supplementary assessment and the principal's decision (P4); "Miễn" (P6); ad hoc awards; the report card (slice 4); Guardians (slice 5).

## Deviations (Part A)

- **A default for the owner to confirm**: a subject taught in semester 1 only does not hold a Primary year open. The rating reads the last term only, so the subject is listed in `not_taught` and is no cause of `insufficient` (the secondary results do hold the year, `one_semester`). Known limit: one with no subject load is not listed at all, as on the secondary results.
- A book that is not approved is named once (`not_approved`), and its cells do not enter; its missing levels and tests are not listed besides. A subject has a test when its gradebook has the `end_test` column. No counted subject gives `reason` `no_subject`, none with a test `no_tested_subject` (case L).
- `completion` and `award` are null until the rating is `final`. `year` is null outside the last term and for a student who is not in the class at its end; `missing_traits` holds the codes of the traits not rated.
- Absences are counted in half days, as in the Secondary profile: the Primary rules do not say what a session is, and the count decides nothing.
- `GET class-results/` keeps its permission, `conduct.rate` (read by the same members as `traits.rate`). A Primary class without a Primary profile version still answers `not_secondary`, as before. The secondary answer has no `form`, so that it does not change.
- `PUT class-results/award/` also takes `school_class` (the permission is on the class) and returns the student's `year`. Refusals: `{"school_class": ["not_primary"]}`, `{"status": ["semester_open"]}`, `{"student": ["not_in_class" | "not_well_done" | "changed_meanwhile"]}`. `award_id` is the current entry, for `expected`; `can_award` says whether this member may enter it now.
- An unlock leaves the award shown while the rating is still `well_done`; it can be entered again only after the next lock.
- A student whose semester 1 was in a Primary class has no semester 1 average in a secondary class: `missing`, `no_previous_average` (it was `unavailable`, `rules`).

## Deviations (Part B)

- The results page takes a Primary class's name, terms and trait level names from `GET traits/` (the conduct sheet refuses the class, and the results carry none of these), so it needs `traits.rate` beside `conduct.rate`; `/semester-locks` shows the link to members with both.
- The award switch is the house checkbox: there is no switch component.
- A Primary class has no report card link until slice 4.
- Words the plan does not give: before the last term the page says the rating comes in the last one; a student with no year in the last term who did not leave (the term has not started, or their place starts later) reads "Chưa có xếp loại cả năm"; unrated traits are said once for the class only when every student lacks the very same ones, and more than three are counted, not named.
- A subject in `not_taught` is said with its term ("không có giáo viên dạy trong HK II"): one taught in semester 1 only did have a teacher.
- The absences read "Số buổi nghỉ tại trường": the Primary answer has no `arrived_on`, so the page cannot say that a student who came during the year has only this School's counted.
