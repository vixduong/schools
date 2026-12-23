# Phase 1b, slice 5: Internal rating schemes

Slice 5 of `docs/phase-1b.md`. Standing rules as slice 4; ADR 0007; `docs/roles.md`, "Least data". Builds on slice 4's `ratings.py` and class results.

Two parts, each committed on its own: **Part A, backend**, then **Part B, frontend**.

Done when a School admin defines a scheme and sees no result of it, the principal board and the class's homeroom teacher see each student's result beside the official rating, labelled as the School's own, and no scheme changes an official rating.

## Terms (add to `GLOSSARY.md`)

- **Internal rating scheme**: a School's own named set of levels (for awards or scholarships), worked out from the same averages and conduct as the official rating and shown beside it. Never on the report card or in a Ministry report.

## Model (app `grades`)

- **`RatingScheme`** (tenant): `name` (≤ 100), `period` (`semester`, `year`), `levels` (JSON), `is_active`, `created_by`, `created_at`. One active scheme per name, compared as below (partial unique `ratingscheme_active_name_key`).
- `levels`: 1 to 10, best first, each `{name, every_scored_at_least, scored_at_least: {subjects, score} | null, comment_subjects_not_passed_max, conduct_min}`, null for no condition, at least one condition per level. The shape of the profile's `learning_ratings`, so `ratings.py` evaluates both with one function; no lift. A student who meets no level has none.
- **A scheme's content never changes**: the app role gets column-level `UPDATE (is_active)` and no DELETE; a change is "stop using it and create a new one", so a result shown last month stays explainable. Trigger `ratingscheme_levels_valid` checks the shape for every writer (scores 0 to 10 with one decimal, subjects 1 to 30, conduct one of the four levels, non-blank level names; trigger `ratingscheme_names_distinct` keeps them unique).
- **Audit**: INSERT and UPDATE, nothing hidden (a scheme is configuration, no student data).

## Permissions

Row after "Configure School": none new for defining (`school.configure`: School admin writes, principal board reads). New row after "Rate conduct": **See internal scheme results** (`internal_ratings.view`): 👁 principal board, 👁 own class for the homeroom teacher, ✘ others, the School admin included.

## API (under `/api/setup/`)

- `GET`/`POST rating-schemes/`, `PATCH rating-schemes/<id>/` `{is_active}`: `school.configure` (GET also `read=True`). Any other field in a PATCH: 400 `immutable`. Refused levels name the level and the field.
- `GET class-results/` gains `schemes` ([{id, name, period}] active) and per student `internal` ([{scheme, level or null, state}]), only when the member holds `internal_ratings.view` on the class. Semester schemes use the term's averages and conduct, year schemes the year's (last term only). `insufficient` when the official rating is.

## Choices made in Part A

- A scheme waits for the official learning rating of the same part and takes its state (`insufficient`, `left`, `unavailable`). `few_scored` blocks it too: a class with too few scored subjects is not fully set up, and "every scored subject at least …" would hold on whatever is there, or on nothing.
- A scheme with a `conduct_min` in any level is `insufficient` while that part's conduct is not known; a scheme without one does not wait for conduct.
- A year scheme uses the year's conduct as shown to the School, so after a conduct exception (that year still earns no Official award). In an earlier term no year scheme is listed; a student whose `year` is null has no entry for one.
- Without `internal_ratings.view`, `schemes` and `internal` are absent.
- Limits the model section does not give: a level name has at most 100 characters and is unique in its scheme, `comment_subjects_not_passed_max` is 0 to 30, a scheme name is not blank (`ratingscheme_name_not_blank`).
- Names that look the same are the same name, for level names within a scheme and for the names of active schemes: compared with whitespace collapsed and case ignored (`same_name`, `schools/imports.py`; in the database `ratingscheme_name_key`, migration 0012). The name is stored as typed. Composed and decomposed accents still count as different.
- Migration 0012 fails and changes nothing while a School has two active schemes whose names now compare equal (stop using one, then migrate). A stored scheme whose level names now repeat stays as it is.
- PATCH follows the other setup rows: `name`, `period` or `levels` sent with its stored value is accepted.
- Refused levels answer 400 `{"levels": {"<position from 0>": {"<field>": [...]}}}`; a level with no condition is `non_field_errors: ["no_condition"]`, a repeated name `name: ["duplicate"]`.

## Screen (Part B)

- `/setup/rating-schemes`, **Xếp loại nội bộ** under the header's **Thiết lập** (`school.configure`): the schemes with their conditions in words ("Mọi môn chấm điểm từ 7,0; ít nhất 6 môn chấm điểm từ 8,5; rèn luyện từ Khá"; the first two conditions count scored subjects only, so the copy and the field labels say "chấm điểm"); a form to add one, level by level, locked while it is being saved; **Ngừng dùng** asks first. The page says it shows the rules only, and that results are seen by the principal board and homeroom teachers.
- `/classes/$classId/results`: one column per active scheme after the official ones, under a group heading **Nội bộ (của trường)**.

## Choices made in Part B

- The results page is a list of labelled values, not a table: in place of columns, each student has a group **Nội bộ (của trường)** after the official ones, one labelled value per scheme with its period (the term's name or "Cả năm"). No group when the member may not see them, no scheme is active, or the student has no entry.
- `final` with no level reads "Không đạt mức nào".
- The setup list shows stopped schemes too, after those in use; the screen has no way to use one again (the API's `is_active: true` is not offered).

## Checks

1. `make check` green; new tests seen failing first.
2. `test_rating_schemes.py`: shape refusals by API and by direct INSERT; immutability by grant; a duplicate active name; the admin gets 403 on class results; an official rating is the same with and without schemes; semester and year schemes; insufficient; RLS; query count.
3. Frontend tests; screenshots at 375, 768 and desktop, light and dark, viewed.

## Not in this slice

An overall average across subjects or a class rank; conditions on named subjects or subject weights; schemes per Grade or Level; exports; showing internal results to Guardians or students; freezing them.
