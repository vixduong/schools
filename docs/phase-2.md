# Phase 2: build plan (Primary)

Phase 2 of `docs/roadmap.md`, cut into slices as `docs/phase-1b.md`. Written 2026-12-23 on the documented defaults; the owner asked to build on and review open points afterwards (Decisions, below). Rules: Circular 27/2020 as amended by 89/2026, read in `docs/research/assessment-regulations.md`, "Primary". ADR 0006 and 0007 apply. Terms per `GLOSSARY.md` ("Achievement Level").

**Reused from phase 1**: the gradebook with its columns, append-only entries, release, submit → approve → reopen, transfers and history; the semester lock; class results; report cards, signing and files; the Guardian portal. **There is no average and no rounding at Primary.**

| # | Slice | Done when |
|---|---|---|
| 1 | **Primary profile and gradebook**: an `AssessmentProfileVersion` for `primary` (its own `schema`: Achievement Levels, checkpoints, which subjects have a test in which Grade, annual rating, awards); a Primary class's gradebook gets, per term, a mid-term and an end-term **level** column and the **test** columns the profile gives (Art. 7.1.b: the six tested subjects at the end of term; mid-term tests in Tiếng Việt and Toán for Grades 4 and 5); a test takes an integer from 1 to 10, a level one of T, H, C; a comment per student and term | a teacher fills a Grade 4 Tiếng Việt book and a Grade 1 Đạo đức book, 7,5 is refused in a test, a level in a test column is refused, and the workflow, lock and transfer of phase 1 run on both |
| 2 | **Qualities and competencies**: five qualities and ten competencies per student at the four checkpoints (Tốt, Đạt, Cần cố gắng) with a comment, by the homeroom teacher; history kept; refused in a locked semester | a homeroom teacher rates a class at a checkpoint, a subject teacher is refused, and the lock warns of students not rated |
| 3 | **Annual rating, completion and awards**: Hoàn thành xuất sắc, Hoàn thành tốt, Hoàn thành, Chưa hoàn thành (Art. 9.2.a); completion of the class programme and, in Grade 5, of Primary; the two official awards; "chờ xét lại" for a year not completed; on the class results screen | a hand-computed fixture matches, and a class shows its results with "chưa đủ dữ liệu" where a book is not approved |
| 4 | **Primary report card**: snapshot, signing chain and files of slices 1b-6 and 1b-7 with the Primary content | a Primary class's cards run through the chain against the fake provider and their PDFs are built |
| 5 | **Guardian view for Primary**: levels, test scores, comments, qualities and competencies, annual results and the report card; Guardians act for Primary students, who have no account | a Guardian with a child in Primary and one in Lower Secondary sees each in its own form |

Order follows dependencies. Slice 1 changes phase 1's core table rules and slice 3 decides promotion, so both get an independent review of the fixture.

## Design notes

- **One gradebook, more column kinds** (`mid_level`, `mid_test`, `end_level`, `end_test`) rather than a second set of tables: every rule of the workflow, the lock, the release and the history then holds once. `ScoreEntry` keeps `value` and `result`; `result` also takes `t`, `h`, `c`. What a column accepts depends on its kind and the subject, in the trigger `scoreentry_fits_subject`.
- **Which subjects have a test** is data in the profile, by a new `Subject.primary_subject` code from the circular's list, set by the School admin (a School's own name for a subject says nothing certain). A subject outside the list takes the code `other` and has levels only; one without any code opens no Primary gradebook.
- **Subject teachers**: at Primary the homeroom teacher usually teaches most subjects. That is several subject-teacher Role Assignments for one person, as today; assigning them all at once is a setup convenience, not a new role.
- **Learning ratings, averages and conduct of phase 1b do not apply** to a Primary class and are refused there, not left empty.

## Decisions (defaults, for the owner to review)

- **P1**: a test score of 1 to 10, integers only (Art. 7.1.d); 0 is refused.
- **P2**: "every subject" in the annual rating's test conditions means every subject that has an end-of-year test.
- **P3**: the checkpoints are the mid-term and end of each of two terms; a Primary year with another number of terms gets no annual rating.
- **P4**: a year not completed shows "chờ xét lại"; the supplementary assessment (Art. 11) is handled outside the app, as O3.
- **P5**: "Học sinh Tiêu biểu" needs the class's recognition, so it is entered by the homeroom teacher, only for a student rated Hoàn thành tốt; "Học sinh Xuất sắc" is worked out.
- **P8**: all fifteen qualities and competencies are asked in every Grade, technology and informatics too.
- **P9**: a class with no tested subject counted gets no annual rating: the setup is incomplete, since every class has Tiếng Việt and Toán.
- **P7**: which Grade has a test in which subject follows the curriculum: a foreign language and Tin học và Công nghệ from Grade 3, Khoa học and Lịch sử và Địa lí in Grades 4 and 5.
- **P10**: the Primary report card holds the end of the year only (level, test score, comment, qualities, competencies, rating, award). Assumed from the paper card; the Ministry's Primary appendix was not read.
- **P11**: a teacher signs each subject in its own request, also the homeroom teacher who teaches most of them.
- **P12**: a Guardian sees comments, qualities and competencies once the semester is locked, those of mid-term too: they have no release step of their own, as levels and scores do.
- **P13**: a subject taught in semester 1 only does not hold a Primary year open; it is listed.
- **P6**: a disability plan's waived subject ("Miễn") is not modelled; such a student shows "chưa đủ dữ liệu" until it is.

## Not in phase 2

A province's common test for Grade 5; test difficulty tags (phase 3); hand-over of Grade 5 to Lower Secondary through the national database; Preschool (phase 6); height, weight and health.
