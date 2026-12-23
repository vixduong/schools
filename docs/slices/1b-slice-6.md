# Phase 1b, slice 6: Digital report card, record and signing

Slice 6 of `docs/phase-1b.md`. Standing rules: `backend/CODING_STANDARDS.md`, `frontend/CODING_STANDARDS.md`, `docs/slices/README.md`, `docs/roles.md` ("Digital report card", the three signing rows), `docs/research/digital-report-card.md` (Circular 70/2026 Art. 7 to 10). Builds on slices 2 to 4.

Three parts, each committed on its own: **Part A**, cards, snapshot, revoke; **Part B**, signing and the provider interface; **Part C**, frontend. Parts A and B each get an independent review before the next starts.

Done when a class's cards run through the chain by the right roles only against the fake provider; a refused or timed-out signature leaves the chain where it was; a revoked card is replaced by a new issue and the old one stays readable; and without a configured provider nothing can be signed.

## Terms (add to `GLOSSARY.md`)

- **Report card** (học bạ số): one student's record for one school year at this School: a frozen snapshot, its signatures and its history. A correction is a new card; an old one is revoked, never edited.
- **Snapshot**: what the card says, copied once when the card is made. The only stored copy of an average or rating.
- **Signature step**: subject teachers → homeroom teacher → principal or delegate → the School's organisational signature.
- **Signing provider**: the School's remote signing service. The app never records a signature the provider did not return.

## Model (new app `report_cards`)

- **`ReportCard`** (tenant): `id` bigint, `number` (UUID v4, unique, never reused), `student`, `school_year`, `school_class`, `snapshot` (JSON), `snapshot_sha256`, `status`, `made_by`, `made_at`, `replaces` (the revoked card of the same student and year, or null).
  - `status`: `signing_subjects` → `signing_homeroom` → `signing_principal` → `signing_school` → `issued`; `revoked` from any of them, and final.
  - One card per student and year that is not revoked (partial unique `reportcard_one_live_per_student_year`).
  - Only `status` changes (column grant and trigger `reportcard_frozen`), and only as the signatures and the revocation say (trigger, pattern of `gradebook_lifecycle`).
- **`CardSignature`** (append-only): `card`, `step` (`subject`, `homeroom`, `principal`, `school`), `subject` (for `subject` only), `signer` (Membership), `request`, `payload_sha256`, `payload_format` (`snapshot-json-1`), `value`, `certificate`, `provider`, `signed_at`. Unique per card x step x subject. Triggers: the card is in that step's status; the subject is on the card; the homeroom, principal and school steps come after every earlier one. The last missing signature of a step moves `status`.
- **`SigningRequest`**: one person's request over many cards of one class and step (a teacher confirms once on the phone for the whole class): `step`, `subject`, `school_class`, `school_year`, `member`, `provider`, `provider_ref`, `payload_format`, `status` (`waiting`, `signed`, `refused`, `expired`, `failed`), `created_at`, `finished_at`; rows `SigningRequestCard` (request, card, payload_sha256). A card x step x subject is in at most one `waiting` request (enforced). It leaves `waiting` once, and with a signature stored only to `signed` (trigger `signingrequest_lifecycle`). The format is set when the request is made, copied to its signatures and compared there (trigger `cardsignature_rules`).
- **`CardEvent`** (append-only): `made`, `issued`, `revoked` (reason), `viewed`, `copy_issued` (purpose, recipient): time, member, purpose, recipient (Circular 70 Art. 10.2 and 16.3). The School's log of the card, read by the principal board.
- **`SignerCredential`**: `membership` (or null for the School's organisational one), `provider`, `credential_id`. The person enters their own; the organisational one is entered by the principal board. It is an account name at the provider, **never a password, PIN or key**. An account belongs to one signer of the School, so the organisational one is never a person's (unique `signercredential_one_signer_per_account` on school, provider, credential_id; the refusal does not say whose it is). Hidden from the audit log.
- **Audit**: `ReportCard` (snapshot and hash hidden), `CardSignature` (value, certificate hidden), `SigningRequest`, `CardEvent` (reason, purpose, recipient hidden), `SignerCredential` (credential_id hidden).

### Making cards

By the principal board, per class, once the year's last term is locked for it and its last day has come (the School's day; view, `status: term_running`, and trigger `reportcard_term_over`). A card is made for each student in the class on the last term's last day whose year result is `final` (slice 4); the others are returned with the reason. The snapshot holds: School (name), school year, class, homeroom teacher's name; the student's name, birth date, gender, Ministry ID, national ID; per subject its averages or results for both semesters and the year, the teacher who signs it and whether semester 1 was carried; learning and conduct per semester and year with the comment, lift and exception flags; absent sessions; promotion; award; the profile version's id and source. **Not internal schemes** (ADR 0007), not Guardians' contacts, not other schools' documents.

