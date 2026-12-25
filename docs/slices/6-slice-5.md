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

## Deviations (Part A)

### For the owner to confirm

- **A teacher lists somebody from the next day on** (`collector_by_the_school_from_tomorrow`). The plan lets a homeroom teacher add a Collector on a Guardian's word; from today on, a teacher at the door could list a stranger and hand the child over two taps later. For the same day there is a Guardian's permission.
- **A bar can name a Guardian** (`PickupBar.guardian`, may be empty). The plan has `who` in words, and also "a bar on them": words cannot be held to. While such a bar is in force the Guardian does not collect, lists nobody, takes nobody off, gives no permission and reads nothing of it; their permissions do not count, **nor do the Collectors they listed**. To let such a Collector come again, another Guardian takes the row off the list and adds a new one: the old one still holds the phone (`collector_once_on_the_list`), as an open permission does. A bar in words alone is shown and refuses nobody: if that person is on the list, a homeroom teacher takes them off.
- **Who is named is asked too**, by phone: a Collector or a permission with the account phone of a Guardian who may not collect the child, linked now or before, is refused at the hand-over, whoever named them. The list and the permission themselves are taken, and the family is told to ask the School. By name alone nothing is refused: the sheet marks who is called like somebody barred (`same_name_as_barred`).
- **Photos and documents have no end.** The photo of somebody taken off the list and the document of an ended bar stay in storage, served to nobody and only to the class's staff and the board. How long does the School keep them, and who deletes them?
- **`GuardianLink.may_collect`** (new, default true): the link held no such thing, only the relation and the period. The School admin sets it with the other fields of the link. False does what a bar on that Guardian does, and the family is told the same; it goes on after the link has ended, by the latest link, and a new link (an invitation too) starts with the last one's until the School admin says otherwise.

### Choices

- **Off the list means now**, on the same day: `ended_on` is the first day that no longer counts, for a Collector and for a bar, and the database sets it to today. A Guardian link keeps its own rule: it holds through its last day. A deactivated member does not collect on that day.
- **An ended link's Collectors** still count, and the family's list says `former_guardian`. An ended link's permissions do not.
- **A hand-over is recorded on the day itself**, with the database's clock, corrections too: the plan's POST has no time. No mark of attendance is as good as absent.
- **A correction** (`corrects` in the POST) names the hand-over in force of that child and day; one row corrects another once, so exactly one is in force. A permission is used once, also when its hand-over was corrected since. Both rows stay on show, to the family too.
- **A hand-over recorded by mistake is taken back** (`was_handed_over` false in the POST, with `corrects` and nobody named), as a medicine giving is: today, by any homeroom teacher of the class, also when the child was marked absent since. The child is to be collected again: the sheet's `hand_over` is empty and `taken_back` holds the row, with who and when; the family's list shows it too. The real hand-over names that row in `corrects` and is asked all that a first one is. A permission the mistake had used counts again, and can be withdrawn.
- **Every "this one may not"** is one answer, `handover_may_collect`: the screen reads the list again.
- **Endpoints the plan leaves out**: for the teachers `POST preschool/students/<id>/collectors/`, `collectors/<id>/end/`, `GET collectors/<id>/photo/`; for the board `POST students/<id>/pickup-bars/`, `pickup-bars/<id>/end/`, `GET pickup-bars/<id>/document/` (homeroom teachers too, each read logged); in the portal the photo and `GET day-permissions/`. The lists themselves are in the class's sheet, on the day itself only: another day shows who collected and no phone.
- **How far the portal looks**: `handovers/` the last 30 days, `day-permissions/` today and later, without those withdrawn.
- **Guardians' phones** are in the sheet for who sees "sensitive details" anyway; every reading of today's sheet is logged as `pickup.view` on the class. The portal shows no Guardian's phone to another.
- **The photo of somebody off the list** is served to nobody. A photo and a document go by the rights of today, and the browser keeps neither (`no-store`).
- **The same phone twice** on a child's list, or in two open permissions for a day, is refused, whatever the names: ending one would leave the other in force. Two people who share a phone are one row.
- **Names** are kept in one spelling (NFC, single spaces).
- **Phones** are Vietnamese mobile numbers, as an Account's.
- **What the database refuses it writes to its own log**: the API asks the rule first (`…_refusal`), so no refused statement carries a name.
- **Hidden from the audit log**: name, relation, phone, photo; of a bar the words, the document and the Guardian; of a hand-over whom it names. That a bar was entered for a child, by whom and when, is there.
- **Locks**: a hand-over takes the child FOR SHARE, then the day's mark, the row of the list or the permission, the Memberships of who answers for the person and of who has the phone named, their links. A change of a child's list, permissions or bars takes that one child FOR NO KEY UPDATE, so that it and a hand-over take turns; it takes no enrollment, which a class change holds while it waits for the child.
- **Going back** to before this slice stops while an age group exists, as slice 1's.

