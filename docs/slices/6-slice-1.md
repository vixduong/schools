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