The signer of a subject is a subject teacher of subject x class in force on the day of signing (roles.md), whoever taught earlier.

### Lock and results

- While a card of a class and year is not revoked, that class's terms cannot be unlocked: trigger `semesterlockstep_report_cards_open` on `grades_semesterlockstep`. Revoke first, then unlock, correct, lock and make new cards.
- The same for a new conduct exception (`conductexception_report_card_open`).
- **Attendance.** While a student has a live card of a year, no write may change whether that student was absent in a period of that year up to the day the card was made (the School's day): trigger `attendancemark_report_card_open` on insert, update and delete, the class row FOR SHARE first. Excused against unexcused and lateness may still change; later days stay open. The attendance PUT refuses the whole sheet and names the students: 400 `{constraint, students: {report_card: [ids]}}`. It is the only API that writes marks. The screen's words for it are Part C.
- **Term dates.** A term of a year with a live card does not move (`starts_on`, `ends_on`): the hold is worked out from them. Trigger `term_report_cards_live`; the terms API answers 400 `constraint`.
- The way out of each of these is the same: **revoke, correct, make again**.
- **Closing the year.** Making takes the school year FOR KEY SHARE before anything else (view and trigger), so it waits for a close, which takes it FOR UPDATE, instead of deadlocking with it.
- A year whose promotion is `pending` still gets a card; it says "chờ xét lại".

## The provider interface (`report_cards/signing.py`)

```
class SigningProvider(Protocol):
    name: str
    def request(self, credential_id, documents: list[Document]) -> str          # provider_ref
    def result(self, credential_id, provider_ref) -> Waiting | Signed(list[Signature]) | Refused | Expired | Failed
```

- `Document(key, sha256)`. Remote services sign hashes and are asynchronous: request, the signer confirms on their phone, poll (Viettel MySign, VNPT SmartCA public documents, read 2026-12-23).
- **Whose signature it is.** `result` is given the signer's account as entered now, and the adapter answers `Failed` when the certificate is not that account's: only it can tell. A signer who enters another account while a request waits therefore ends it as `failed`.
- Setting `SIGNING_PROVIDER` names a class; **unset, every signing endpoint answers 409 `no_provider`** and the screen says so. `FakeProvider` lives in `report_cards/tests/`, not in the app, and the loader refuses any provider outside `report_cards.providers` unless Django's test settings are active. A test proves a development or production configuration cannot load it.
- `signed_payload(card, step, subject)` is the one function that says what bytes a signature covers: canonical JSON (sorted keys, UTF-8) of the subject's part for a subject teacher, of the whole snapshot for the others, each with the card's number and the `step`, so the homeroom, principal and school signatures cover different bytes. When the Ministry's XML signature format is known it changes here and `payload_format` says which. **Marked unverified**: these are not yet the XML signatures of Decision 3016.
- The provider is called outside the database transaction. A result is recorded only if the count, keys and hashes match the request, and only while the cards are still in that step; otherwise the request is `failed` and no signature is kept. Checking the certificate chain belongs to the real adapter.
- A background task polls a waiting request; the screen reads its state. A request with no answer after 10 minutes becomes `expired`. Nothing about a refused request changes a card.

## Permissions

`report_card.sign_subject`, `sign_class`, `sign_principal` exist (the organisational signature is the last one's). New rows: **Make, revoke and re-issue report cards** (`report_card.manage`): ✔ principal board. **See report cards** (`report_card.view`): 👁 principal board all, homeroom teacher own class; a subject teacher sees through the signing endpoint only the part they sign. The School admin sees none. Guardian and student: slice 10.

## API (under `/api/setup/`)

- `GET report-cards/?school_class=`: the class's cards with status, what is missing, and `can`. `POST report-cards/make/` {school_class}. `GET report-cards/<id>/`: snapshot, signatures (who, step, when), events; the read is logged. `POST report-cards/<id>/revoke/` {reason}: the next `make` sets `replaces`.
- `GET report-cards/to-sign/`: what this member may sign now, per class, step and subject, with the values to check; each card with its `id` and `sha256`, the hash of its `signed_payload`.
- `POST signing-requests/` {school_class, step, subject?, cards: [{id, sha256}]}; `GET signing-requests/<id>/`. **What is shown is what is signed:** `cards` are those `to-sign` showed, and 400 `{"cards": ["changed"]}` refuses the whole request when one of them is gone, revoked, no longer to be signed in the step, or its hash differs. A card left out is not signed: it stays in `to-sign`. Errors: `no_provider`, `no_credential`, `already_waiting`, `changed`.
- `GET`/`PUT signer-credential/` (own), `signer-credential/school/` (`report_card.sign_principal`).

## Screen (Part C)

- `/classes/$classId/report-cards`, **Học bạ lớp 7A**: the chain as four steps with counts ("Giáo viên bộ môn: 9/13 môn đã ký"); the students with status; **Lập học bạ**, **Thu hồi** (reason, red outline). A card opens to its content, signatures and history.
- `/sign`, **Ký học bạ**, for whoever has something to sign, and a ticket on the teacher home: check the values, then **Ký**; "Mở ứng dụng ký số trên điện thoại để xác nhận" while waiting; refused, expired and failed each in words with **Ký lại**.
- Without a provider: "Trường chưa kết nối dịch vụ ký số nên chưa ký được." Everything else still works.

## Checks

1. `make check` green; new tests seen failing first.
2. Per rule, through the API and by direct writes as the app role: every status change without its signature refused; order of steps; wrong role, class, subject; a snapshot cannot change; revoke at each status; re-issue keeps the old card and `replaces`; unlock refused while a card is live; make refused before the lock; two requests at once; a card revoked while a request waits; a provider answer with a missing, extra or wrong hash; refused, expired, an exception from the provider; provider unset; the fake provider not loadable; audit and logs hold no snapshot, credential or reason; RLS; query counts.
3. Frontend tests per state; screenshots at 375, 768 and desktop, light and dark, viewed.

## Not in this slice

The real adapter (the pilot School names its provider); certificate checks and expiry warnings; XML and PDF (slice 7); submission to the Ministry; copies for a recipient and transfer (slice 8); Guardian and student access (slice 10); corrections asked for by a Guardian (Art. 22.8); a paper card's signatures; Primary cards.

## Deviations (Part A)

- **A moved student.** Semester 1 of a student who changed class comes from another class, which the plan did not hold. A card also holds that class's semester 1 lock (`semesterlockstep_report_cards_open`), and is not made until that lock is there: the student is returned with `first_semester_open` (`reportcard_semesters_locked`). "Another class" is the last one the student was in during the term (`reportcard_sources`); one they left earlier in the term is not held. A subject that only that earlier class had still gives its average from there; no score of a student can be entered in a class they left, but the card does not wait for that class's lock.
- **A class change dated back after a card was made.** The new class's `make` returns the student in `not_made` with `card_in_other_class` and `card_class`, the class of the card. An unlock held only by cards of other classes (also a moved student's semester 1) answers `status: card_in_other_class` with `students: [{id, name, card_class}]`; while the class has a card of its own that holds the term, `report_cards_live` as before. The unlock refusal and the trigger ask the same SQL function, `reportcard_holding`.
- **Attendance, a present or late mark.** A half-day counts as absent when every mark of it is absent, so adding or removing any mark on a day the student has an absence is refused too, not only an absent one. A present or late mark on a day without an absence is still taken.
- **Deadlocks.** No handler for a database deadlock exists anywhere in the API (it would be a 500); none was added. The one found, with closing the year, is removed by lock order.
- **Not held:** a term added to a year that has live cards.
- **A conduct exception** is refused while **that student's** card is not revoked, not while any card of the class is: an exception changes one student's year, and after summer training the class's other cards must not be revoked for it.
- **A year without a promotion or award.** When the rules in force cannot give one (`unavailable`) no card is made (`rules`), although learning and conduct are `final`.
- **Not made** students are returned by `make` only, each with `reason` and the year's learning and conduct as the results screen has them. A student who left before the year's end is not listed.
- **Semester 1 on the card.** The averages are the ones the year average was worked out from: the student's own semester 1 gradebook, else the previous School's carried average (`carried`); null for a comment-only subject of a student who arrived in semester 2. The learning rating is null for a semester spent in no class here.
- **Teachers' names are lists** (`homeroom_teachers`, and `teachers` per subject): two may hold one assignment. They are those in force on the day of making, or on the year's last day once it is over; a list is empty when nobody is. The signature (Part B) says who signed.
- **Order of the database's checks.** A card is made only in `signing_subjects` (`reportcard_starts_signing`), of a student in the class at the end (`reportcard_student_in_class`), and must name the latest revoked card (`reportcard_replaces_revoked`). The `made` event is written by a trigger. The status follows a `revoked` event; Part B replaces the function `reportcard_lifecycle` with a `WHEN` for each status a signature leads to, and writes `issued` once the card is (`cardevent_card_is_issued`).
- **`copy_issued`** is a kind of event with its purpose and recipient, but nothing writes one yet.
- **API.** The list also has `class_name` and `locked`; "what is missing" is about signatures and comes with Part B, as do the card's signatures. `events` is in a card's answer only for `report_card.manage`, since it holds the reasons and who read the card. Refusals: make `status: semester_open` or `term_running`; revoke `status: wrong_state`; unlock `status: report_cards_live`; conduct exception `constraint: conductexception_report_card_open`. The screens of slices 2 and 3 and the attendance screen have no words of their own for these yet (Part C).

## Deviations (Part B)

- **Who calls the provider.** An API request runs in one database transaction, so `POST signing-requests/` only writes the request and queues the task; the task sends it (`provider_ref` is empty until then) and polls every 5 seconds, each turn a queued task of its own (`run_after`), so a waiting request holds no worker. This is the queue of notice emails (`django_tasks`); each turn leaves a row there with the two ids, at most 120 a request, which the app role cannot prune.
- **Ten minutes.** The task ends an overdue request, and so do reading it and asking again for the class: a request whose task was lost does not block the class. The task checks them again after the provider's answer, before it records a signature. The task only, no trigger: a signature that comes late is still the signer's.
- **An exception from the provider** fails the request, also while polling: the signer asks again.
- **All or none.** One card revoked while a request waits, or a signer no longer in force when the answer comes, fails the whole request.
- **`signed_at`** is when the app recorded the signature (the database sets it). The provider's own time is inside the signature.
- **Who may sign is also a rule of the database** (`reportcard_may_sign`), when a request is made and when a signature is recorded.
- **What a request is over:** the cards it names, all or none. `already_waiting` when one of them is in a waiting request. `wrong_step` and `nothing_to_sign` are gone: a card of another step, or already signed, is `changed`. An empty list is a field error. Refusals are 400 `{status: [code]}`, but for `cards`; `no_provider` is 409 in the same shape, after the 403.
- **A card made anew between checking and signing** is `changed`, also when it says the same: it is another card, with its own number.
- **Cards left out** can be asked for while the first request waits, so a member may have two waiting requests for one class, step and subject; `waiting` in `to-sign` is one of them.
- **The audit log's actor** of what the task writes for a request (signatures, the cards' status, its end) is the member who made it, also when it expires. The notice task writes nothing that is audited, so it sets none.
- **An account that is another signer's** answers 400 `{constraint: ["signercredential_one_signer_per_account"]}`, looked up before the write too, since the database's own log would quote the account name.
- **`to-sign`** gives a subject teacher their subject's part, and the later signers only the year's results: they open the card for the rest, so that read is in its log. It also has `waiting`, the id of the member's own request without an answer, for a screen that is reloaded.
- **Who reaches signing:** members with one of the three signing rows; others get 403. A signing request is read only by whoever made it.
- **Credentials.** One per person and one for the School, for the provider in use when it was entered; with another provider it counts as none. An account changed is logged as `signer_credential.changed`, since the row's own entry hides it. `provider_ref` and a signature's hash are hidden from the audit log too: the marks behind a hash are few enough to be guessed.
- **The loader** takes a class only from the packages the settings module itself lists (`SIGNING_PROVIDER_PACKAGES`, not read from the environment); `config/test_settings.py` alone adds the tests'. `report_cards.providers` does not exist until there is a real adapter.
- **The list** has `subjects` per card, each with `signed`: what is missing, and the counts of the screen.

