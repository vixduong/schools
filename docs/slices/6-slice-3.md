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

## Deviations (Part A)

### For the owner to confirm

- **A measurement has both figures.** The plan gives two ranges and no "or null": weight alone, as nurseries may take between two measurings, is refused (`growth_has_both_figures`).
- **The child's record names the child in the log of reads.** The plan wants it logged "as sensitive details are now", with the student; health notes are logged without. Every opening by staff is logged (`child_health.view`), of an empty record too, so an entry does not say that there is something in it. The School admin reads there whose record was opened, by whom and when. **From that they can infer which child has a condition**: a condition's own entry hides the child, but it stands beside the opening of the child's record by the same person at the same time (a teacher opens the record, then writes, accepts or ends). What the condition is stays hidden. Logging the opening on the class, without the child, as health notes, would close this, and the log would no longer say whose record was read.
- **A child who moves up to another Level, or leaves**: their record is opened by the principal board alone, no longer by a teacher. The Guardians read it while the child is at the School.

### Choices

- **What is in force now is shown, on whichever day's sheet.** `from_on` never lies ahead (`healthcondition_not_in_the_future`): a slip in the year would hold an allergy back.
- **`conditions` on the attendance and the log sheet** is null for a child whose health the member does not read (one who has left the class since, or enters it later): that is not "no allergy". The meal is a part of the log, so there is no third screen; the menu's (slice 6) is still to come.
- **Logged once per person, class and day** is an action of its own, `child_health.view_marks` on the class, when there was a mark to show; the day is the day of reading.
- **Two columns more**: `accepted_by` (null: proposed) and `ended_by`. `ended_on` is the first day that no longer counts, and the database sets it to today, as for a Collector.
- **`corrects` on a condition too**: the new row and the end of the old one are one step, so no screen is without the allergy in between. Only of one in force, by staff.
- **Endpoints the plan leaves out or shortens**: `POST preschool/conditions/<id>/accept/` beside `preschool/conditions/<id>/end/`. Both answer 204; again, they change nothing. For who has no right on the child they are a 404, as for a condition that does not exist.
- **`child_health.propose`** (new, ✔ linked Guardian): no row of the matrix let a Guardian tell the School something of the child's health. A Guardian neither ends nor corrects: they add, and staff end. The portal does not say which Guardian wrote a condition; staff see the name.
- **What a Guardian said stays in force when their link ends**, and the same words twice are both shown: nothing holds an allergy back.
- **Growth, one per child and day** (`growth_once_per_student_day`), written up to 7 days after it. A correction is of the same child and day and names the measurement that counts; it has no limit of days, for a slip is often found at the next measuring. The class's sheet takes 7 days for both, the child's own endpoint corrects older ones.
- **A correction without figures takes a measurement back**, one of another child or day; it stays on show as such, to the family too.
- **The class's PUT** takes the measurements of any of its children: who was not measured is left out or sent empty. `expected` is the `id` of the measurement the client saw. One decimal is kept; two are refused, not rounded.
- **Hidden from the audit log**: the child, kind and words of a condition; the child and the figures of a measurement (but see the log of reads, above).
- **What the database refuses it writes to its own log**: the API asks the rule first (`health_condition_refusal`, `growth_refusal`); the class's PUT checks the class list and what stands under the same locks.
- **Reads by the family** are not logged, as for health notes.
- **Going back** to before this slice stops while an age group exists, as slice 1's.

### Known limits

- **A wrong figure inside the range** (98.0 for 89.0, or pounds for kilograms) is taken by the API, which compares with no other measurement; the screen asks (Part B).
- **A Guardian's proposal is in the audit log with the Guardian as its actor**, so the School admin can tell whose child it is of, though the entry names neither the child nor a word: as a medicine request.
- **A child in no Preschool class today** (before the first day, or between two school years) gets no new condition; what there is stays.
- **Two readings of one person at the same moment** can both be the first of the day, and leave two entries.
- **For Part B**: `can_write` on the record is the member's right alone: for a child who has left or moved up the board has it, and a new condition is refused all the same. `capabilities` gives `child_health.*` to every homeroom teacher and `child_health.propose` to every Guardian, whatever the Level, as for the daily log.

## Deviations (Part B)

### For the owner to confirm

- **When a figure is asked about** ("Xem lại số vừa nhập"): a height more than 1 cm below the last one, or more than 3 cm and 1 cm a month above it; a weight away by more than 0.5 kg plus 10%, with 0.3 kg a month more when it rises. These bounds are ours, meant to catch slips (98 for 89, pounds, another child's row), not from a medical source. The screen asks, says nothing of the child's growth, and a second press saves. A child with no measurement before is not asked about.
- **A Guardian cannot take back what they told the School**: the API has no way to. The dialog says so before sending. It also says that the class sees it when its page is opened or read again (every 5 minutes, not at once), and to call the teacher when the child is about to eat or take medicine.

### Choices

- **Two pages**: `/classes/<id>/growth/<day>` (measuring the class) and `/students/<id>/health` (the record). The class's day page leads to the first, and the first to each record. No menu does, so the board has no way in the app to the record of a child who has left but the address.
- **The class's sheet has each child's last measurement** before its day (`last`: day, height, weight; as it stands, one taken back passed over), read in one query with the right of the sheet. The screen compares with it, and saving opens no child's record. A sheet that shows only such earlier figures is a read too: an entry (`child_health.view`) on the class, as with figures of the day.
- **A first measurement is written on the class sheet alone**; the record corrects or takes back.
- **The marks are on the pick-up tab and in the dialog that records a medicine too.** They are not on the sheet of measurements.
- **How old the marks are**: the day's page says when they were read and reads them again every 5 minutes and when the dialog of a medicine opens. While the dialog has them read again it says so. A failed reading, no connection, or 15 minutes without one is said in words. A child whose `conditions` is null, or a member who may not read them, is told apart from "no allergy".
- **An empty record is not "no allergy"**: it says that the School has written nothing and that the child may still have one.
- **The record is not read again when the page is come back to**: every reading is an entry in the log. The page says when it was read.
- **After an end or an acceptance the record is read again**: the 204 does not tell whether anything changed.
- **Typed figures are kept in a draft, by the child's number**, and counted at sign-out; typed words of health are in no draft, and closing asks first.
- **The lines** have one ink, the range of the figures in words, an axis of at least 5 cm or 2 kg (ours, so that 200 g is not drawn steep), and the table under them; a measurement taken back is in the table alone.
