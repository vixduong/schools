# Phase 6, slice 1: Preschool classes and the day

Slice 1 of `docs/phase-6.md` (design notes and decisions M1 to M7 there). Standing rules: `backend/CODING_STANDARDS.md`, `frontend/CODING_STANDARDS.md`, `docs/slices/README.md`, `docs/roles.md`.

Two parts, each committed on its own: **Part A, backend**, then **Part B, frontend**.

Done when a School with Preschool and Primary sets up both, a nursery teacher takes the day's attendance on a phone, and no secondary or Primary screen shows a Preschool class where it does not belong.

## Terms (`GLOSSARY.md`)

- **Age group** (nhóm tuổi): what a Preschool class has in place of a Grade.
- **Day attendance**: one mark per child per day.

## Model

- **Age groups are `Grade` rows** of a `preschool` Level: `number` 101 to 106 for nhà trẻ 3-12, 12-24, 24-36 months, mẫu giáo 3-4, 4-5, 5-6 years. The check `grade_number_in_1_to_12` becomes 1 to 12 or 101 to 106, and `grade_number_fits_level` lets 101 to 106 into `preschool` only (new migration, reversible while no such row exists). The numbers never reach a screen: one function gives the name on each side, tested against each other; the API gains `grade_name` where it gives `grade_number` for a class.
- **Look through every use of a Grade number or a Level kind** (`git grep`) and list in the plan's deviations what each does with a Preschool class: gradebooks, bell times, timetable, subject loads, semester locks, results, conduct, traits, report cards, question bank, tests, activities' `grades`, notices, the student import, closing the year, the portal. A Preschool class has no subject load, timetable entry, gradebook, conduct, trait or report card: each refused in the database, by an existing trigger or a new one `not_for_preschool`.
- **Closing the year** and next year's classes work for Preschool; there is no promotion to decide.
- **`DayAttendance`** (tenant, app `preschool`): `student`, `school_class`, `on`, `status` (`present`, `absent_excused`, `absent_unexcused`), `arrived_at` (time, only when present), `by`, `at`. Unique student x day. Trigger: the child is in that Preschool class on that day, the day is in the School year and is not to come (the School's day). Editable for 7 days, audited. An approved leave request covering the day proposes "có phép", as period attendance does.
- RLS; composite keys.

## Permissions and API

- New action `day_attendance.take` **Take a Preschool class's attendance for the day**: ✔ homeroom teacher own class (M1: several per class; check that the role assignment allows more than one, else say so). `attendance.view` as it is.
- `GET/PUT /api/preschool/classes/<id>/days/<date>/attendance/` {marks: [{student, status, arrived_at, expected}]}, all or nothing, the pattern of period attendance. Period attendance refuses a Preschool class.
- The student's own attendance page (portal) shows days for a Preschool child.

## Screen (Part B)

- Setup: Preschool Level with its age groups by name; class forms and the import take them.
- **Hôm nay** for a Preschool homeroom teacher: their class, **Điểm danh**; the phone screen of attendance with the arrival time (now, one tap).
- No menu entry of scores, timetable or tests for someone who only teaches Preschool.

## Checks

1. `make check` green; new tests seen failing first. The Preschool migration on a database with data of the other Levels, both ways.
2. Backend: each refused use, by API and direct write; two teachers at once; a day before entry, after leaving, a holiday outside the year, tomorrow at 23:30 UTC; roles; School B; RLS; audit; query counts; every existing list with a Preschool class in the School.
3. Frontend tests per state; screenshots at 375, 768 and desktop, light and dark, viewed.

## Not in this slice

The daily log; hand-over; meals; weekly plans of the class; moving children between age groups inside the year other than by class change.

## Deviations (Part A)

### Every use of a Grade number or a Level kind, and what it does with a Preschool class

Listed before the code was changed. "Refused" is in the database; the rule's name is what a direct write meets.

| Where | With a Preschool class |
|---|---|
| `Grade` (`grade_number_in_1_to_12`, `grade_number_fits_level`) | Changed: 101 to 106, in a `preschool` Level only (`schools/0018`) |
| Subject loads | Nothing refused one: new `not_for_preschool` (`schools/0018`) |
| Bell times | Of the School year, not of a class or a Level: nothing to refuse |
| Timetable entries | Nothing refused one (only that a teacher teaches the pair): new `not_for_preschool` (`timetable/0008`). Reading the class's timetable gives an empty one |
| Period attendance | A mark needs an entry, so there is none. The overview of a class answers 400 `not_for_preschool` |
| Leave requests | By enrollment: work |
| Gradebooks, so scores, comments and steps | Refused: `gradebook_secondary_level`. The API: `not_secondary` |
| Semester locks | Refused: `semesterlockstep_gradebooks_approved` (it has no approved gradebook). The list of locks leaves the class out |
| Results of the year | Worked out on read, from gradebooks: 400 `not_secondary` |
| Conduct, and its exceptions | Refused: `conductrating_secondary_level`; an exception needs a year that failed, which a Preschool class cannot have (`conductexception_after_failed_year`) |
| Traits | Refused: `traitrating_primary_level`. The API: `not_primary` |
| Primary awards | Refused: `primaryaward_primary_level` |
| Carried results (previous School) | `carriedresult_fits_level` took a secondary result for a child in a Preschool class, by direct write: it takes none now (`grades/0017`) |
| Assessment profile | None is of the `preschool` Level: `in_force_for` gives none |
| Report cards | Refused: `reportcard_class_is_secondary`. The API: `not_secondary` |
| Question bank, online tests | Refused: `question_grade_6_to_12`, `onlinetest_grade_6_to_12`; `onlinetestclass_fits` compares the Grade numbers |
| Activities | `grades` stays 1 to 12 (`activity_grades_1_to_12`): an activity is not aimed at an age group. One of the whole School or of a Preschool class takes its children |
| Notices | By class and enrollment: work |
| Student import | Finds a class by its name: works |
| Student sign-in | Refused below Lower Secondary: `student_membership_needs_secondary_level` |
| Closing the year, next year's classes | By enrollment and class: work |
| Role assignments | A class takes several homeroom teachers at once (`roleassignment_no_overlapping_periods` counts the member): M1 holds |
| `capabilities`, the teacher's subjects | Question bank and tests look at secondary classes only: 403 for who teaches Preschool alone |
| The portal | Scores, results, conduct, traits and report cards: none. The child's day is by periods: it gains the day's mark |

### Choices

- **The check keeps its name** `grade_number_in_1_to_12`: the names of the rules are part of the API.
- **`grade_name`** is on the Grade (`grades/`), beside `number`: no answer about a class gives a Grade number today, a class gives its Grade's id. The names are `AGE_GROUPS` in `schools/models.py`; the frontend's twin, and the test of one against the other, are Part B's.
- **7 days** hold for the first taking as for a correction, through the 7th day after, by the School's day (`dayattendance_open_for_7_days`; the API: `more_than_7_days_ago`).
- **Audited** is every change of a mark, on the day too. The taking itself is not: the row says by whom and when.
- **`expected`** is the mark's `at`, the time of its last change, not an id: the row is corrected in place, so its id does not tell. A mark saved as it is stays untouched, whoever saw what. One that changed refuses the whole sheet: `{marks: [{student, code: "changed_meanwhile"}]}`.
- **A child whose class changed**, recorded after the day was taken: the mark stays on the old class's sheet until the new class saves its own, which takes it over. One who left keeps the mark, and it can still be corrected, as with period attendance.
- **To read**: any day of the School year, by `attendance.view` (homeroom teachers of the class, principal board); `can_take` says whether it can be saved now. Another class answers 400 `not_preschool`, a day outside the year 400 `outside_school_year`.
- **The portal**: `children/<id>/today/?on=` gains `day_attendance` ({status, arrived_at}), null for a child of another Level. There is no other attendance page of a child in the portal.
- **Locks of a save**: year, class, children, then the enrollments its rule reads, as the coding standards say; a student import that holds a child no longer deadlocks with it.
- **Shared with period attendance**: who is on a sheet and which leave is proposed are the same functions (`timetable/views.py`).
- **Going back** (`migrate schools 0017`) stops before anything is dropped while an age group exists: `preschool/0002` does nothing forward, and asks it on the way down.

### Known limits (Part A)

- **A child who moves from a Preschool class to Grade 1 inside a School year** gets no Primary report card for that year: it waits for the lock of semester 1 in the class the child was in, and a Preschool class is never locked. Decided 2026-12-24: it stays a known limit.
- **A subject teacher of a Preschool class** can still be assigned (music, English): it gives what any teacher reads, and no gradebook, question bank or test. Decided 2026-12-24: it stays allowed.
- **Two writes that lock a student at once**: a period's sheet, a class move, a save of conduct and an activity's queue no longer deadlock with a student import, nor a class move, conduct and an import with closing the year (`schools/locks.py`, 2026-12-25). Left, shown with two connections: a leave and a PATCH of an enrollment beside closing the year, and a PATCH of an enrollment's class beside an import. Left, by reading only: cancelling a leave beside closing the year, and beside an import the writes whose trigger reads the enrollment before the foreign key reads the student (scores, traits, awards, carried results, leave requests, report cards). One of the two fails whole with a 500 and is sent again.
- **For Part B**: `setup/subject-loads` lists every Grade as "Khối <number>", so an age group shows as "Khối 101" there until it is left out. So does the choice of Grades of a whole-School activity (`activity-form.tsx`), which the server then refuses (`activity_grades_1_to_12`). `capabilities` gives `day_attendance.take` to every homeroom teacher; the class's Grade tells which class is a Preschool one.

## Deviations (Part B)

- **No setup screen for Levels, Grades and classes**: the app has no form for a Level, a Grade or a class of any kind, and no import screen, so there is none to teach age groups. They are made through the API, as those of the other Levels. A form for them is a slice of its own.
- **The names** are `AGE_GROUPS` in `frontend/src/lib/age-groups.ts`, tested against `schools/models.py` (`age-groups.test.ts`). Every printed Grade number goes through `gradeName` or `gradeInText`: subject loads, the activity form and whom an activity is for, a question's line, online tests (list, page, ticket, new question). The choices of a Grade for questions and tests are the constant 6 to 12.
- **Left out where the server refuses them**: age groups in subject loads and in the Grades of an activity; Preschool classes in the class picker of the timetable.
- **How a teacher's app knows a Preschool class**: `role_assignments` of the signed-in member say the `level_kind` of their class (null without one). No list a teacher may read says it.
- **"Only teaches Preschool"** is: every role is of a Preschool class. "Sổ điểm" goes from the menu, the gradebook tickets and board from the home. The timetable and the tests were never in such a teacher's menu.
- **Ngày trước / Ngày sau** on the attendance page: without them the 7 days of correction cannot be reached.
- **An unsaved draft is answered before the save** (Khôi phục or Bỏ): a day not taken can be saved as it opens, everyone present, which would write over what the draft holds.
- **The portal** hides scores, results, report cards and the consent to their transfer for a child whose `day_attendance` is given: such a child has no report card, and "will show when the School locks the semester" is never true there. The API still takes a consent for one; slice 6 gives the child a page of its own form. They show until the day is read, when it cannot be read, and for a child without a class today (one who has left, or before the year begins): the answer then names no Preschool class.
- **The principal board** reads a day at its address (`/classes/<id>/days/<date>`); no menu leads there yet, as none leads to the attendance of any class.