## Deviations (Part C)

- **`/sign` lets the signer choose cards.** Nothing is chosen at the start. A subject teacher sees each student's part of the subject in a table; the later signers open a card (or "Mở tất cả") before its box can be ticked. One class and step is one request; there is no "all classes".
- **The card's number** is in what a signature covers, so `to-sign` gives each card's `number`: a subject teacher reads it under the student's name ("Số học bạ"), the later signers on the opened card.
- **What became of a request** is shown while the page stays open. If it ends while the signer is away, they find only the list as it is then. Its words are of the cards it names only; `expired` and `failed` read the same, neutrally.
- **A refused request** is said even when the class has left the list with it. When the followed request ends and `to-sign` names another still waiting, that one is followed and the ended one is said above it ("Yêu cầu trước").
- **An opened card that its row has moved past** (status, signed subjects) says "Học bạ có thay đổi, mở lại để xem" and is not read again until reopened.
- **"Đã lập học bạ"** has no number: the answer of `make` does not say which cards that call made.
- **The signers' accounts** are entered at the top of `/sign`, which has no entry in the header.
- **"Lập học bạ" asks first**, and the students who got no card are listed with the reasons right after making, not later: the API gives them only then.
- **No provider** is said to members who may sign. Others get 403 from `to-sign`, so their pages say nothing of it.
- **`term_report_cards_live`** has no words yet: there is no screen that edits terms.
- **The link in `/semester-locks`** sits with those to the conduct sheet and the results and shows when they do.
