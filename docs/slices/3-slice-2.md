# Phase 3, slice 2: Online tests, approval and publishing

Slice 2 of `docs/phase-3.md` (decisions Q1 to Q11 there). Standing rules as slice 1; `docs/roles.md` ("Online tests", the rows on authoring, approving and publishing). Builds on the question bank of slice 1.

Two parts, each committed on its own: **Part A, backend**, then **Part B, frontend**.

Done when a regular test is published to 7A alone, a periodic one cannot be published before approval, and a published one no longer changes when its questions do.

## Terms (`GLOSSARY.md`)

- **Online test**: a set of question versions with points, given to classes in a time window. **Regular** (thường xuyên) or **periodic** (định kỳ: mid-term, end of term).
- **Publishing**: from then on the students of its classes see it, and it does not change.

## Model (app `online_tests`)

- **`OnlineTest`** (tenant): `title` (at most 150), `subject`, `grade_number`, `term`, `kind` (`regular`, `mid_term`, `end_term`), `instructions` (a content document or null), `author` (Membership), `minutes` (1 to 180), `attempts` (1 to 5; a periodic test: 1), `shuffle_questions`, `shuffle_options`, `status`, `version` (counts edits, for `expected`).
  - `status`: `draft` → `published` for a regular test; `draft` → `submitted` → `approved` → `published` for a periodic one; `submitted` → `draft` (returned, with a comment, or taken back by the author); `approved` → `draft` (the author edits again: approval is lost); `published` → `withdrawn`, final, with a reason, only while no student has started (slice 3 adds what happens after).
- **`OnlineTestItem`**: `test`, `position`, `question_version`, `points` (0.05 to 100, two decimals). A question at most once per test. The version is the one chosen, not the latest: a newer version is offered, never taken by itself.
- **`OnlineTestClass`**: `test`, `school_class`, `opens_at`, `closes_at` (after `opens_at`, at least `minutes` long, inside the term's days, the School's time). One row per class, so that 7A and 7B may sit it at different hours.
- **`OnlineTestStep`** (append-only): from, to, by, at, comment: the history, written by the trigger, as `GradebookStep`.
- Triggers:
  - `onlinetest_frozen`: items, and every field but `status`, change only in `draft`; classes and windows also in `approved`, and in `published` only a later `closes_at`.
  - `onlinetest_lifecycle`: the moves above; `approved` only by someone who is not the author (Q10); publishing needs at least one item, one class, and no window already over.
  - `onlinetestclass_fits`: the class is of the test's Grade and the term's year, Lower or Upper Secondary, and at publishing the author teaches the subject there.
  - `onlinetestitem_fits`: the question is of the test's subject, in the School, and the author could read it when it was added (view for the last).
- Audited, with `title` kept, `instructions`, `comment` and reasons hidden. RLS on all.

## Permissions

| Action | Who |
|---|---|
| `online_test.author` | ✔ subject teacher, own subject × class |
| `online_test.view` | 👁 principal board; 👁 group leader, own group; the author; another teacher of the same subject × class |
| `online_test.approve` | ✔ group leader, own group; ✔ principal board; never the author |

Publishing belongs to the author. When the author's assignment ends, the principal board may withdraw; nobody edits. Students and Guardians: slice 3.

## API (`/api/online-tests/`)

- `GET tests/?status=&subject=&term=&class=`, `POST tests/`, `GET tests/<id>/` (items with content; answers for who may read the question; `can`; steps), `PATCH tests/<id>/` {…, expected}, `PUT tests/<id>/items/` {items: [{question_version, points}], expected}: the whole list, all or nothing; `PUT tests/<id>/classes/`.
- `POST tests/<id>/submit/ | take-back/ | return/ {comment} | approve/ {expected} | publish/ | withdraw/ {reason}`. Approving names the `version` read, so that what is approved is what was seen: `changed_meanwhile` otherwise.
- `POST tests/<id>/copy/`: a new draft of one's own, for reuse next year or in another class.
- `GET tests/to-approve/`: for the inbox.

## Screen (Part B)

- `/tests` **Bài kiểm tra**: the author's list by status; the approver's inbox as a ticket on the teacher home.
- `/tests/$testId`: title, kind, time, attempts, shuffling, and **Lời dặn học sinh** (the content editor of the questions, without images; saved with the fields, so it too loses an approval); questions chosen from the bank in a side list with slice 1's filters, or written new; order by buttons (and by keyboard), points per question with the total; "Có bản mới của câu này" with **Dùng bản mới**; classes with their windows; **Xem như học sinh**, which shows no answers.
- **Nộp duyệt**, **Duyệt**, **Trả lại** (comment), **Phát hành** with what it does said before it; refusals in words by the control.

