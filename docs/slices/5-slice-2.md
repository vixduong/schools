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

## Deviations (Part A)

- **Who had a place in a session**: whose registration was accepted, with the consent it needs in force, when the session began or ended (now, while that is to come), and who was in the activity's class or Grades that day. Stricter than "is accepted": one accepted only after a session, or whose Guardian agreed only after it, is not marked for it; one whose consent was taken back is on the sheet of the earlier sessions and not of the later ones. Who has a mark in the session stays on its sheet when a leave or a class move is dated back to before it, so the mark can be corrected, as in period attendance (`0007`).
- **Removed** counts for nothing: no mark at any session, also one before the removal, and no points. Marks already there stay as history. One who withdrew keeps the sessions before it.
- **What else would change the points of a locked semester** is refused too: adding a session to an activity with marks or moving one (out of the locked term or into it), and removing a student who has marks. Cancelling takes no points away, so it stays possible; a cancelled activity takes adjustments but no marks.
- **A session with marks keeps its time**: moved, its marks could be before its day.
- **The class that decides the lock** is the one that rates the student's conduct (on the term's last day, today while it runs); for one who left, the last class in that year.
- **An activity whose last session is in no term** counts in none, and no lock holds it.
- **The sheet** needs every student who had a place, but those of a locked class: they may be left out, so one locked class does not hold up a whole-School activity. `expected` is the `id` of the mark last seen. A homeroom teacher who does not run the activity does not open the sheet (403).
- **Adjustments**: the plan names no address. `POST activities/<id>/adjustments/` {student, points, reason, expected} with `activity.manage`; `expected` is the points last seen, so a second click adds nothing. Only for a student present at one session or more. No screen reads the reasons yet. A correction of a mark is never refused for an adjustment: the sum is then shown as 0.
- **Points are capped at 10 per activity only before adjustments**; the plan gives the sum no upper limit.
- **`activities/points/`** uses `activity.view_participants` on the class (the principal board, the class's homeroom teacher) and lists whom the class rates for that term, so a former class does not read a student's points. The person in charge does not see points.
- **Who may mark** is checked by the views alone: it is a right of the engine, not a fact the row holds.
- **Audit**: the points of an adjustment are hidden as well as its reason, as a conduct level is.
- **Not held**: a mark set on the session's day before it begins falls away when the student withdraws before it begins, also if the semester was locked in between. Once a sum is below 0 by a corrected mark, a small added adjustment still shows 0, so `expected` does not stop a second click there. The School admin can still change a term's dates under a semester lock (as for conduct), which may move an activity into another term.

## Deviations (Part B)

- **Points of an activity**: the plan names no screen that sets them, so the form of a draft gains "Điểm hoạt động" and "Số buổi cần có mặt", and the page of an activity shows them; without that every activity is worth 0.
- **Adjustments**: the plan names no screen. "Sửa điểm" is on a participant's row of the activity's page, for who manages it, once a session has come; not on the conduct sheet, which gains only its line, and not for a student who left or withdrew. What is sent is over the points the dialog opened with; points that change meanwhile stop it.
- **One more read**: `GET activities/<id>/registrations/<registration>/points/` {student, sessions_present, sessions_needed, points}, with `activity.manage` as the adjustment itself. The lists of a class have no points of a term that has not begun, move with a student who changes class, and need a term id that a homeroom teacher of Primary or Preschool cannot read.
- **The link to a session's sheet** shows from the session's day, to who reads the whole activity (`own_class_only` is false): the API has no field for `activity.take_attendance`.
- **The sheet** shows a student of a locked semester without sending them, and keeps a draft on the device as the other attendance screens do; signing out counts it.
- **The conduct sheet** has the line, and a note that points do not rate conduct, only once somebody in the class took part in the term, and only for who may read the points. If they cannot be read it says so, and conduct is rated as before.
- **Student and Guardian** read "Có mặt x/y buổi, n điểm hoạt động." from the first session attended: 0 may mean attendance not taken yet.

## Checks

As slice 1, and: a mark before the day, after 14 days, of someone not accepted; the session after a withdrawal; sessions needed; adjustments to below 0; the lock; two terms; a class change; conduct's answers unchanged; roles; School B; query counts.

## Not in this slice

Points by rank or prize; certificates; a School-wide list of points; points from anything but activities.
