# Phase 5: build plan (extracurricular and paid notification channels)

Phase 5 of `docs/roadmap.md`, cut into slices as `docs/phase-1b.md`. Written 2026-12-24 on the documented defaults; the owner asked to build on and review open points afterwards (Decisions, below). Builds on enrollment, Guardians, conduct and the notices of phase 1.

| # | Slice | Done when |
|---|---|---|
| 1 | **Activities and registration**: an activity with its time, place, capacity, who may join and whether a Guardian must agree; a student or a Guardian registers; consent; approval; a waiting list; withdrawal | two registrations at once for the last place give one place and one on the waiting list, and a student whose Guardian has not agreed is never on the list of participants |
| 2 | **Taking part**: attendance at each session by the person in charge; participation points beside the conduct sheet | the homeroom teacher sees a student's activities and points when rating conduct, and nothing rates conduct by itself |
| 3 | **Paid channels**: a notice also sent by Zalo or SMS to Guardians, with templates, a monthly limit per School, a price before sending and a ledger after | a notice that would pass the School's limit is not sent on the paid channel, every message has a row with its cost and result, and without a provider nothing is sent |

## Design notes

- **A place is taken in the database**: the activity row is locked when a registration is accepted; a check, not a count on the screen.
- **Consent** is a Guardian's own act, with the text they agreed to, its time, and withdrawal; staff cannot give it for them.
- **Points are data for a person**, not a rule: Circular 22/2021 rates conduct by the teacher's judgement.
- **Channels** copy the signing provider's shape: an interface, a setting, a fake in the tests only, nothing sent while it is unset. Sending is a task; each message is written before it is sent, with the provider's reference, so a retry never sends twice.
- **Least data**: a paid message carries no score, no health or conduct text; it says that there is a notice and where to read it, with the student's given name at most. Message texts are the provider's approved templates.
- Phone numbers go to the provider and nowhere else; logs hold ids.

## Decisions (defaults, for the owner to review)

- **A1**: who makes activities: the principal board for the School, a homeroom teacher for the own class; a named person in charge (any staff member) takes attendance.
- **A2**: a Guardian's consent is asked for by default and always for a student under 18 leaving the School's grounds; a student may register, the Guardian agrees.
- **A3**: an activity costs nothing in the app: fees belong to finance, which is not built.
- **A4**: points are whole numbers per activity (0 to 10), shown per term, never on the report card.
- **A5**: paid channels go to Guardians only, only for notices sent by the School or the homeroom teacher, only between 7:00 and 21:00.
- **A6**: no provider is chosen. Zalo template messages and SMS brandname each need the School's own registration (Decree 91/2020 for SMS; approved templates at Zalo). Prices are entered by the platform operator per School. Not verified: current prices, Zalo's move from phone number to user id since 2026.

## Not in phase 5

Fees; transport; photos of children; a calendar feed; two-way messages; push notifications; marketing messages of any kind.
