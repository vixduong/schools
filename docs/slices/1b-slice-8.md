# Phase 1b, slice 8: Transfer of a report card

Slice 8 of `docs/phase-1b.md`. Standing rules as slice 6; Circular 70/2026 Art. 10.2, 13 and 15 (consent, purpose, recipient, history). Builds on slice 7 and on 1a slice 6 (transfer document of an arriving student).

Two parts, each committed on its own: **Part A, backend**, then **Part B, frontend**.

Done when no package can be made without a consent in force, a consented package is attached at School B through the existing transfer screen, and School B reads nothing of School A beyond the file.

## Model (app `report_cards`)

- **`TransferConsent`** (tenant): `student`, `to_school` (name, not blank), `given_by` (Membership), `as_` (`guardian`, `self`), `given_at`, `withdrawn_at`. A Guardian linked to the student today, or the student from the day they turn 18 (O5; the School's day). Trigger `transferconsent_giver_may` holds both. Only `withdrawn_at` changes, once. One in force per student x School name.
- **`TransferPackage`** (append-only): `card`, `consent`, `file` (ZIP), `sha256`, `issued_by`, `issued_at`. Trigger `transferpackage_consented`: the consent is for the card's student and in force, and the card is `issued`.
- `CardEvent` `copy_issued` with purpose "chuyển trường" and the School as recipient; `downloaded` for each download.
- Audited: both, with `to_school`, `file` hidden.

## Behaviour

- The package is a ZIP of the card's XML and PDF from slice 7, made in the request (two small files). A withdrawn consent stops new packages and further downloads; it cannot call back a file already handed over, and the screen says so.
- **School B** uses 1a's transfer dialog: `DOCUMENT_TYPES` accepts a ZIP (first bytes `PK\x03\x04`), stored and served as a download only, never opened or unpacked by the server. The homeroom teacher types the carried results from it. No import, no link to School A, no shared row: a test signs in at both.

## Permissions

New rows: **Consent to a report card transfer** (`transfer_consent.give`): ✔ student (own, from 18), ✔ Guardian linked; **Issue a report card transfer package** (`transfer_package.issue`): ✔ principal board. Attaching is the existing "Enter carried results of an arriving student". The rights last as long as the post-leave reads (until the leaving year ends): a transfer is usually asked for around the leaving day.

## API

- Portal: `GET`/`POST children/<id>/transfer-consents/`, `POST …/<consent>/withdraw/`. The child rule is the portal's (404 for another's student).
- Setup: `GET transfer-consents/` (in force, with the student's issued cards), `POST transfer-packages/` {card, consent}, `GET transfer-packages/<id>/file/`.

## Screen (Part B)

- `/guardian`, block **Chuyển học bạ**: the new School's name, what is sent and to whom, that the School hands the file over, a checkbox and **Đồng ý**; the consents given with **Rút lại**.
- Principal board: **Yêu cầu chuyển học bạ** on the teacher home's inbox and `/transfers`: student, new School, who agreed and when, the cards; **Tạo gói** and **Tải gói**.
- The 1a transfer dialog says "PDF, ảnh hoặc gói học bạ (ZIP)".

## Checks

1. `make check` green; new tests seen failing first.
2. Backend: no consent, withdrawn, another student's, a revoked or unissued card; a student one day before and on their 18th birthday; an unlinked and an ended Guardian; race of withdraw and issue; School A to School B end to end with two Schools; roles; RLS; audit holds no School name.
3. Frontend tests; screenshots at 375, 768 and desktop, light and dark, viewed.

## Not in this slice

A card for a year still running (a student who leaves mid-year has no card for it; the 1a paper route stays); transfer through the national database; sending by email or link; reading the ZIP; correction requests.
