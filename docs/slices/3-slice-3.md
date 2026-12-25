# Phase 3, slice 3: Taking a test

Slice 3 of `docs/phase-3.md`. Standing rules as slice 1; `docs/roles.md` ("Take a published test": ✔ own class, in its window). Builds on slice 2.

Two parts, each committed on its own: **Part A, backend**, then **Part B, frontend**. Part A gets a review with a security focus before Part B starts.

Done when a student loses the network, comes back on another device and goes on with the same clock; nothing after the deadline counts; no answer key ever reaches the student's browser.

## Terms (`GLOSSARY.md`)

- **Attempt**: one sitting of an online test by one student: its start, its deadline, the order they saw, their answers.

## Model (app `online_tests`)

- **`Attempt`** (tenant): `test`, `school_class`, `student`, `number` (1 to the test's limit), `started_at`, `deadline`, `submitted_at`, `submitted_by` (`student`, `time`), `layout` (JSON: the order of items, and of options per item, drawn when it starts), `status` (`running`, `submitted`).
  - Unique test x student x number; one `running` per test x student (partial unique).
  - Trigger `attempt_rules`: the test is published; now (the database's clock) is inside that class's window; the student is in the class today and the test is given to it; the number does not pass the limit; `deadline` is worked out there: start plus the minutes, cut at `closes_at`. Only `submitted_at`, `submitted_by` and `status` change, once.
- **`AttemptAnswer`** (append-only): `attempt`, `item`, `answer` (JSON by kind: an option id; a boolean per statement id; a text of at most 200; a text of at most 20,000), `saved_at` (database), `seq` (from the browser, per item, rising). The latest `seq` counts, and none is stored over a newer one the device has not seen (`base`, Deviations). Trigger `attemptanswer_in_time`: the attempt is running and now is not past its deadline **plus 10 seconds** for a request on its way; ids are of the item.
- **`ItemMark`** (append-only): `attempt`, `item`, `points`, `by` (null: the app), `at`. Objective kinds are marked when the attempt ends; written ones wait for slice 4.
- An attempt nobody submits ends by itself: whoever reads it after its deadline ends it in the same request (`submitted_by: time`), and a task every five minutes ends the rest. Ending is one SQL function, idempotent.
- `marking.py`, pure: single choice all or nothing; true or false by Q2's shares; a short answer by Q6. A fixture written before the code, with "," and ".", spaces, case, accents, `-0`, `1e3`, a number with a unit.
- A published test that is withdrawn after a start: refused (`has_attempts`); the author may close it early (`closes_at` to now), which cuts running attempts' deadlines (function, logged).
- A student who changes class during the window keeps the attempt they started; they start no new one through the old class.
- Audited: `Attempt` and `ItemMark`; `AttemptAnswer` like `ScoreEntry`, not copied to the log. RLS on all.

## What the student's browser receives

- `TakeSerializer` lists every field by name: item id, kind, content, options (id, content) in the layout's order, points, their own answers, `deadline`, `now` (the server's). Never: the answer, the solution, whether something was right, the question's id, its author, difficulty or chapter, how others did.
- Images: readable through the attempt while it runs, by the content and options only, never by a solution (`QuestionVersionImage` does not tell them apart: the check reads the documents).
- A preview before the window says title, subject, length, window, attempts and instructions: no question, not even how many of which kind.

## API (`/api/online-tests/`)

- `GET my-tests/`: published to a class of the student, upcoming, open, done (with attempts used). `POST my-tests/<id>/attempts/`: starts, or returns the running one (a double press starts one). `GET my-attempts/<id>/`. `PUT my-attempts/<id>/answers/` {answers: [{item, answer, seq, base}]}: what was taken and the server's time. `base` is the `seq` of that question the device last had from the server (0: none); when the server's is newer, that answer is not taken and the reply says `newer_elsewhere` with the stored answer (`given`) and its `seq`, while the others are taken. The same `seq` and content again is `taken`; none of it is an error. `POST my-attempts/<id>/submit/` {unanswered_ok}.
- Teacher: `GET tests/<id>/attempts/`: per student of each class: not started, running, submitted (when), nothing about the answers until slice 4.
- Permission `online_test.take`: ✔ student, self, in the class. A Guardian has none; staff have none.

## Screen (Part B)

- `/my-tests` **Bài kiểm tra** for students, and a ticket on their home when one is open.
- `/my-tests/attempts/$attemptId`: questions one under the other with a list of numbers (answered or not, a flag); the time left, by the server's clock, announced at 10, 5 and 1 minutes; answers saved 1 second after a change and on leaving a field; "Đã lưu 10:32:05" or "Chưa lưu, đang thử lại"; offline: typing goes on, answers are kept on the device by attempt, each with its `base`, and sent on return; where the reply says `newer_elsewhere` the student sees both and chooses (Deviations). **Nộp bài** names what is unanswered.
- At the deadline what is typed is sent, fields close, and the page says the test was handed in.
- No tricks: copying and leaving the tab are neither blocked nor recorded (no proctoring in the MVP).

## Checks

1. `make check` green; new tests seen failing first.
2. Backend: the marking fixture; start before, in and after the window; two starts at once; the limit; answers after the deadline, within and past the 10 seconds; another student's attempt, class, School; ids of another item; `seq` out of order; submit twice, submit against the clock; the ending task; class change; **a test that walks every student endpoint's JSON for an answer, a solution or a question id**; images; load: 200 students saving in the same minute (say the time and queries of one save); RLS; audit.
3. Frontend: clock drift, sleep and wake, offline and back, a second device, deadline while typing, refresh; keyboard only; screenshots at 375, 768 and desktop, light and dark, viewed.

## Not in this slice

Grading written answers, results, release (slice 4); extra time; make-up sittings; proctoring; files or drawings as answers.

## Deviations (Part A)

- **Permission**: the matrix had this slice's row already, so no action is added: `online_test.take` is `tests.take`. A student with no class today has no test page (403), as staff and Guardians.
- **`has_attempts`** is `onlinetest_has_attempts`, like the other rules' names. A started test is neither withdrawn nor a draft again, by whatever writes; its questions and fields were frozen by publishing.
- **Ending by time** happens only once the ten seconds past the deadline are over, for whoever reads it as well: an end at the deadline would lose the answer on its way. `submitted_at` is never later than the deadline. A student who hands in within the ten seconds is `student`, after them `time`.
- **Who starts what**: `number`, `started_at` and `deadline` are the database's, whatever is sent. A test starts only through the class the student is in today; an attempt that runs is also gone on with after a class change.
- **Closing early**: `POST tests/<id>/close/` {expected, school_class} ends the open window of one class now. Whoever may withdraw may close (the author, or the principal board once the author no longer teaches the subject). A window that has not opened yet is not closed in advance (`not_open`). A later end of a window does not lengthen an attempt that runs.
- **Late and repeated answers** answer 200: per question the `seq` that counts and whether what was sent is it (`taken`). An answer that does not fit its question (`does_not_fit`) refuses the whole request. Null takes an answer back.
- **An older answer never replaces a newer one** (review of Part A): `seq` alone let a device that typed offline to 30 win over one that had gone on from the same answer to 10. Each answer carries `base`; an answer is taken when the stored one is not newer than `base`. Savings of one attempt take turns (the attempt is locked), so of two devices at once the second is told of the first. That is the view's rule only: a trigger could do no more than believe the same `base`.
- **A retry after a lost reply** is the same `seq` with the same content as the answer that counts: `taken`, stored once. So a device sends one saving at a time and repeats it as it was until it hears. If it sent on with an old `base` all the same, `newer_elsewhere` gives back its own earlier words: when `given` and `seq` are what the device itself sent, it saves again with that `seq` as `base` and asks nobody. After the student's choice too, `base` is the `seq` that was told.
- **Attempts count per student across the test's classes** (review of Part A): whoever sat a one-attempt test in 7A and moves to 7B is `done` in their list and `submitted` in both classes' lists.
- **`given`**: the student's own answer is given back under that name, so that no serializer for students has a field `answer`.
- **After the end** the student gets the attempt without its questions (`items` is empty), and its images are gone, at the deadline already. Slice 4 decides what a release shows. A browser may keep an image it was shown for an hour.
- **Unanswered** also means a statement left out of four, and a blank text.
- **Marks** have four decimals (a quarter of 0.05 points); rounding is slice 4's. The audit log has the mark without its points and the attempt without its layout, for the School admin reads it and sees no scores.
- **Short answers** (Q6): "," and "." are both the decimal point, so "1.000" is 1; a number with a unit is compared as a text; a Unicode minus (−) and double spaces inside a text are not folded.
- **The five-minute task** is a command, `manage.py end_attempts`, for the deploy's scheduler: the repo's queue has no schedule. Nothing runs it yet; until it does, an attempt ends when someone reads it.
- **The teacher's list** shows, per class, its students of today and whoever sat the test there and has left, as far as the reader may see the students (`visible_students`).
- **One save** is 25 queries (23 before the review fixes) whatever the test's size, half of them the session and who the member is; median 196 ms on a developer's machine under heavy load. 200 students at once, some 2,900 savings in a minute: median 30 ms on a calm laptop (`docs/research/online-test-load.md`).

## Deviations (Part B)

- **The ticket on the student's home** is on `/guardian`, under the page's head: that is where a student lands after signing in. It and the link in the menu show with `tests.take`.
- **Starting** asks first, in a dialog that says the minutes and when the window closes: the clock cannot be stopped.
- **Saving**: 1 second after the last change and on leaving a field, and at the latest every 10 seconds while someone types without a pause. A saving that hears nothing for 8 seconds (longer for a large one) counts as failed and is tried again as it was, every 3 seconds and when the network is back; in the ten seconds after the deadline it is given up after 2.5 seconds and tried again a second later. A late reply to a saving given up still counts, for what that one carried. A start, a handing in and a reading are given up after 15 seconds. A long queue goes in parts, well under the server's 1 MiB. "Chưa lưu" is said until the server has taken everything.
- **The clock** is the server's `now` carried on by the browser's running clock (`performance.now`), counted from the arrival of the reply, never by its time of day. The attempt is read again each minute and after a sleep, which is also how an early close is heard when nothing is being typed.
- **At the deadline** the page does not hand in by itself: it sends what is typed, closes the fields and reads the attempt until the server says it has ended. Answers that came too late are named by number, and are kept on the device until the sign-out or for a week.
- **Two devices**: a question answered elsewhere holds back only itself, and handing in. Until the student chooses, the other device's answer counts, and the page says so.
- **Offline**: typing goes on and a refresh loses nothing, but the page itself opens again only with a network (the app has no service worker). The kept answers are sent when the attempt is next opened.
- **Flags** are kept in the tab (`sessionStorage`), not on the server: another device does not show them.
- **Signing out** counts the answers not sent yet and removes them, like the other drafts, also those that only the open page holds because the browser stores nothing. A sign-out is known by its mark having changed, not by its time: the clock of a shared computer may be set in between. A page left open after a sign-out in another tab sends and stores nothing more, and says so.
- **The teacher's page** lists who sat the test when it is published, and has "Đóng sớm" for each class. The buttons are there while the server says that the window of at least one class is open (`can.close`), and then for every class: which one it is the server does not say, and the device's clock is not asked. For another class its `not_open` is said in words. The test and the list are read again each minute while the test is published. The buttons wait while the page has unsaved changes.
