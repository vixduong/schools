# Phase 6: build plan (Preschool)

Phase 6 of `docs/roadmap.md`, cut into slices as `docs/phase-2.md`. Written 2026-12-24 on the documented defaults; the owner asked to build on and review open points afterwards (Decisions, below). Rules: the preschool curriculum, part G (`docs/research/assessment-regulations.md`, "Preschool"): daily and stage observation in five domains; **no scores, levels, averages or promotion**.

| # | Slice | Done when |
|---|---|---|
| 1 | **Preschool classes and the day**: age groups in place of Grades, classes without subjects or periods, attendance once a day with arrival, leave requests as they are | a School with Preschool and Primary sets up both, a nursery teacher takes the day's attendance on a phone, and no secondary or Primary screen shows a Preschool class where it does not belong |
| 2 | **Daily log**: meals, sleep, toilet, mood, health notes and a word to the Guardian, per child, entered for the whole class at once; medicine a Guardian asks to be given | a teacher fills a class of 30 in one screen, a Guardian sees their child's day once it is sent, and a medicine request shows who gave it and when |
| 3 | **Health and growth**: allergies, conditions, weight and height over time | an allergy shows on the meal and the log screens for the staff of that class and to nobody without the right |
| 4 | **Observation**: notes in the five domains by day, and a stage assessment at the end of a theme or month and of the year | a teacher writes a stage assessment from the notes of the month, and the Guardian reads it once released |
| 5 | **Pick-up**: who may collect a child, with photo and phone; hand-over recorded; one-day permission by a Guardian | a person not on the list cannot be recorded as the collector without a Guardian's permission for that day |
| 6 | **Guardian portal for Preschool**: the day, the log, observations, growth, menu, pick-up | a Guardian with a child in Preschool and one in Primary sees each in its own form |

## Design notes

- **Health data is sensitive** (PDPL 91/2025): its own permission, never in the audit log's text, notices, exports or logs; reads of the full record are logged, as sensitive details are now.
- **Append-only where a family relies on it**: hand-over, medicine given, health notes; a correction is a new row that names the old one.
- **A child under 6 has no account**: everything is by Guardians.
- **Age groups**: the `Grade` table with a `preschool` Level refuses every number today (`grade_number_fits_level`); slice 1 opens it with the curriculum's groups (nhà trẻ 3-12, 12-24, 24-36 months; mẫu giáo 3-4, 4-5, 5-6 years).
- **An `AssessmentProfileVersion` for `preschool`** holds the domains and the kinds of observation; the pilot curriculum of 2026 is another version when its text can be read.

## Decisions (defaults, for the owner to review)

- **M1**: the class's teachers (two or three share a class) all hold the homeroom role; every entry says who wrote it.
- **M2**: no level per domain: a note and, at a stage, one of "Đã đạt", "Đang phát triển", "Cần hỗ trợ" only if the School turns it on. The regulation names no levels.
- **M3**: there is no nurse role: the homeroom teachers and the principal board see and write health data of the class.
- **M4**: medicine is given only on a Guardian's request for a period, with a dose in words; the app gives no advice.
- **M5**: photographs only of adults allowed to collect; none of children.
- **M6**: menus are free text per day for the School; no nutrition calculation.
- **M7**: the pilot curriculum (Decision 388/QĐ-BGDĐT 2026) is not modelled.

## Not in phase 6

Nutrition and kitchen stock; cameras; tuition and meal fees; a nurse's workplace; growth charts against WHO standards; digital records for the Ministry.