### Known limits

- **A barred Guardian whose account has only an email** is not recognised by phone when somebody else names them: the sheet still marks the same name, and refuses nothing.
- **Another account of the same person**: a barred Guardian who is linked again with a new phone is a new member, whom nothing ties to the bar. A homeroom teacher's printed code can do that; the bar has to name the new one.
- **A child marked absent after the hand-over** keeps the record: attendance does not look at it.
- **Yesterday's hand-over** cannot be added, corrected or taken back.

## Deviations (Part B)

### For the owner to confirm

- **A bar in words stops nobody, and the screen says so** ("Máy không tự chặn người này"): on the card and again beside the button that records the hand-over. It has only its words (`who`), a document and perhaps a Guardian: no field for the reason and no photo of the person, so the board writes the reason into the words.
- **`GuardianLink.may_collect` is set on a page of its own**, "Phụ huynh đón trẻ" under "Thiết lập" (`/setup/guardians`): the app had no screen with a student's Guardians. It lists the children of a Preschool class of this year with their Guardians of today; the School admin changes it, the board reads it. The School admin cannot read the bars of the board, so the page never says that somebody may collect: a Guardian not barred there is "Không bị chặn ở trang này". Each press reads the links again, and a link that has ended is not asked about.
- **Typed names and phones are kept in no draft**: they are of people who do not know the app, and the phone may be shared. Closing asks first; a session that ends loses them.

### Choices

- **A third tab, "Đón trẻ"**, on the class's day page. Unlike the other two it is not kept mounted: it is read each time it is opened, when a child's card opens and at each press that opens a question, each logged as `pickup.view`. Nothing is polled but the open question of a hand-over, once a minute.
- **How old the list is**: it says when it was read, has "Đọc lại", and says that it may be old after 5 minutes, without a connection, or when a reading failed. The open card says it too: on a phone the line above the list is out of sight.
- **A hand-over waits for a reading made after the press.** The child, the person and the warnings stay as they were pressed; when the reading says anything else of them, nothing can be confirmed: the question is closed and the list is looked at again.
- **A lost answer is read again**, never sent again by itself: it counts as recorded only when the list holds that hand-over or bar. While the list cannot be read, a second press reads it and sends nothing.
- **A Guardian barred by their link is warned of as one barred by a bar**: the same marker, warning and hold on the hand-over. One whose link has ended is in the sheet's `guardians` (`former`) while the School bars them, so that the teacher sees the name. A Guardian named like somebody barred is marked like the others.
- **The question of a day that is over stays open**: the server says whether the day is today (`is_today`), not the device's clock, and sends another day's lists empty, which does not show that something was taken off them.
- **Who does what on the card**: homeroom teachers add and end Collectors, the board adds and ends bars. No other screen has them.
- **"Ghi lúc"**: the hour of a hand-over is that of the record, corrections too, so the words are "ghi lúc" and not "đón lúc".
- **Off the list and may not collect are two things**: somebody can be on the list and hold a permission for the day, so each question says what the other one still allows.
- **The family's page** says when it was read and that it may be old, as the class's does, with "Đọc lại". It shows today and the 3 last days with a hand-over; the rest of the 30 days on a press. A mistake stands under what is true now, with who put it right. A Guardian who may not collect the child sees only that the School must be asked.

### Known limits

- **Two people of one name on a child's list**: a recorded hand-over says the kind and the name of who collected, not which row. Both show as the one recorded, and neither can be put in the other's place but by taking the hand-over back first.
- **Barring a former Guardian**: the server takes it, but the choice in the question holds the Guardians of the sheet, so not one whose link has ended and whom nothing bars yet. The board bars them in words, which stops nobody, or through the API.
