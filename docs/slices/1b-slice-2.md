# Phase 1b, slice 2: Semester lock

Slice 2 of `docs/phase-1b.md`. Standing rules: `backend/CODING_STANDARDS.md`, `frontend/CODING_STANDARDS.md`, `docs/slices/README.md`, `docs/roles.md`, `docs/design.md`. Builds on 1a slice 5 (gradebook workflow) and changes no rule of it.

Two parts, each committed on its own: **Part A, backend**, then **Part B, frontend** on Part A's regenerated client.

Done when the principal board locks a semester for a class; a lock is refused, naming the subjects, while a gradebook of the class is missing or not approved; a locked semester refuses every change to a gradebook; and an unlock keeps its reason and leaves an audit row.

## Terms (add to `GLOSSARY.md`)

- **Semester lock**: the principal board's closing of one term for one class. While it holds, no gradebook of that class and term is opened or changed and no conduct rating changes (slice 3). Unlocking needs the reopen duty and a reason.

## What a lock waits for

A gradebook row exists only once a teacher opens it, so "every existing gradebook is approved" would let a forgotten subject through. For a class and term, on the day `D = least(the School's today, the term's last day)`, each subject has one state:

| State | Meaning | Blocks |
|---|---|---|
| `approved` | its gradebook is approved | no |
| `draft`, `submitted` | its gradebook is not approved, and the subject is expected or the book holds a current score | yes |
| `not_opened` | expected, no gradebook | yes |
| `unused` | a draft with no current score of a subject that is not expected (opened by mistake; a gradebook is never deleted) | no |
| `not_taught` | in the Grade's subject load, no subject teacher for the class on D, no gradebook (an elective the class does not take, or a missing assignment) | no, shown |
| `no_load` | a subject teacher on D but no subject load for the Grade, so no gradebook can be opened | no, shown |

**Expected** = the Grade has a `SubjectLoad` for it in the year **and** a subject-teacher Role Assignment for subject x class is in force on D. The load alone is per Grade and over-counts Upper Secondary electives. The day D, not "any day of the term", so an assignment entered by mistake and ended does not block for ever. The teacher's Membership must be active only while D is the School's today: one who left after the term ended still counts. A current score is a cell's latest entry with a value or a result, so a cleared cell is none (SQL `gradebook_has_score`). A lock also needs at least one approved gradebook.

One SQL function, `semester_subjects(p_school, p_class, p_term)` returning `(subject_id, gradebook_id, state)`, holds the table; the trigger and the API both read it.

## Model (app `grades`, migrations `0007`, `0008`)

- **`SemesterLockStep`** (tenant, append-only: INSERT and SELECT only): `school_year`, `term`, `school_class`, `action` (`lock`, `unlock`), `by`, `at` (`db_default now()`), `reason` (≤ 500). The state is the latest step by id; no stored status. FKs: `(school, school_year, term)` and `(school, school_year, school_class)` as `Gradebook` has them, `by` composite.
- Checks: `semesterlockstep_action_is_known`; `semesterlockstep_reason_when_needed` (unlock: not blank; lock: blank).
- Trigger `semesterlockstep_rules` (BEFORE INSERT) takes the class row `FOR NO KEY UPDATE`, then refuses, each under its own constraint name (SQLSTATE 23514):
  - `semesterlockstep_in_turn`: a lock on a locked term, an unlock on one that is not;
  - `semesterlockstep_gradebooks_approved`: a lock while a subject blocks, or with no approved gradebook;
  - `semesterlockstep_earlier_term_open`: a lock while an earlier term of the year (ends before this one starts) has a gradebook of the class with a current score and is not locked: the year average reads both;
  - `semesterlockstep_later_term_locked`: an unlock while a later term of the year is locked for the class.
- SQL function `semester_is_locked(p_school, p_class, p_term)`: the term **or a later term of its year** is locked for the class (semester 1 is closed once semester 2 is, also in a School that started in semester 2 and never locked semester 1). Slice 3 calls it.
- Guards, each taking the class row `FOR SHARE` first (SQL `semester_hold` in those of `0008`), so they and a lock take turns: `gradebook_semester_open` (open), `gradebookstep_semester_open` (every step), `scoreentry_semester_open` (a score), `gradebookcolumn_semester_open` (a release) and `carriedresult_gradebook_open` (a carried result, for each book it reads). Triggers: `gradebook_lifecycle` is not replaced.
- Lock order: a write holds its gradebook, then the class; a lock holds the class and only reads gradebooks. No cycle. `scoreentry_semester_open` fires before `scoreentry_student_in_class` (by name), so the class is held before the enrollment: the other way round it deadlocks with a lock and the closing of a school year.
- Terms of one school year do not overlap (`term_no_overlap`, `schools` migration `0011`; 400 `{"constraint": [...]}`): "earlier" and "later" rely on it.
- **Audit**: `audit_row_change('reason')` on INSERT. The log says who unlocked which class and term and when; the reason stays on the append-only step, read by the principal board, because the School admin reads the log and must not read a reason about scores (rule of `GradebookStep`; `test_audit_privacy.py` is not changed).

## Permissions

Two rows after "Reopen a locked gradebook" in `docs/roles.md` and `matrix.py`, with their pinned lists in `test_matrix.py`:

