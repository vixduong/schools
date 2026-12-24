# Phase 6, slice 5: Pick-up

Slice 5 of `docs/phase-6.md` (design notes and decisions M1 to M7 there). Standing rules: `backend/CODING_STANDARDS.md`, `frontend/CODING_STANDARDS.md`, `docs/slices/README.md`, `docs/roles.md`. Builds on slice 1.

Two parts, each committed on its own: **Part A, backend**, then **Part B, frontend**. Part A gets the review's security focus: a child handed to the wrong person is this slice's failure.

Done when a person not on the list cannot be recorded as the collector without a Guardian's permission for that day.

## Model (app `preschool`)

- **`Collector`**: `student`, `name`, `relation`, `phone`, `photo` (optional; an adult's, re-encoded, M5), `added_by` (Guardian linked today, or homeroom teacher on a Guardian's word), `from_on`, `ended_on`, `ended_by`. Its words never change: a new row for a new phone. A linked Guardian with `may_collect` is one without a row: say in the deviations what the link holds today, and add nothing to it but this.
- **`PickupBar`**: `student`, `who` (words), `document` (a file, optional), `from_on`, `ended_on`, by the principal board only: shown in red above the list. The app records what the School decided; it does not judge custody.
- **`DayPermission`** (append-only): `student`, `on` (today or later, at most 14 days ahead), `name`, `phone`, `given_by` (Guardian linked), withdrawable until used.
- **`HandOver`** (append-only): `student`, `on`, `time`, exactly one of `guardian`, `collector`, `permission` (check), `by`, `corrects`. Trigger `handover_may_collect`: the one named belongs to the child and is in force on that day; the child is present today and not already handed over (one in force per child x day, race tested).
- Audited with names and phones hidden. RLS.

## Permissions, API, screen

- `pickup.record` ✔ homeroom own class, 👁 principal board; `pickup.manage` ✔ Guardian linked, ✔ homeroom own class; `pickup.bar` ✔ principal board, 👁 homeroom own class. A Guardian does not see bars, and a bar on them says only that the School must be asked.
- `GET classes/<id>/days/<date>/pickup/`, `POST …/pickup/` {student, guardian | collector | permission}; portal: `GET/POST children/<id>/collectors/`, `/end/`, `POST children/<id>/day-permissions/`, `/withdraw/`, `GET children/<id>/handovers/`.
- The class at the door: a child's card opens to the people who may collect, with photo and phone; one tap and a confirmation. Who is left stands on top. No connection: nothing is recorded, and the screen says so.

## Checks

As slice 2, and: a collector of another child, ended yesterday, starting tomorrow; a permission of another day, used twice, withdrawn at the same moment; a barred Guardian; two teachers at once; a correction; photos readable by the class's staff and the family only; an ended link's collectors (still valid: say so to the family's other Guardians).

## Not in this slice

QR codes; face matching; the school bus; notices on hand-over; late fees.
