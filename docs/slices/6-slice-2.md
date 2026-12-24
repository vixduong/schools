# Phase 6, slice 2: Daily log

Slice 2 of `docs/phase-6.md` (design notes and decisions M1 to M7 there). Standing rules: `backend/CODING_STANDARDS.md`, `frontend/CODING_STANDARDS.md`, `docs/slices/README.md`, `docs/roles.md`. Builds on slice 1.

Two parts, each committed on its own: **Part A, backend**, then **Part B, frontend**. Part A gets the review's security focus: health notes and medicine.

Done when a teacher fills a class of 30 in one screen, a Guardian sees their child's day once it is sent, and a medicine request shows who gave it and when.

## Model (app `preschool`)

- **`DayLog`** (tenant): `student`, `school_class`, `on`, `meal` (`all`, `most`, `some`, `none`, or blank), `sleep_minutes` (0 to 300, or null), `toilet` (`normal`, `unusual`, or blank), `mood` (`happy`, `calm`, `upset`, or blank), `note` (to the Guardian, at most 500), `by`, `at`. Unique student x day; editable until the class's day is sent.
- **`DayLogRelease`** (append-only): `school_class`, `on`, `by`, `at`: from then Guardians see that day's logs. After it, a change is a **`DayLogCorrection`** (append-only: the log, the new values, by, at): the family sees the latest and that it was corrected.
- **`HealthNote`** (append-only): `student`, `on`, `time`, `text` (at most 1,000), `corrects` (an earlier one of the child), `by`. Shown to the Guardian at once, never waiting for the release.
- **`MedicineRequest`**: `student`, `guardian` (linked today), `from_on`, `to_on` (at most 14 days), `medicine`, `dose`, `when_to_give` (in words), `status` (`open`, `withdrawn`). Its words never change; a mistake is withdrawn and sent again. **`MedicineGiven`** (append-only): `request`, `on`, `time`, `by`, `note`: only in the period, on a day the child is present (trigger), never after a withdrawal.
- Triggers: the child in the class on the day, day not to come, at most 7 days ago. Audited with every text hidden. RLS on all.

## Permissions

`day_log.write` ✔ homeroom own class; 👁 principal board. `child_health.view` (new; sensitive): 👁 homeroom own class, 👁 principal board, 👁 linked Guardian; `child_health.write` ✔ homeroom own class, ✔ principal board (M3). `medicine.request` ✔ Guardian linked. The School admin sees none.

## API and screen

- `GET/PUT classes/<id>/days/<date>/log/` (all or nothing, `expected`), `POST …/send/`; `POST students/<id>/health-notes/`; `GET classes/<id>/days/<date>/medicine/`, `POST medicine/<id>/given/`. Portal: `GET children/<id>/days/?month=`, `GET/POST children/<id>/medicine/`, `/withdraw/`.
- The class screen: a row per present child, one tap sets a value for all and the exceptions are changed one by one; what is to be given today stands above it, with times. **Gửi phụ huynh** says how many rows are empty.

## Checks

1. `make check` green; new tests seen failing first.
2. Backend: before and after sending; corrections; a health note never in the audit, a notice or a log line; medicine: outside the period, an absent child, twice at once, withdrawn between; an ended link; the other parent; roles; School B; RLS; query counts for 30 children.
3. Frontend tests per state; screenshots at 375, 768 and desktop, light and dark, viewed.

## Not in this slice

Photos; reminders at a time; advice on medicine; incidents with witnesses; push notices.
