# Phase 1b, slice 10: Guardian and student views for the term's end

Slice 10 of `docs/phase-1b.md`. Standing rules as slice 6; `docs/roles.md` ("While the student is at the School", "After leaving"). Builds on slices 2 to 4, 7 and on 1a slice 8 (the portal). Slice 9 (Ministry export) waits for ticket 12 and is not needed here.

Two parts, each committed on its own: **Part A, backend**, then **Part B, frontend**.

Done when a Guardian sees the averages, ratings and conduct of a locked semester and downloads their child's issued report card, nothing of it before, and nobody sees another student's.

## What is shown, and when

| Item | From when |
|---|---|
| Semester averages, learning rating, conduct level and comment | the semester is locked for the class the student ended it in |
| Year averages, year ratings, absent sessions, promotion ("Được lên lớp", "Hoàn thành chương trình", "Chờ xét lại"), award | every term of the year is locked in the class the student was in during it (the rule of a report card, SQL `reportcard_sources`; an arrival has no class in semester 1 to wait for) |
| The report card, as PDF | the card is `issued` and its file is built; a revoked card disappears, its successor shows when issued |

- An unlock hides them again: the lock is read each time, nothing is copied.
- "Chưa đủ dữ liệu" shows as "Nhà trường đang hoàn tất kết quả", without naming subjects or teachers.
- Never shown: internal schemes, the lift's reasoning, an exception's reason, another student's anything, rank.

## API

- `GET children/<id>/results/?term=` in `portal`: `{term, term_name, terms, locked, semester, year}`, both null while not locked. `terms` is `[{id, name, locked}]` of the child's latest school year here, that of their last enrollment that has started, so the year's results stay reachable after its last term until the access closes. Without `term` the answer is for the latest locked one, else the current one; a term of another year or School is a 400 `unknown`. The values come from `results_data.py` for this one student; no second calculation.
- `GET children/<id>/report-cards/`: issued cards (year, class, issued on, has a file); `GET children/<id>/report-cards/<card>/pdf/`: the file with slice 7's headers and one `downloaded` event.
- Child rule: `get_child` of `portal/views.py` (SELF and LINKED cells only, 404 otherwise). A student who left keeps results and cards as long as scores (until the leaving year ends).

## Permissions

`conduct.rate` 👁 cells of Student and Guardian change to "self, once released" and "linked, once released" (released = locked), as "See scores", so the engine refuses without it. New row **Download an issued report card** (`report_card.download`): 👁 self, once released; 👁 linked, once released (released = issued); staff use "See report cards". `docs/roles.md` and the pinned tests change with it. `conduct.rate` joins the post-leave reads.

## Screen (Part B)

`/guardian`, block **Kết quả học kỳ** under Điểm mới: two ratings in words, the averages per subject as a plain list, conduct with its comment; in the last term **Cả năm** with promotion and award; **Học bạ** with a download per year. Before the lock: "Kết quả học kỳ I sẽ hiện khi nhà trường khóa học kỳ." Phone first: 375 px, no sideways scroll.

## Checks

1. `make check` green; new tests seen failing first.
2. Backend: before the lock, after it, after an unlock; class change inside a term; arrival; left; another Guardian's child, a teacher who is also a Guardian, an ended link; no field of the "never shown" list in the JSON; card issued, revoked and re-issued; the event of a download; query counts.
3. Frontend tests per state; screenshots at 375, 768 and desktop, light and dark, viewed.

## Not in this slice

Notifying families when results appear; re-assessment; asking for a correction (Art. 22.8); earlier years' results other than through report cards.

## Deviations (Part A)

- `results/` for a Primary class: `locked` as it is, `semester` and `year` null, nothing calculated. Phase 2 slice 5 adds `form` beside these keys and puts the Primary `semester` and `year` under it.
- "The class the student ended it in" is the one they are in on the term's last day, or today while it runs. With none (they arrived later, or left inside the term) the answer is `locked: false` with both parts null.
- `semester`: `{learning, conduct, conduct_comment, averages}`; `year`: `{learning, conduct, absent_sessions, promotion, award, averages}`. A null level or promotion is the "Chưa đủ dữ liệu" case (also a rating the profile's rules cannot give): no state or cause is sent. `promotion` and `award` keep the class results' `unavailable`.
- `averages` lists final ones only, semester and year apart: an empty one would name an unfinished subject.
- Not sent: the promotion's failing reasons, that a conduct exception gave the year's conduct, and the arrival date.
- `report_card.download` joins the post-leave reads with `conduct.rate`, for "keeps results and cards".
- A card the member may not have, not issued, revoked or without a PDF is a 404.
- `results/` calculates the one student's row with `class_results` (its `student` argument): no second calculation. The queries grow with the subjects, not with classmates: 153 for a class of 13 subjects, pinned in a test.
- `locked` in `terms` is of the class the child ended the term in, as the results are. So a term a student arrived after, or left inside, stays `locked: false` for good; the answer does not say which of the two it is.

## Deviations (Part B)

- **Học bạ** is a block of its own: after the results on a phone, first in the second column on a desktop.
- One term is shown at a time, its averages and then the year's as two lists. A term that is not locked says so in the choice ("chưa khóa").
- A last term whose year the API leaves out (semester 1 open in another class) says "Nhà trường đang hoàn tất kết quả" under Cả năm, as does a promotion or award the rules cannot give. No award is not said.
- A term with `locked: false` reads "sẽ hiện khi nhà trường khóa học kỳ" also for one the child was not here at the end of, for the API does not tell them apart. It is for the owner to say whether it should.
- A Primary child sees the same block, with that line before the lock and "Nhà trường đang hoàn tất kết quả" after it, until Phase 2 slice 5 puts its view beside `SecondaryResults` in `guardian.tsx`.
- The download button is `Download` of `report-card-files.tsx`, now exported.
- The saved PDF is named by the child and the school year. One that answers after another child was chosen is not saved.
- Averages show their one decimal always (8,0), by `formatAverage` of `lib/grades.ts`: the class results and the gradebook's average columns too.
- "Sổ điểm" in the header is for members with a role: a Guardian and a student hold none.

For the owner: the issued PDF is the School's official card, and it prints the promotion's failing conditions and "sau rèn luyện hè" for a conduct exception. The results block leaves both out, so a family first reads them on the card.
