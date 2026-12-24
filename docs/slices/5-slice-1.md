# Phase 5, slice 1: Activities and registration

Slice 1 of `docs/phase-5.md` (design notes and decisions A1 to A6 there). Standing rules: `backend/CODING_STANDARDS.md`, `frontend/CODING_STANDARDS.md`, `docs/slices/README.md`, `docs/roles.md`. Builds on enrollment, Guardian links and the portal.

Two parts, each committed on its own: **Part A, backend**, then **Part B, frontend**.

Done when two registrations at once for the last place give one place and one on the waiting list, and a student whose Guardian has not agreed is never on the list of participants.

## Terms (`GLOSSARY.md`)

- **Activity**: an extracurricular event or club of the School or of one class, with sessions.
- **Registration**: one student's request to take part, and what became of it.
- **Consent**: a Guardian's agreement to one registration, with the text agreed to.

## Model (new app `activities`)

- **`Activity`** (tenant): `school_year`, `school_class` (null: the whole School), `title` (at most 150), `description` (plain text, at most 5,000), `place`, `capacity` (1 to 5,000, or null), `grades` (list of Grade numbers, empty: all), `needs_consent` (default true), `consent_text` (not blank when needed), `off_grounds` (leaves the School's grounds: then consent is needed, check `activity_off_grounds_needs_consent`; decision A2), `registers_until` (date), `lead` (Membership: the person in charge), `status` (`draft`, `open`, `closed`, `cancelled`), `made_by`. Once `open`: `school_class`, `grades`, `needs_consent`, `consent_text` and `off_grounds` do not change, and `capacity` does not go below the places taken (trigger `activity_frozen`). `cancelled` is final and has a reason.
- **`ActivitySession`**: `activity`, `on`, `starts_at`, `ends_at` (check: after start); at least one before opening (view and trigger).
- **`Registration`**: `activity`, `student`, `status`, `asked_by` (Membership), `asked_at`. One per activity x student (unique); asking again after a withdrawal uses the same row at the back of the queue. Status:
  - `awaiting_consent` → `waiting` or `accepted`; `accepted` → `withdrawn`, `removed`; `waiting` → `accepted`, `withdrawn`, `removed`; `withdrawn` → asked again.
  - `accepted` needs a place, and a consent in force where the activity asks for it. Trigger `registration_rules`: takes the activity row FOR UPDATE first, checks the status moves, the place, the consent, that the activity is open and its date not past (the School's day), and that the student is in a class of the activity's class or Grades today.
- **`RegistrationStep`** (append-only): each move: from, to, by, at, reason. Written by the trigger.
- **`ActivityConsent`** (append-only): `registration`, `guardian` (Membership), `given` (bool), `text` (copied from the activity), `at`; the latest row counts. Only a Guardian linked to the student today (trigger `activityconsent_giver_may`).
- When a place is freed the first in the queue (`asked_at`, id) is accepted in the same transaction, in one SQL function `activity_fill(activity)` that withdrawal, removal and a raised capacity all call.
- Withdrawing consent before the first session withdraws the registration; after it, the lead is told on the screen and the row stays with the consent withdrawn.
- A student who leaves the School or the class of the activity: their registration is shown as "đã rời lớp" and their place freed by the next `activity_fill` (worked out from the enrollment, no job).
- Audited: all but the steps, with `description`, `consent_text`, `text`, `reason` hidden. RLS on all.

## Permissions

| Action | Who |
|---|---|
| `activity.manage` **Make and run activities** | ✔ principal board (School), ✔ homeroom teacher own class; the lead edits nothing but takes attendance (slice 2) |
| `activity.view_participants` **See an activity's participants** | 👁 principal board, 👁 homeroom teacher own class's students, 👁 the lead of it |
| `activity.register` **Register for an activity** | ✔ student self, ✔ Guardian linked |
| `activity.consent` **Agree to a registration** | ✔ Guardian linked |

`class_activities.view` (roles.md, "Class-level reads") covers seeing the activities of a class one is or was in; whole-School ones are seen by every student at the School and their Guardians. The School admin sees none. The post-leave rule is roles.md's.

## API

- Setup: `GET/POST activities/`, `GET/PATCH activities/<id>/`, `POST …/open/`, `/close/`, `/cancel/` {reason}, `GET …/registrations/` (names, class, status, consent; no contact details), `POST …/registrations/<id>/remove/` {reason}. `GET activities/leads/`: whom one may put in charge, id and name of the staff in force, the same list for the principal board and a homeroom teacher; 403 for who makes no activity. Editing takes `expected` (the pattern of the other editors) or refuses `changed_meanwhile`.
- Portal: `GET children/<id>/activities/` (open ones they may join, and theirs), `POST children/<id>/activities/<activity>/register/`, `/withdraw/`, `/consent/` {given, text_sha256}: what was shown is what is agreed to. Another's child: 404.
- A Guardian who registers and agrees does both in one request (`consent: {text_sha256}`).
- The answer says the status and, when waiting, the place in the queue; never other students' names. A family reads why an activity was cancelled (`cancel_reason`) and why the child was removed (`reason`).

## Screen (Part B)

- `/activities` for staff: list by status, an editor, the participants with counts ("18/20 chỗ, 3 đang chờ, 2 chờ phụ huynh đồng ý"), remove, close, cancel.
- Student and Guardian: block **Hoạt động** on their page: what is open, until when, places left; **Đăng ký**; for a Guardian the consent text and **Đồng ý**; **Rút đăng ký**; each status in words.

## Deviations (Part A)

- **More moves**: `awaiting_consent` → `withdrawn` and `removed` are allowed too (a family changes its mind before agreeing). `removed` is final. `closed` does not open again; a draft may be cancelled.
- **Open and the last day** hold for asking and for agreeing, not for a withdrawal, a removal or a place from the queue: the queue still moves in a closed activity and after the last day, never in a cancelled one.
- **Asking again needs a new consent**: only one given since the student last asked counts.
- **A student who left**: `activity_fill` moves an accepted one to `withdrawn` and passes over a waiting one. The answers say `left`, and the counts leave them out at once. A continuing student between two school years has not left.
- **Consent taken back after the first session** keeps only a participant; one who still waits is withdrawn.
- **One path to a place**: only `activity_fill` accepts, called by triggers. An agreement goes through `waiting`, so it makes two steps; the `by` of a step is the member whose act it followed.
- **Added columns**: `Activity.cancel_reason` and `Registration.reason` (of a removal). An activity of one class has no `grades`. `school_year` is frozen once open too, and a session is removed only from a draft.
- **The lead** holds a Role Assignment in force when chosen, and is whoever makes the activity when left out. A lead whose assignments have ended sees nothing.
- **`expected`** is `revision`, a digest of what an edit may change and of the sessions; there is no version column. The portal gives `consent_text_sha256` to send back.
- **Who sees which (staff)**: the principal board all; a homeroom teacher those of the own class and the whole-School ones that are not drafts; the lead the own ones. Subject teachers and group leaders who lead none get an empty list, though `class_activities.view` would let them read a class's: no screen asks for it yet.
- **The portal list** leaves out an open activity after its last day, unless the child asked for it.

## Part A review fixes (migration `activities/0003`)

- **A leave between two school years** is a status event with no enrollment behind it: the year's end counts only while the latest event up to today is absent or `studying`. A leave in the year still counts through its last day, as the enrollment does. On the day of a leave in the break itself the activity already says `left`, while the engine (`left_on`, events before today) still lets the family in until the next day.
- **Lock order**: the activity, then the school years FOR KEY SHARE (all of the School's: any enrollment of a student is held), the student FOR KEY SHARE, the enrollments FOR SHARE; for a consent then the Membership FOR KEY SHARE and the Guardian link (`0004`: until then the student came after them, and a Guardian redeeming their child's invitation could deadlock with their own consent). It is all in `activity_holds`, since who asks holds an enrollment before the queue moves. Left: a fill over several students takes them in the order they asked, an import in the order of their ids, so the two may still deadlock; the database ends one of the two and nothing is half done.
- **Open, close and cancel** ask for the right again on the locked activity: a draft may have moved to another class.
- **Decided**: a homeroom teacher chooses the lead of a class activity from the School's active staff; families read the reason of a cancellation and of a removal, and the forms say so.

## Part B, as built

- **Screens**: `/activities` (by status), `/activities/new`, `/activities/$activityId` (the activity, its participants, edit, open, close, cancel, take off); the block "Hoạt động" on `/guardian`, for a student and for a Guardian.
- **In the header**: "Hoạt động" for whoever makes activities, and for other staff once there is one for them (they may be put in charge of one). The principal board has eight links with it: up to `2xl` they take a row of their own.
- **Counts** leave out what is nobody, and without a capacity read "4 học sinh tham gia". A homeroom teacher who sees only the own class's students is told so: the API says it (`own_class_only`), the screen does not count.
- **Places left**, for a family, are without those the queue is about to take.
- **A refusal** (closed, cancelled or over meanwhile) often takes the activity off the family's list: the message, and an open dialog, stay in the block and name the activity.
- **A student who left** reads as such, for families and staff, also once the queue has withdrawn them.
- **For which Grades** a family is not told: `ChildActivity` does not have it, so the block names a class or nothing.
- **A Guardian's agreement** is taken back by withdrawing the registration; there is no button of its own for it, and a registration whose agreement was taken back through the API says so in words.
- **The editor** keeps no draft in the browser and does not ask before the page is left. What an opened activity no longer lets change is said, not shown as closed fields.

## Checks

1. `make check` green; new tests seen failing first.
2. Backend: every status move, allowed and refused, by API and by direct write as the app role; two at once for the last place; a withdrawal while another asks; capacity raised; consent missing, given, withdrawn, by an unlinked or ended Guardian, over a changed text; the deadline day; another class, Grade, School; student left; roles; audit without texts; RLS; query counts.
3. Frontend tests per state; screenshots at 375, 768 and desktop, light and dark, viewed.

## Not in this slice

Attendance and points (slice 2); fees; notices on a change of status (the lists show it); files and photos; teams; repeating sessions made by a rule.
