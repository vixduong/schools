# Phase 2, slice 1: Primary profile and gradebook

Slice 1 of `docs/phase-2.md` (design notes and decisions P1 to P6 there). Standing rules: `backend/CODING_STANDARDS.md`, `frontend/CODING_STANDARDS.md`, `docs/slices/README.md`. Rules read from `docs/research/assessment-regulations.md`, "Primary" (Circular 27/2020 Art. 6, 7, amended by 89/2026).

Two parts, each committed on its own: **Part A, backend**, then **Part B, frontend**.

Done when a teacher fills a Grade 4 Tiếng Việt book and a Grade 1 Đạo đức book, 7,5 is refused in a test and a level in a test column, and release, submit, approve, reopen, the semester lock and transfers run on both without a rule of their own.

## Terms (`GLOSSARY.md`)

- **Achievement Level** (change): at Primary a subject has one of Hoàn thành tốt (T), Hoàn thành (H), Chưa hoàn thành (C) at each checkpoint; periodic tests in some subjects also have a score from 1 to 10. The year's rating is a separate four-step level (slice 3).
- **Checkpoint**: one of the four times a Primary student is assessed: the middle and the end of each term.

## Profile (migration `schools/00xx`, next free number)

One `AssessmentProfileVersion`, `level_kind` `primary`, `effective_from` 2024-09-05 (the first school year with every Grade under Circular 27; assumed, as `schools/0007`), source "Circular 27/2020/TT-BGDĐT, amended by 89/2026". `rules`:

```
{"schema": 1, "form": "primary", "verified": "ocr", "effective_from_assumed": true,
 "achievement_levels": [{"code": "well_done", "short": "T", "name": "Hoàn thành tốt"},
                        {"code": "done", "short": "H", "name": "Hoàn thành"},
                        {"code": "not_done", "short": "C", "name": "Chưa hoàn thành"}],
 "test_scale": {"min": 1, "max": 10, "decimals": 0},
 "tests": {"mid_term": {"vietnamese": [4, 5], "maths": [4, 5]},
           "end_term": {"vietnamese": [1,2,3,4,5], "maths": [1,2,3,4,5], "foreign_language_1": [3,4,5],
                        "history_geography": [4,5], "science": [4,5], "informatics_technology": [3,4,5]}},
 "not_modelled": ["disability plans (Miễn)", "test difficulty tags", "replacement tests"]}
```

The Grades of a subject's test follow the curriculum (P7 in `docs/phase-2.md`: a foreign language in Grade 1 or 2 is optional there and has levels only). A secondary version has no `form`; readers treat a missing `form` as secondary. Slices 2 and 3 add their own keys.

## Model

