# Phase 5, slice 2: Taking part, attendance and points

Slice 2 of `docs/phase-5.md` (decisions A1, A4). Standing rules as slice 1.

Two parts, each committed on its own: **Part A, backend**, then **Part B, frontend**.

Done when the homeroom teacher sees a student's activities and points when rating conduct, and nothing rates conduct by itself.

## Model (app `activities`)

- **`ActivityMark`** (append-only; the latest per session x student is current): `session`, `student`, `status` (`present`, `absent`, `excused`), `by`, `at`. Trigger `activitymark_rules`: the registration is `accepted` (or was when the session took place), the session's day has come (the School's day) and is at most 14 days ago, the activity is not cancelled. By the person in charge, or who manages the activity.
- **`Activity.points`** (0 to 10, default 0; frozen with the other fields once open): what taking part is worth. A student has them once present in at least `Activity.sessions_needed` sessions (default: all; at least 1, at most the number of sessions).
- **`ActivityPointAdjustment`** (append-only): `activity`, `student`, `points` (-10 to 10, not 0), `reason`, `by`: by who manages it. The sum for an activity never goes below 0.
- A term's points: of activities whose last session is in the term; worked out on read, never stored. Not on the report card, not in the results, no rank.
- Audited; `reason` hidden. RLS on all.

## Permissions and API

- `activity.take_attendance`: the lead, and who manages the activity. `GET/PUT activities/<id>/sessions/<session>/marks/` {marks: [{student, status, expected}]} on the pattern of attendance, all or nothing.
- `GET activities/points/?school_class=&term=`: per student: activities, sessions present, points: principal board and the class's homeroom teacher. `conduct/` does not change.
- Portal: a child's own activities gain sessions attended and points.
- After a semester lock, points of its activities no longer change (trigger, `semester_hold` of the student's class): they were read when conduct was rated.

## Screen (Part B)

- `/activities/$activityId/sessions/$sessionId`: the phone screen of attendance, reused.
- On the conduct sheet, per student, a line "Hoạt động: 3, 12 điểm" that opens to the list. It fills nothing in.
- Student and Guardian: under **Hoạt động**.

## Checks

As slice 1, and: a mark before the day, after 14 days, of someone not accepted; the session after a withdrawal; sessions needed; adjustments to below 0; the lock; two terms; a class change; conduct's answers unchanged; roles; School B; query counts.

## Not in this slice

Points by rank or prize; certificates; a School-wide list of points; points from anything but activities.
