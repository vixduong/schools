# Phase 6, slice 6: Guardian portal for Preschool

Slice 6 of `docs/phase-6.md` (design notes and decisions M1 to M7 there). Standing rules: `backend/CODING_STANDARDS.md`, `frontend/CODING_STANDARDS.md`, `docs/slices/README.md`, `docs/roles.md`. Builds on slices 1 to 5 and the portal.

Two parts, each committed on its own: **Part A, backend**, then **Part B, frontend**.

Done when a Guardian with a child in Preschool and one in Primary sees each in its own form.

## What

- The portal's child answer gains `form` (`preschool`, `primary`, `secondary`) from the class of today or the last one. The page of a Preschool child has: **Hôm nay** (attendance, arrival, the sent log, health notes, medicine, hand-over), **Đánh giá** (released stages, notes for the family), **Sức khỏe** (conditions, growth), **Đón trẻ** (collectors, permissions), **Thực đơn**, notices, leave requests, activities. No scores, timetable, conduct, report card.
- **The `form` decides the page, not `today/`.** Until then (slice 3) the page takes a child for a Preschool one when `today/` answers with `day_attendance`. When `today/` fails, health, pick-up and medicine are missing and the scores of another Level are offered; the page only says that these parts may be missing.
- **`Menu`** (tenant): `on`, `meal` (`breakfast`, `lunch`, `snack`), `text` (at most 500); by the principal board for the School (M6), a week at a time; read by Preschool staff and Guardians. An allergy is not matched with a menu's words: the screen would then be trusted to have caught them all.
- A child who moves from Preschool to Primary in the same School keeps the Preschool years readable to the Guardians by year; after leaving, the rule in `docs/roles.md`: health, collectors and permissions end with the leaving, stages and attendance stay until the year's end.
- One request for the first screen, or a fixed number; nothing of another child.

## Checks

1. `make check` green; new tests seen failing first.
2. Backend: two children in two forms; a child who changed Level between years; ended link; left; before the first log; the JSON of each block against a list of its fields; School B; query counts.
3. Frontend tests per state; screenshots at 375, 768 and desktop, light and dark, viewed. The page of the Primary and the secondary child unchanged.

## Not in this slice

Messages between Guardian and teacher; photo albums; an app; meal booking and fees.

## Deviations (Part A)

### For the owner to confirm

- **The notes for the family end with the leaving.** The plan keeps "stages and attendance" until the year's end and does not name the notes: `notes` is then empty, as if there were none.
- **A subject teacher of a Preschool class** (music, English) does not read the menu: "Preschool staff" is taken as the homeroom teachers, which every teacher of the class is (M1), and the principal board. The School admin does not read it either.

### Choices

- **The first screen is a fixed number of requests, not one.** The screens of slices 2 and 5 read these answers already, and each has a gate of its own (a barred Guardian is refused the pick-up and nothing else). After `children/`, under `children/<id>/`, they are: `today/`, `days/`, `medicine/` and `handovers/` (Hôm nay); `observations/` (Đánh giá); `health/` (Sức khỏe); `collectors/` and `day-permissions/` (Đón trẻ); `menu/` (Thực đơn). Notices, leave requests and activities are the requests of every child. The queries of each do not grow with days, children or years, and the fields of each are held against a list (`preschool/tests/test_portal_api.py`).
- **`form`** is in `children/` alone. The class of today, or else the last one that has begun, gives it: a class change or next year's class recorded ahead changes nothing before its first day.
- **By year**: `observations/?year=` gives one School year, by default the latest the child was in the Preschool, and gains `year` and `years`, those years, the latest first. Before, it gave all years at once. A year that is not one of them is 400 `unknown`. New: `attendance/?year=`, the same with `days` ({on, status, arrived_at}); by `today/` a year would take a request per day.
- **After leaving** the School from the Preschool, until that School year ends, `observations/` and `attendance/` answer, of all the child's Preschool years. A child who left from Primary or secondary opens none of them again: both are a 404 (`docs/roles.md`). `today/` answers as before, without a mark. Every other answer above is a 404.
- **`day_attendance.view`** is an action of its own on the row "See attendance". Were `attendance.view` itself kept after leaving, a secondary child who left would show their marks again.
- **`Menu`** has a row per day and meal, with `by` and `at` beside the plan's fields. `GET/PUT preschool/menu/?week=` takes any day of the week, Monday to Sunday. A PUT names the meals it changes and leaves the others; a blank text takes one away, and the row stays. Each meal is sent with `expected`, the text it was written over (blank for none): when another text stands by then, the answer is 400 with `expected` `changed_meanwhile` for that meal, by its place in `meals`, and nothing is saved. Two saves at once take turns. Past and later weeks can be written too.
- **`menu.write`** (new row in the matrix): ✔ principal board, 👁 homeroom teachers (of a Preschool class: the view asks the Level), 👁 linked Guardians. The portal's `children/<id>/menu/?week=` is a 404 for a child of another form, and after leaving.
- **Not in the audit log**: a menu is not about a person. Its row says who wrote it last.
- **Going back** to before this slice stops while an age group exists, as slice 1's, or a meal that is not blank.

### For Part B

- A child in another Level keeps the Preschool years: `years` of `observations/` is not empty for them, and says so without another request.
- A child who left has `form` and `left`: with the form `preschool` ask only for `observations/` and `attendance/`, with another for neither.
- `capabilities` gives `menu.write` to every homeroom teacher and Guardian, whatever the Level, as for the daily log.

## Deviations (Part B)

### For the owner to confirm

- **The page of a Primary or secondary child gains one block**, "Những năm học mầm non", for a child who has such years. To know, the page of every such child who has not left sends one more request (`observations/`), and says so when it fails. Kept as built after the review (the plan keeps those years readable). A typed leave request there asks before it goes; nothing else on it changes.

### Choices

- **Eight tabs** in the page of a Preschool child: Hôm nay, Đánh giá, Sức khỏe, Đón trẻ, Thực đơn, Thông báo, Xin nghỉ, Hoạt động; two rows of four on a phone. The child and the part are in the address (`/guardian?child=&part=`), for every Level the child.
- **"Cần xem hôm nay"** stands above the tabs in every part: a medicine of today not recorded as given, or that the School gives no more (its sender is no Guardian now), a health note of today, a hand-over put right today, a pick-up permission not used, an activity a Guardian can still agree to, unread notices; a medicine or leave request refused after another part was opened; and each of these, and the attendance of today, that could not be read. It asks for permissions, activities and notices with the first screen, beside the four of Hôm nay.
- **Hand-over**: Hôm nay has the one of today; the list of 30 days stays in Đón trẻ.
- **Attendance by year** is in Đánh giá, under the year chosen there.
- **After leaving**: no tabs; Đánh giá for a Preschool child, and notices.
- **Typed text**: a medicine request and a leave request stay while the part changes. The forms of Sức khỏe and Đón trẻ do not stay: the page asks before they go. It asks too before a medicine or leave request is lost with the child or the page.
- **The attendance of today** counts while its `on` is today: a page left open past midnight reads it again every 30 seconds until it is.
- **Two people who write one meal**: the second save is refused, the week read again, and each of the two texts can be kept.
- **The menu page** is `/setup/menu?week=`: for the principal board under Thiết lập, for Preschool homeroom teachers a link on the first page, to read. What is typed is not kept as a draft: the page asks before it is left.
