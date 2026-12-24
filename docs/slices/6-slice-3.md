# Phase 6, slice 3: Health and growth

Slice 3 of `docs/phase-6.md` (design notes and decisions M1 to M7 there). Standing rules: `backend/CODING_STANDARDS.md`, `frontend/CODING_STANDARDS.md`, `docs/slices/README.md`, `docs/roles.md`. Builds on slice 2 (`child_health.view`, `child_health.write`).

Two parts, each committed on its own: **Part A, backend**, then **Part B, frontend**. Part A gets the review's security focus.

Done when an allergy shows on the meal and the log screens for the staff of that class and to nobody without the right.

## Model (app `preschool`)

- **`HealthCondition`**: `student`, `kind` (`allergy`, `condition`, `diet`), `what` (at most 200), `what_to_do` (at most 1,000), `from_on`, `ended_on`, `by`. Its words never change; an end is written once. **`Growth`** (append-only): `student`, `on`, `height_cm` (30.0 to 150.0), `weight_kg` (2.0 to 80.0), `corrects`, `by`. No index, no judgement, no comparison with other children.
- A Guardian proposes a condition (`proposed`), staff accept it; until then the class sees "phụ huynh báo, chưa xác nhận": an allergy is shown at once, never held back.
- **Reads of the full record are logged** (`sensitive_view`, as sensitive details are now); the class screens show `kind` and `what` and are logged once per person, class and day.
- Audited with the words and the figures hidden. RLS.

## API and screen

- `GET students/<id>/health/`, `POST …/conditions/`, `/end/`, `POST …/growth/`; `GET/PUT classes/<id>/growth/?on=` for measuring a whole class. Portal: `GET children/<id>/health/`, `POST …/conditions/`.
- A mark with words ("Dị ứng: trứng") beside the name on the attendance, log and meal screens; growth as a table and two lines over time (`dataviz`: no colour meaning).

## Checks

As slice 2, and: each reader and non-reader (a teacher of another class, the School admin, a former homeroom teacher, a Guardian whose link ended); the record of a child who changed class or left; the log of reads; that no list, export, notice or error message carries a condition.

## Not in this slice

WHO charts, BMI; vaccination; files from a doctor; a nurse role; health records of the other Levels.