| Action | Principal board | Others |
|---|---|---|
| Lock a semester for a class (`semester.lock`) | ✔ | ✘ |
| Unlock a locked semester (reason required, logged) (`semester.unlock`) | ✔ named by School (`Duty.REOPEN_GRADEBOOKS`) | ✘ |

## API (under `/api/setup/`)

- `GET semester-locks/?term=` (`semester.lock` on the School): every Lower or Upper Secondary class of the term's year by name: `school_class`, `class_name`, `locked` (its own latest step), `steps` (oldest first: action, by_name, at, reason), `subjects` (subject, subject_name, gradebook, state), `can` (`lock` / `unlock`: the member's action and the state it starts from, not completeness). A fixed number of queries for 30 classes. `term` missing or unknown: 400.
- `POST semester-locks/lock/` `{term, school_class}` and `POST semester-locks/unlock/` `{term, school_class, reason}`: the matrix action on the class (403), then 400 with `{"subjects": [{subject, subject_name, gradebook, state}]}` for the blocking ones, `{"status": ["wrong_state"]}`, `{"status": ["earlier_term_open"]}`, `{"status": ["later_term_locked"]}`, `{"status": ["no_gradebook"]}`, `{"reason": ["required"]}`, `{"term": ["not_in_class_year"]}`, or `{"constraint": [name]}`. Returns the class's entry. A class outside Lower and Upper Secondary: 400 `{"school_class": ["not_secondary"]}`.
- Gradebook detail gains `semester_locked`; `can` is empty while it is true. Under a lock: 400 `{"gradebook": ["semester_locked"]}` for open, a save, a release and carried results, `{"status": ["semester_locked"]}` for a step, before `not_draft` or `wrong_state`. A save, release, step or carried result that waited behind a lock answers the same.

## Screen (Part B)

- `/semester-locks`, nav link **Khóa học kỳ** for whoever holds `semester.lock`. `PageHead` with the gradebook drawing. A term picker (today's term, else the last one started). A table, one row per class: name; "12/13 sổ đã duyệt"; state (Đã khóa with who and when, or Chưa khóa); the action.
- A row opens its subjects: the blocking ones first, each with its state in words and a link to its gradebook; then `not_taught`, `no_load` and `unused` with one line saying they do not count and why.
- **Khóa** asks first (what it stops, that unlocking needs the named person and a reason). **Mở khóa** needs a reason (red outline), as Mở lại in `gradebook-steps.tsx`. A refused lock names the subjects in the dialog.
- A gradebook with `semester_locked` shows "Học kỳ đã khóa" beside its lifecycle chips.
- On a phone the table reads as a list; nothing scrolls sideways at 375 px.

## Checks

1. `make check` green; new tests seen failing first.
2. Backend `grades/tests/test_semester_locks.py`: every state of the table, through the API and by a direct INSERT as the app role; each named refusal; reopen and open under a lock; a lock and a reopen at the same time (two connections, one waits, the loser is refused); unlock's audit row exists and holds no reason; role table (School admin, homeroom, subject teacher, group leader, student, Guardian: 403; a board member without the duty locks and cannot unlock); School B's class is 400 or 404; query count fixed; migration reverses.
3. Frontend tests: lock, refused lock, unlock without and with a reason, no nav link without the action. Screenshots at 375, 768 and desktop, light and dark, viewed.

## Not in this slice

- Conduct (slice 3 adds its own guard and shows how many students are unrated before a lock).
- Locking many classes at once; a deadline; notifying anyone.
- A student who changed class between the semesters: unlocking the old class's semester 1 stays possible while the new class's semester 2 is locked. Results are frozen per student at issue (slice 6).
- A gradebook with scores of a subject the class does not take: it blocks until it is approved.

## Deviations (Part A)

- A `submitted` gradebook blocks a lock also when its subject is not expected and it holds no score entry (an empty class, or carried results only): the table names no state for it.
- A column release is guarded in the database as well as in the API, and a transfer's source School and document are not: neither was named.
- `earlier_term_open` and `later_term_locked` read the other term's own latest step (SQL `semester_own_lock`); a later term is one that starts after this one ends.
- `POST gradebooks/` under a lock still returns a gradebook that already exists (200); only a new one is refused. An open that meets a lock being committed may get `{"constraint": [...]}` with the guard's name instead of `semester_locked`.

## Deviations (Part B)

- A gradebook with `semester_locked` also takes no entry, no release and no carried result on screen (`can_enter` and `can_carry` say only who may), and the API's `semester_locked` codes have their own words for an open, a step and carried results that are refused. A save refused by the lock says so and that the typed cells stay in the draft on this machine; a refused release keeps the general words. The refetch shows the lock. The draft is offered only while the grid takes entries, and read again when it turns writable.
- The count "12/13 sổ đã duyệt" is over the subjects a lock counts (`approved`, `draft`, `submitted`, `not_opened`); a class with none reads "Chưa có môn nào cần duyệt". An opened row lists the blocking subjects, then the approved ones, then those that do not count.
- On a phone the count and the state sit under the class name, so no table part changes its `display`.
- An opened class lists the lock's history under its subjects, oldest first: Khóa or Mở khóa, who, when, and an unlock's reason (added after review; before, nothing showed it).
- While a lock or unlock request is in flight, its dialog cannot be closed (no Hủy, Esc or close button).