- **`Subject.primary_code`**: null or one of the codes above plus `ethics`, `nature_society`, `physical_education`, `music`, `fine_arts`, `experiential`, `ethnic_language` (check constraint). Also `other` (Môn khác), for a subject outside the circular's list: levels only, and any number of subjects may have it. Otherwise unique per School among active subjects (partial unique `subject_active_primary_code_key`, which ignores `other`). Set by the School admin on the subject; frozen once a Primary gradebook of the subject exists (trigger, beside `subject_assessment_frozen_by_gradebooks`, which in turn ignores Primary books: they do not read the form). A subject without a code opens no Primary book (`gradebook_primary_code`); setting a code where none is set stays allowed.
- **`GradebookColumn.Kind`** gains `mid_level`, `mid_test`, `end_level`, `end_test`, in that sheet order. A Primary book has one `mid_level` and one `end_level`, and the tests the profile gives the subject's code in the class's Grade; never the secondary kinds, and the reverse (trigger on the column, by the class's Level).
- **`ScoreEntry.result`** gains `well_done`, `done`, `not_done`. `scoreentry_fits_subject` decides by the column: a level column takes one of the three and no value; a test column takes a whole number from 1 to 10 and no result; the secondary kinds as today (their results stay `pass`/`fail`). `Subject.assessment` is not read at Primary: one School may use one subject row at two Levels.
- **`CarriedResult`**: the same kinds and values, same rule by kind. No `previous_semester_average` at Primary: refused.
- **`gradebook_secondary_level`** becomes: Primary, Lower or Upper Secondary; Preschool is refused. The constraint name stays.
- **`GradebookComment`** (tenant, append-only: INSERT and SELECT): gradebook, student, text (≤ 1000, may be blank: a blank row clears), by, at. The latest row by id is current. The same guards as a score entry: a draft book, the student in the class today, the semester open (triggers, reusing the functions where the row has the same columns). Like `ScoreEntry` it is not copied into the audit log. Primary only for now (trigger `gradebookcomment_primary_level`).

Existing functions are replaced by a new migration, never edited; every secondary test stays as it is and passes unchanged.

## What changes in the workflow

- **Opening** uses the Level's profile; it still needs the subject load (`no_subject_load`), which the School enters for every Level, and at Primary the subject's code (400 `{"gradebook": ["no_primary_code"]}`; trigger `gradebook_primary_code`).
- **Submit** needs every column filled, as today. A comment is not required (Art. 6 sets no minimum); the submit dialog names how many students have none.
- **Release, approve, return, reopen, lock, history**: unchanged. `semester_subjects` already reads no Level; a test proves it on a Primary class.
- **Averages**: a Primary book has none. The API returns `averages: null` for its rows, and `roster_averages` is not called.
- **Conduct, class results, internal schemes, report cards** stay Lower and Upper Secondary: each endpoint answers 400 `not_secondary` for a Primary class (the database also refuses a report card of one, `reportcard_class_is_secondary`), and `semester-locks/` gives no `unrated` for one (slice 2 adds its own).

## API

- `GET gradebooks/<id>/`: `form` (`primary` or `secondary`), columns with the new kinds, `comment` per student ({id, text, by_name, at} or null).
- `PUT gradebooks/<id>/scores/` (the existing cell save): results and whole numbers as above; refusals per cell as today, with `not_a_level` and `not_a_test_score`.
- `PUT gradebooks/<id>/comments/`: rows {student, text, expected}, all or nothing, `changed_meanwhile` for a stale `expected` (the pattern of `conduct/`); `scores.enter`.
- Subjects setup: `primary_code` on the subject.
- The Guardian endpoints show nothing of a Primary book until slice 5 (check what they do today and refuse there if they would show it).

## Screen (Part B)

- `/gradebooks/<id>` for a Primary book: the same grid with columns **Giữa kỳ** (Mức, Điểm) and **Cuối kỳ** (Mức, Điểm). A level cell takes T, H or C from the keyboard (lower case too) or a pick on a phone, as the Đ/CĐ cells do; its name is in the cell's label. No average columns.
- **Nhận xét**: one text per student under a tab or section of the same page, saved with its own button, conflict and draft handled as on the conduct page (`lib/drafts.ts`).
- The subject setup form: **Môn học tiểu học** (the code, by its Vietnamese name, `other` as **Môn khác**), with one line saying what it decides.
- Opening a book has its own words for `no_primary_code`.
- Teacher home, lists and review pages show Primary books like the others.

## Checks

1. `make check` green; new tests seen failing first; no secondary test changed (a changed expectation is a stop).
2. `test_primary_gradebook.py`: columns per code and Grade (Grade 1 Đạo đức, Grade 1 Toán, Grade 3 Tiếng Anh, Grade 4 Tiếng Việt, Grade 2 Tiếng Anh, Môn khác; a subject without a code is refused); every wrong pair of column and value through the API and by direct INSERT (7.5, 0, 11, a level in a test, `pass` in a level column, `well_done` in a secondary book); comments (guards, history, conflict); the whole workflow with a lock and an unlock; a carried result; Preschool refused; the four secondary endpoints refuse; RLS on `GradebookComment`; query counts.
3. Frontend tests per state; screenshots at 375, 768 and desktop, light and dark, viewed.

## Not in this slice

Qualities and competencies (slice 2); the annual rating (slice 3); the report card (slice 4); Guardians (slice 5); comments in a secondary gradebook; assigning all subjects of a class to one teacher at once; regular (day-to-day) comments; difficulty tags; "Miễn".

## Deviations (Part A)

- The cell save stays at its existing route, `PUT gradebooks/<id>/cells/`; there is no `scores/` route.
- `gradebook_secondary_level` also requires the profile version to be of the class's Level, so the version alone says which rules a book follows, and the existing test that refuses a Primary class under a Circular 22 version stays true.
- A Primary class is listed in `gradebooks/mine/` and `semester-locks/`, and can be locked, only when a Primary profile is in force on its school year's first day. The migration seeds one, so this holds for every year from 2024-2025. Review fixes: the three tests that expected Primary classes to be absent or refused now seed that profile, as production has it, and say so: `test_mine_lists_the_teachers_pairs_this_year_with_each_terms_gradebook`, `test_a_lock_is_for_a_class_of_the_terms_year_in_this_school`, `test_a_primary_class_opens_a_book_only_of_a_subject_with_a_primary_code`. Conduct still refuses a Primary class.
- `unrated` is null for a Primary class. A save of comments to a secondary book answers 400 `not_primary`.
- The column trigger checks the profile's tests for the subject's code and Grade, and index 1, not only the Level's kinds.
- `carriedresult_fits_level` is a trigger of its own: a carried result has no gradebook, so its Level is that of any class the student was in during the term (a student moved between Levels inside a term has books of both).
- The internal schemes have no endpoint for one class: they are read in `class-results/`, which refuses.
- A Guardian would have seen the released columns of a Primary book: `children/<id>/scores/` now leaves Primary books out.
- Preschool: the database allows no Grade under a Preschool Level (`grade_number_fits_level`), so its test makes one with that trigger off.
- The nullable `averages` and `unrated` and the new cell errors needed small type changes in `frontend/` (no Primary screen).

## Deviations (Part B)

- The grid's route is the existing `/gradebook/<id>`; there is no `/gradebooks/<id>` page.
- The app had no subject setup screen: `/setup/subjects` ("Môn học") lists the active subjects and sets the code only, beside Số tiết các môn (`school.configure`, read only for the principal board).
- Nhận xét is a section of the gradebook page, not a tab: a hidden tab would unmount typed cells. Unsaved comments hold Nộp sổ back as unsaved cells do.
- The draft lifecycle of the conduct page moved to `useDraftedEdits` (`lib/drafts.ts`) and `components/draft-controls.tsx`, shared with the comments. The grid keeps its own.
- On a phone a long student name wraps, so the pinned column does not cover the cells: in a secondary grid too (review fixes).
- The empty texts of `/gradebook` and `/semester-locks` no longer speak of secondary classes only.
- Review fixes: an arrow key moves on from a level select (Alt+arrow still opens it; a secondary Đ/CĐ select keeps its own arrows). The page has one leave prompt for cells and comments, and the sign-out warning counts them apart. A conflict on a level cell reads **Giữ mức của tôi** / **Dùng mức đang có**. The header words the profile's source in Vietnamese (the stored source stays in English).
- The header's nav wrapped, so the setup pages (Môn học, Số tiết các môn, Xếp loại nội bộ) sit under one entry, **Thiết lập** (`/setup`, `school.configure`), which lists them; their routes are unchanged. Thời khóa biểu stays in the header: it is a working screen, not one of `/setup`.
