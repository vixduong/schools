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

## Deviations (Part A)

### Choices

- **The Guardian has a cell in the `day_log.write` row**, 👁 linked, once released: the plan names none, and every read goes through the engine (as "Rate conduct").
- **Staff read health notes on the class's day**: the plan has a POST only. `GET …/log/` gives each child's notes of that day, by `child_health.view` on the child: a class the child has left since reads the log it wrote, and no health note or medicine.
- **Every value of a log is hidden from the audit log**, not the note alone: `toilet` is health data, and the School admin reads the log. Audited are a change of a draft (as day attendance: the first writing says who and when in its row), every correction, sending, health note, request, withdrawal and giving. Of health notes and requests the child is hidden too, as staff reads do not name one.
- **Staff reads are logged** as `child_health.view` on the class with the day, no child named, only when there was a note or a request to read.
- **What the database refuses it writes to its own log, with the statement.** Health notes, requests and givings ask the rule first (`health_note_refusal`, `medicine_request_refusal`, `medicine_given_refusal`, which the triggers call too), under the same locks; the daily log checks the class list and what was sent under its locks.
- **A PUT takes the logs of any children of the class that day**: an absent child has none, so nobody is missing. An empty row leaves no log. The sheet carries each child's `attendance`, which is how the screen leaves the absent ones out; a log of a child marked absent is not refused.
- **`expected`** is the `at` of the log or of its latest correction. **`sent`** in the PUT is whether the client saw the day as sent: a teacher who still sees a draft would otherwise publish by saving (400 `{"sent": ["changed_meanwhile"]}`).
- **A child without a log when the day is sent** can still get a first one; the family sees it at once, and not as a correction.
- **A child whose class changed**, recorded after a log was written: the new class sees it and takes it over with its own save, as with day attendance, while the old class's day is not sent. A log is sent with the class that holds it. Once sent it stays there, and both classes correct it: each log on the sheet, and in the PUT, says by its own `sent` whether the family sees a change at once, whatever the sheet's day says.
- **Sending again** returns the day as it is. It makes no Notice.
- **Health notes**: `corrects` names a note of the same child that nothing corrects yet, so two teachers cannot both correct one. Both notes stay on show, the earlier one marked `corrected`, also when the correction is of another day.
- **A log sent blank and never corrected** is not shown to the family.
- **Times** (`healthnote`, `medicinegiven`) are refused when they have not come, with 5 minutes for a phone's clock.
- **Medicine is given once a day per request** (`medicinegiven_once_per_request_day`): "twice" cannot be told apart otherwise. A medicine to be given twice a day is two requests.
- **A giving is corrected as a health note is**: a new row (`corrects`, once) with the right day, hour, note, and `was_given` false for one recorded by mistake. It keeps the checks of the day, the hour, the period and the class, and asks nothing of the withdrawal, the attendance, the Guardian's link or the once a day. Staff and the family see the last row, marked `corrected`. A giving keeps the place of the day it was first recorded for: given there after all, it is corrected again, not recorded anew. One moved to another day is listed on both, and that day takes no first giving either.
- **The same words are open once for a day** (`medicinerequest_not_sent_twice`, over the days of both), by one parent or by both: it would be given twice.
- **When the sender's link has ended** and another Guardian asks for the same words on one of those days, the earlier request is withdrawn by that asking. The portal's `in_force` says that a request no longer holds.
- **A dose given before a withdrawal can still be recorded** (a default for the owner to review): `withdrawn_at` is the database's own time, and a giving with an earlier day and hour is accepted within the 7 days. So the class's list keeps a withdrawn request up to the day of its withdrawal, not in force.
- **A request counts for a day while its sender is a Guardian of the child on that day**: else `in_force` is false in the class's list and it is not given.
- **Any linked Guardian withdraws a request**: the one who sent it may no longer be one. The portal does not say who sent it; the teachers see the name.
- **Portal**: `days/?month=YYYY-MM` (default this month) gives the days with something to show, latest first. An unsent log leaves no trace in it. After the child has left it is a 404.
- **Going back** to before this slice stops while an age group exists, as slice 1's.

### Known limits

- **A request withdrawn after the day's dose and sent again** can be given again that day: once a day is counted per request. The class's list shows both, the first with its giving.
- **A child marked absent after medicine was recorded** keeps the record: attendance does not look at it.
- **Two requests for one medicine in other words** (one by each parent) are both given: the app does not compare words. The class's list shows them one under the other.
- **A log taken over by the new class at the very moment the old class sends its day**: one of two happens. The save is refused by `daylog_not_after_sending`, and the database's own log keeps the refused statement with the note; or the log ends up in the new class's day, unsent. The old class's row is not locked by the save.
- **The same words sent by both parents at the same moment**, for periods that start in different classes of the child (a class change already recorded for a later day): one is refused by the database (`medicinerequest_not_sent_twice`), whose own log keeps the refused statement with the words. The two take turns only on one class.
- **For Part B**: `capabilities` gives `day_log.write` and `child_health.*` to every homeroom teacher, and `medicine.request` to every Guardian, whatever the Level: the class's Grade tells, as for `day_attendance.take`. The database refuses the other Levels.

## Deviations (Part B)

- **One page for the class's day**, titled "Ngày của lớp": the medicine on top, then two tabs, "Điểm danh" and "Nhật ký". Both forms stay mounted, so going from one to the other loses nothing. No new link leads there: it is the day page teachers already open.
- **The log is read once its tab is opened, and nothing is polled**: every staff read of a health note or a request is audited. Another teacher's change shows at a save, a send, or a return to the page. The medicine says when it was read, and is read again when a giving is opened, when the attendance or the log is saved, and at a send: a stale list is how a second dose is given. A read that failed or waits for the network is said, and a day is not sent on one.
- **Which class**: the page shows log and medicine only once the day's sheet says that the class is Preschool; the Guardian's page only for a child whose `day_attendance` is given. Capabilities do not tell (Part A).
- **"Cả lớp"** fills only present children who have nothing in that field, and mends only those its own taps filled, while they are not saved: a field set by hand, or saved, is changed child by child. It waits, as Lưu does, while a draft is offered.
- **Rows** are of the present children, and of any other who has a log, a health note or typed text. Those without a mark are named or counted, here and before sending, as is an absent child who has a log.
- **Drafts are kept field by field**, with the text they were typed over: two teachers write different fields of one child side by side, and the same field asks which text to keep.
- **Text typed before the day was sent** needs a second press of Lưu, after the page says that the family sees it at once.
- **No draft for a health note, the note of a giving, or the Guardian's request**: they are of a child's health, and the device may be shared. Leaving with such text asks first, and so does going to the Guardian's other child. A log is kept as a draft, as attendance is, and sign-out warns of it and removes it.
- **The server takes the same health note twice.** After a lost answer the day is read again, and the note is sent again only if it is not there.
- **The day of a giving cannot be changed in the screen**, though the API allows it: only its hour, its note, and whether it was given at all. A note not touched goes when it was not given.
- **A giving mended as "not given" counts as still to give**, and giving it after all is a further correction (Part A keeps one first giving per day).
- **The principal board** records givings and health notes on the same page and only reads the log. No menu leads it there from its own pages.
- **The Guardian's page** shows the month's latest 3 days and 3 requests first, and the rest on a press.

### Known limits

- **A log held by the child's other class** is not named as such on the sheet.
- **A send says nothing of what a colleague saved in the last moment**: the dialog reads the day again when it opens, and the API's `send` takes no `expected`.