## Checks

1. `make check` green; new tests seen failing first.
2. Backend: every status move by API and by direct write; a periodic test published without approval; the author approving as group leader; approval of a version that changed; an edit after approval; a question edited after publishing; a class of another Grade, year, teacher; windows (over, too short, outside the term, across midnight); two edits at once; roles; School B; audit without contents; RLS; query counts.
3. Frontend tests per state; screenshots at 375, 768 and desktop, light and dark, viewed.

## Not in this slice

Taking (slice 3); grading and release (slice 4); random draws; sections; a test for one student; extra time for one student; telling students that a test was published (the list shows it).

## Deviations (Part A)

- **Actions**: the matrix had this slice's rows already, with the plan's cells, so no action is added: `online_test.author` is `tests.author`, `online_test.view` is `tests.author` with `read=True`, `online_test.approve` is `tests.approve_periodic`.
- **A draft has no class yet**, so writing, copying and every step of the author ask `question.author` on the subject (taught in a secondary class). Subject × class is asked when the test is published (`onlinetestclass_taught`, the database).
- **Who reads**: the principal board and the group leader by the subject; another teacher once the test is given to a class they teach the subject in. In every status, drafts too, as the plan's table says.
- **Steps**: written by the API with `to_status`; the database fills `from_status` and moves the test, as with `GradebookStep`. A return and a withdrawal carry the comment. A step is by the author where the plan says so, in the database as well; that an approver has the role is the view's to check, as with the gradebook.
- **Editing an approved test** has no step of its own: a change of its fields or questions makes it a draft and is saved, in one transaction. A change of its classes keeps the approval.
- **`version`** goes up with every edit, of the classes too; every edit takes `expected`, and so does an approval. The database lets it rise by one, never while a test is submitted or withdrawn; that an edit raises it, and that an approval names it, is the view's.
- **What fits** is held always, not only at publishing: a draft whose subject, Grade, term or length changes must still fit its questions and classes, else the change is refused by the rule's name. Publishing asks again about the classes, because a term may have moved.
- **Names of the rules** (400 `constraint`): beside the plan's, `onlinetest_own_approval`, `onlinetest_without_items`, `onlinetest_without_classes`, `onlinetest_window_over`, `onlinetestitem_question_once`, `onlinetestclass_taught`, `onlinetestclass_outside_term`, `onlinetestclass_too_short`, `onlinetestclass_closes_after_opens`, `onlinetestclass_once`.
- **Submitting** does not ask for a question or a class; publishing does.
- **Instructions hold no image** (`image_not_allowed`): an image is read through the question that uses it.
- **Answers** are null for an author who may no longer read the subject's questions; such an author does not see their images either.
- **Withdrawing** by the principal board is open only once the author no longer teaches the subject in any secondary class. "While no student has started" comes with attempts, in slice 3.
- **Publishing** takes `expected` too, as an approval does: an old tab does not publish what it does not show.
- **An edit that changes nothing** (the same fields, the same questions in the same order with the same points) is no step and no new version: an approval stays.
- **An inactive subject** gets no new test: `onlinetest_subject_is_active` (migration 0003) holds it for a new test, a copy and a draft that moves; `can.copy` is false.
- **Who the author still is** without the subject: their tests stay in their list, also with no question bank left, and an author who sits on the principal board withdraws their own as the board does.
- **For Part B**: a question's list and page now give `version` (the id `PUT items/` takes), and a test's question gives `newest_version`. `PUT items/` and `classes/` take `expected` as well. `tests/to-approve/` is one list without pages.

## Deviations (Part B)

- **A new test** is a dialog on `/tests` (no route of its own). Subject and Grade are fixed once it is made: the screen lists title, kind, time, attempts and shuffling to change, and the term, which a copy of last year's test needs.
- **Three savings**: fields, questions and classes are saved apart, each a part of the test's draft with the version it was typed over; one's own saving moves the other parts on to the new version.
- **The menu link** to `/tests` is for who has a question bank (`question.view`), **Soạn bài mới** for who may write questions (`question.author`): `tests.author` alone also reaches a Primary teacher, who has nothing to make a test from.
- **Classes and terms** come from `gradebooks/mine`, this year's with gradebooks: a subject teacher may not read the setup lists. It does not say a class's Grade, so a class of another one is offered and refused by the server, in words.
- **Times** are typed and shown as Vietnam's, whatever the browser's zone.
- **The history** (steps) is listed under the test, and a return's comment is above its fields.
- **The list** filters by status only, not by subject, term or class.
- **The bank beside the list** has no filter for the archived questions, which go into no new test.
- **Left to slice 3's screens**: closing an open class window early, and who has sat the test.
