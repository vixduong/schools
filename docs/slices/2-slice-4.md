# Phase 2, slice 4: Primary report card

Slice 4 of `docs/phase-2.md`. Standing rules as slice 1; Circular 70/2026 as `docs/slices/1b-slice-6.md` and `1b-slice-7.md`, which this slice extends and does not repeat; Circular 27/2020 as amended by 89/2026 Art. 9 (subject teachers sign their own subject, then the homeroom teacher signs the class record).

Two parts, each committed on its own: **Part A, backend**, then **Part B, frontend**.

Done when a Primary class's cards run through the chain against the fake provider and their PDF and XML are built, and no secondary card, hash or file changes.

## What the card says (P10, P11 in `docs/phase-2.md`)

`ReportCard.snapshot` of a Primary class has `"form": "primary"` (`PrimarySnapshotSerializer`); a secondary one keeps its shape, without `form`, byte for byte. Everything is of the **end of the year**, the last term's end checkpoint:

- School, school year, class, homeroom teachers, the student (the same fields as today), absent sessions, the profile version's id and source.
- Per counted subject: name, teachers, level, end-of-year test score (null for a subject without a test), the gradebook comment of the last term, `carried` when the level or the score is the previous School's.
- `traits`: per group the code, **name and level** of each of the fifteen, and the two comments (qualities, competencies). Names are copied: a later profile version must not reword an old card.
- The annual rating, completion (`promoted`, `completed`, `pending`: "chờ xét lại") and the award, with "Học sinh Tiêu biểu" only when it is given.

Not on the card: mid-term values, semester 1, who entered what.

## Making (`snapshot.py`)

- `make` takes a Primary class. The levels, tests, rating, completion, award and absences come from `primary_results` for the class and year; no second calculation. It gives neither comments nor what is carried, so it is extended (its present answer to the screens does not change): the last term's `GradebookComment` per subject, the two comments of the end-of-term `TraitRating`, and `carried` per level and score, known where `subject_cells` merges the carried cells. A student whose year is not `final` is returned with `rating` or `rules` as the reason; `first_semester_open` and `card_in_other_class` as today.
- Trigger `reportcard_class_is_secondary` (the name stays) becomes: a Preschool class is refused, and `snapshot->>'form'` is `primary` exactly for a Primary class. A secondary snapshot has no `form`, so the comparison is `IS [NOT] DISTINCT FROM`, never `=`.
- Locks, semesters, one live card, revoke and re-issue, attendance and term-date holds: the same triggers; a test proves each on a Primary class.
- **New hold:** no `PrimaryAward` row for a student with a live card of that year (trigger `primaryaward_report_card_open`, on the pattern of `conductexception_report_card_open`, the same lock order; the award view answers with the constraint). The way out is the same: revoke, correct, make again.
- **Before the hold bites.** "Học sinh Tiêu biểu" can be entered only after the last lock, which is also when cards can be made. A student rated Hoàn thành tốt with no award entry of the year, given or not, is therefore returned by the first `make` as `undecided_awards` (id, name) and **no card of the class is made**; the same request with `awards_checked: [their ids]` makes them all; a list that leaves out a student undecided by then (a card revoked meanwhile) is answered with the question again. The screen asks: "3 học sinh Hoàn thành tốt chưa được xét danh hiệu Tiêu biểu".
- **A student who came from Primary to a secondary class inside the year** (semester 1 in Grade 5 and semester 2 in Grade 6 is not expected, but nothing forbids it): `class_snapshots` calls the secondary `class_results` on the Primary class of semester 1, and the secondary `one_semester` cause reads that class's subjects. Both skip a class of another form: semester 1's learning is null, as for a semester spent in no class here. A test for each direction.

## Signing

Unchanged: `signed_payload` reads the subject's part or the whole snapshot. A homeroom teacher who teaches eight subjects signs eight times and once for the class: one request is one subject (P11). `to-sign` shows level, score and comment for a Primary subject.

## Files

