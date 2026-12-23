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
- **`SigningRequest`**: one person's request over many cards of one class and step (a teacher confirms once on the phone for the whole class): `step`, `subject`, `school_class`, `school_year`, `member`, `provider`, `provider_ref`, `status` (`waiting`, `signed`, `refused`, `expired`, `failed`), `created_at`, `finished_at`; rows `SigningRequestCard` (request, card, payload_sha256). A card x step x subject is in at most one `waiting` request (enforced). It leaves `waiting` once.
- **`CardEvent`** (append-only): `made`, `issued`, `revoked` (reason), `viewed`, `copy_issued` (purpose, recipient): time, member, purpose, recipient (Circular 70 Art. 10.2 and 16.3). The School's log of the card, read by the principal board.
- **`SignerCredential`**: `membership` (or null for the School's organisational one), `provider`, `credential_id`. The person enters their own; the organisational one is entered by the principal board. It is an account name at the provider, **never a password, PIN or key**. Hidden from the audit log.
- **Audit**: `ReportCard` (snapshot and hash hidden), `CardSignature` (value, certificate hidden), `SigningRequest`, `CardEvent` (reason, purpose, recipient hidden), `SignerCredential` (credential_id hidden).

### Making cards

By the principal board, per class, once the year's last term is locked for it. A card is made for each student in the class on the last term's last day whose year result is `final` (slice 4); the others are returned with the reason. The snapshot holds: School (name), school year, class, homeroom teacher's name; the student's name, birth date, gender, Ministry ID, national ID; per subject its averages or results for both semesters and the year, the teacher who signs it and whether semester 1 was carried; learning and conduct per semester and year with the comment, lift and exception flags; absent sessions; promotion; award; the profile version's id and source. **Not internal schemes** (ADR 0007), not Guardians' contacts, not other schools' documents.

The signer of a subject is a subject teacher of subject x class in force on the day of signing (roles.md), whoever taught earlier.

### Lock and results

- While a card of a class and year is not revoked, that class's terms cannot be unlocked: trigger `semesterlockstep_report_cards_open` on `grades_semesterlockstep`. Revoke first, then unlock, correct, lock and make new cards.
- The same for a new conduct exception (`conductexception_report_card_open`).
- A year whose promotion is `pending` still gets a card; it says "chờ xét lại".

## The provider interface (`report_cards/signing.py`)

```
class SigningProvider(Protocol):
    name: str
    def request(self, credential_id, documents: list[Document]) -> str          # provider_ref
    def result(self, provider_ref) -> Waiting | Signed(list[Signature]) | Refused | Expired | Failed
```

- `Document(key, sha256)`. Remote services sign hashes and are asynchronous: request, the signer confirms on their phone, poll (Viettel MySign, VNPT SmartCA public documents, read 2026-12-23).
- Setting `SIGNING_PROVIDER` names a class; **unset, every signing endpoint answers 409 `no_provider`** and the screen says so. `FakeProvider` lives in `report_cards/tests/`, not in the app, and the loader refuses any provider outside `report_cards.providers` unless Django's test settings are active. A test proves a development or production configuration cannot load it.
- `signed_payload(card, step, subject)` is the one function that says what bytes a signature covers: canonical JSON (sorted keys, UTF-8) of the subject's part for a subject teacher, of the whole snapshot for the others, each with the card's number. When the Ministry's XML signature format is known it changes here and `payload_format` says which. **Marked unverified**: these are not yet the XML signatures of Decision 3016.
- The provider is called outside the database transaction. A result is recorded only if the count, keys and hashes match the request, and only while the cards are still in that step; otherwise the request is `failed` and no signature is kept. Checking the certificate chain belongs to the real adapter.
- A background task polls a waiting request; the screen reads its state. A request with no answer after 10 minutes becomes `expired`. Nothing about a refused request changes a card.

## Permissions

`report_card.sign_subject`, `sign_class`, `sign_principal` exist (the organisational signature is the last one's). New rows: **Make, revoke and re-issue report cards** (`report_card.manage`): ✔ principal board. **See report cards** (`report_card.view`): 👁 principal board all, homeroom teacher own class; a subject teacher sees through the signing endpoint only the part they sign. The School admin sees none. Guardian and student: slice 10.

## API (under `/api/setup/`)

- `GET report-cards/?school_class=`: the class's cards with status, what is missing, and `can`. `POST report-cards/make/` {school_class}. `GET report-cards/<id>/`: snapshot, signatures (who, step, when), events; the read is logged. `POST report-cards/<id>/revoke/` {reason}: the next `make` sets `replaces`.
- `GET report-cards/to-sign/`: what this member may sign now, per class, step and subject, with the values to check.
- `POST signing-requests/` {school_class, step, subject?}; `GET signing-requests/<id>/`. Errors: `no_provider`, `no_credential`, `nothing_to_sign`, `already_waiting`, `wrong_step`.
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