- PDF: one template per form with a shared base (head, signatures, foot). Subjects: Môn học, Mức đạt được, Điểm kiểm tra, Nhận xét; then Phẩm chất, Năng lực, Kết quả.
- XML: the same frame with the Primary content; the schema in the repo gains the Primary part. **Unverified**, as slice 7 says: Decision 3016 has a separate appendix for Primary that we do not have.
- The code words come from the snapshot's names or from `wording.py`; an unknown code raises.

## Screen (Part B)

- `/classes/$classId/report-cards`, opened card and `/sign`: the Primary content by `form`; the lists, chain, revoke, build and download do not change. The link **Học bạ** is offered for a Primary class too.
- The award switch on the results page has words for a live card.

## Checks

1. `make check` green; new tests seen failing first; a frozen secondary snapshot in the tests keeps its hash.
2. Backend: every fixture case A to P of slice 3 that is final makes a card saying so; not final is refused with its reason; Grade 5; carried cells; a subject without a test; comments with markup; the form trigger by direct INSERT both ways; each hold; the chain end to end; PDF and XML built, viewed, re-run builds nothing; roles; RLS; query counts.
3. Frontend tests per state; screenshots at 375, 768 and desktop, light and dark, viewed.

## Not in this slice

Mid-term slips for Guardians; the Ministry's Primary display template; hand-over of Grade 5; signing many subjects in one confirmation; Guardian access (slice 5).

## Deviations (Part A)

- **Migration** `report_cards/0008_primary_cards.py`: the form rule and the award hold. An unknown `form` is refused for every class, not only `primary` on a secondary one.
- **Undecided awards** are asked about only for students who would get a card now: one whose year is not final, or who has a live card, does not stop the class. The first answer still carries `not_made`, so the board sees both at once. An entry given and then taken back counts as decided.
- **"Not given" without an earlier entry** cannot be written today: `PUT class-results/award/` with `given: false` and no entry stores nothing. A student considered and not given is therefore named in `awards_checked` each time.
- **Reasons.** `rating` is a year that is not final for the student's own data; `rules` is an Assessment Profile Version that cannot say the rating, the completion or the award. An unlocked semester 1 in the class of that time is `first_semester_open`, as for a secondary class.
- **A Primary student not made** is returned with `year` (what is missing) in place of `learning` and `conduct`: `PrimaryNotMade`, in `PrimaryMadeCards`, which alone has `undecided_awards`. The answer of a secondary class is unchanged.
- **`traits`** is one flat list in the profile's order, each with its `group`, as `GET traits/` gives it.
- **`carried`** on a subject is about the end of the year only: a mid-term value of the previous School does not set it.
- **A semester in a class of the other form.** Secondary now, Primary then: semester 1 has no learning, but the lock of that class still counts, because the database checks it for every class the student was in; the subjects of the Primary class are no `one_semester` cause. Primary now, secondary then: only the lock counts.
- **XML**: the Primary content is one element of its own, `KET_QUA_TIEU_HOC`, in place of `KET_QUA_MON_HOC` and `TONG_KET`; the head, the signatures and the issue are the same. Its names are ours.
- **PDF**: a subject without a test shows a dash; three groups of traits under two headings, Năng lực with its two groups named inside.
- **Classes without a card form** (Preschool, and a Primary class with no Assessment Profile Version) are answered `not_secondary` as before: the name of the reason stays.
- **For slice 5.** The Guardian's report card list and PDF (slice 1b-10) go by the card's status, not its form: an issued Primary card is listed there already.

## Deviations (Part B)

- **The awards question** is in the make dialog: **Hủy**, or **Vẫn lập học bạ** (`awards_checked`, the ids shown), with a link to the class results; it says the homeroom teacher gives the award, as the board may not. It lists who got no card for another reason too, and that list stays on the page after **Hủy**.
- **Words for codes.** The snapshot names the subjects and traits but holds codes for the levels and the trait groups; their words are in `lib/results.ts` and `lib/grades.ts`, as `wording.py` has them.
- **A Primary subject** has its comment on a line of its own, on the card and on `/sign`; "từ trường cũ" is with the subject (the card) or the student (`/sign`), for the whole row.
