# Phase 6, slice 4: Observation

Slice 4 of `docs/phase-6.md` (design notes and decisions M1 to M7 there). Standing rules: `backend/CODING_STANDARDS.md`, `frontend/CODING_STANDARDS.md`, `docs/slices/README.md`, `docs/roles.md`. Rules: the preschool curriculum, part G: daily and stage assessment in five domains, no scores, levels or averages. Builds on slice 1 and on the profile versions of phase 2.

Two parts, each committed on its own: **Part A, backend**, then **Part B, frontend**.

Done when a teacher writes a stage assessment from the notes of the month, and the Guardian reads it once released.

## Model

- **`AssessmentProfileVersion` for `preschool`** (`form: "observation"`, its own `schema` number): `domains` (`physical` thể chất, `cognition` nhận thức, `language` ngôn ngữ, `social` tình cảm và kỹ năng xã hội, `aesthetic` thẩm mĩ) with their Vietnamese names, `stage_kinds` (`theme`, `month`, `year_end`). Seeded from the curriculum's effective date. Whatever reads profiles for scores must refuse this form (list the places).
- **`Observation`** (tenant, app `preschool`): `student`, `on`, `domains` (1 to 5 of the profile's), `text` (at most 1,000), `for_family` (default false), `by`. Its writer edits it for 7 days; then it stands.
- **`Stage`**: `school_class`, `kind`, `name` ("Chủ đề Gia đình", "Tháng 10"), `from_on`, `to_on` (inside the year; stages of one kind do not overlap: exclusion). **`StageAssessment`**: `stage`, `student`, `domain`, `text` (at most 1,000), `mark` (`reached`, `developing`, `needs_support`, or null; only where `PreschoolSetting.uses_marks`, set by the principal board, is on: M2), `by`. Unique per stage x student x domain.
- **`StageRelease`** (append-only): the stage for the class; from then Guardians read it and it changes only after `withdrawn`, with a reason. Every child in the class on its last day has a text in each domain, or the screen lists who lacks one and the teacher confirms.
- Audited with the texts hidden. RLS.

## Permissions, API, screen

- `observation.write` ✔ homeroom own class; 👁 principal board; Guardian linked: released stages and notes marked for the family.
- `GET/POST students/<id>/observations/`, `GET classes/<id>/observations/?from=&to=`; `GET/POST classes/<id>/stages/`; `GET/PUT stages/<id>/assessments/` with `expected`, per child; `POST stages/<id>/release/`, `/withdraw/`.
- Writing one child's stage shows the notes of the period beside each domain; a note can be put into the text by a button. Drafts on the device as the gradebook comments.

## Checks

As slice 2, and: a domain outside the profile; marks when the School does not use them, turned off with marks present (kept, not shown); a child who joined or left in the stage; release with gaps; two teachers of the class at once; what a Guardian's JSON lacks (notes not for the family, writers' other notes).

## Not in this slice

Photos of work; checklists of expected outcomes; the pilot curriculum (M7); a printed personal file.

## Deviations (Part A)

### Choices

- **What reads profiles for scores**: all of them ask `AssessmentProfileVersion.in_force_for`, which now never gives the `observation` form; Preschool reads it by `observation_for`. They are the opening of a gradebook (`grades/views.py`), the conduct sheet and its exception (`grades/conduct_views.py`), qualities and competencies (`grades/trait_views.py`), the semester lock (`grades/lock_views.py`), the class results of secondary (`grades/results_data.py`) and Primary (`grades/primary_results.py`), and both report cards (`report_cards/snapshot.py`). Two read another way and are of their own Level: `with_gradebooks` (the Primary version) and a gradebook's own version (`grades/average_data.py`), which the trigger `gradebook_secondary_level` keeps from being this one.
- **Effective from 31 March 2021**: the day Circular 51/2020, the last amendment of the curriculum, came into force, as the consolidated text 01/VBHN-BGDĐT says (a mirror, as in the research).
- **7 days** are counted from the note's day, as the daily log's: written on that day, it is changed for 7 days; written later, for fewer. Its day and its child never change.
- **Changing a note** is `PUT observations/<id>/`: the plan names no route. Its writer is checked in the database too (`observation_by_its_writer`).
- **The setting** is `GET/PUT preschool/settings/`, with an action and a row of its own in the matrix (`observation.set_marks`): the principal board only reads by `observation.write`.
- **The portal** has `GET children/<id>/observations/`: `notes` and `stages`, of one School year (`?year=`, slice 6; until then of all the child's years). It gives no ids, and nothing of what is not shown.
- **A child who left the School**: the family reads none of it from then, as the daily log. Slice 6 plans to keep stages until the year's end.
- **`GET students/<id>/observations/`** also takes `?from=&to=`. It gives every note of the child, those of an earlier class too; `GET classes/<id>/observations/`, where both days are required, what was noted in that class, of the children the member still reads.
- **`expected`** is of each domain of a child, so two teachers write different domains of one child side by side. A PUT is of one child, all or nothing. An empty text without a mark leaves nothing behind.
- **`text`** may be left out of a PUT, as `mark`: it stays as it is, so whoever touched the mark alone does not send a colleague's text back (second review of Part B).
- **`mark`** is left out of a PUT while the School does not use marks: what was given before stays, though it is not shown to anybody. An entry that holds `mark` then is refused before anything is compared, so no answer tells which mark is kept.
- **Marks nobody saw at the release**: a release says itself whether the School used marks then. Turned on later, the family sees them only after the stage is withdrawn and released again.
- **Who is assessed**: whoever was in the class on a day of the stage that has come; so nobody before it begins. The family of a child who changed class reads the released stages of both.
- **A release** is from the stage's last day, whose children it asks for. Those without a text are answered as `gaps` (400), and `with_gaps` confirms. It says what the teacher saw: `last_release` (the id of the sheet's, or null), `uses_marks`, `texts` (one value the sheet gives, made from the assessments' ids and times) and `seen_gaps` (who lacks a text on it and in which domains, shaped as `gaps`; an empty list for nobody); when any changed since, it is refused (`changed_meanwhile`) and nothing is shown to a family. A withdrawal says which release it takes back (`last_release`), and one released again since is refused the same way. Release and withdrawal are rows of `StageRelease` (`action`); done again, as the sheet shows them, they change nothing. No Notice goes out.
- **Audited** are a change of a note or an assessment (the first writing says who and when in its row, as the daily log), every stage, release, withdrawal and change of the setting; hidden are the texts, the domains of a note, the marks, a stage's name and the reason.
- **A child who moved up**: as the health record, their notes are read by the principal board alone of the staff, whoever teaches them in another Level, and nobody writes or changes one.
- **A stage made by mistake** (decided at the review) is changed (`PUT stages/<id>/`: name and days, not its kind) or removed (`DELETE`) by a homeroom teacher of the class while it has no assessment and was never released; else 400 `stage_not_used_yet`. An assessment emptied again still counts, and so does a release that was withdrawn. The audit log has the days and the removal, and that a name changed. Of two teachers who change one stage, the last counts.
- **A School year** does not shrink past its stages (`school_year_keeps_its_stages`), as with enrollments.
- **Reads by the staff are not logged**: these are not health data.
- **Going back** to before this slice stops while an age group exists, as slice 1's.

### Known limits

- **A stage somebody wrote in by mistake stays**, and no other of its kind takes its days.
- **A class change recorded for days before an assessment was written** leaves that assessment where it is: the class still shows it, and can change it only while the child was in the class on a day of the stage.
- **A stage refused by the database** (days that overlap, outside the year) is in the database's own log with its name, which is of the class.

### For Part B

- `capabilities` gives `observation.write` to every homeroom teacher whatever the Level, as `day_log.write`: the class's Grade tells.
- Send `mark` only when the sheet says `uses_marks`.
- A release sends `last_release`, `uses_marks`, `texts` and `seen_gaps` from the sheet it was shown with, a withdrawal `last_release`; on `changed_meanwhile`, load the sheet again. A lost answer asked again gets that too, with the stage released.
- A stage is to be changed or removed while `last_release` is null and no child has an assessment.
- The names of the domains are in the sheet of a stage and in `assessment-profiles`; the portal gives codes.

## Deviations (Part B)

### Choices

- **Notes are a tab of the class's day** ("Quan sát"), beside attendance and the log: the class, the day and its children are there already. Each is written in a dialog that names the child. It is private until the writer chooses otherwise, and the button that saves says who will read it. No draft of a note is kept on the device; leaving with another text, domain or audience asks first.
- **Two pages for stages**: `/classes/<id>/stages` (list, add) and `/stages/<id>` (the assessments, release, withdrawal, change, removal). The way in is a link in the "Quan sát" tab.
- **Assessments are saved a child at a time**, as the API is. What is written is always shown, also of a child whose row is closed, so nothing is released that was not on the screen.
- **A draft** is kept per child and domain with the `at` it was typed over, for 7 days as the other sheets; signing out counts it. The text and the mark are each sent only when touched, the mark only while the School uses marks. While a draft is offered nothing can be typed: it would take the draft's place.
- **A note put into a text** goes below what is there, under its own domains only, and is not offered while the text has it or would pass 1,000 characters. A private one says that the family reads it once the stage is released.
- **A release** waits until nothing is unsaved. The sheet is read again just before it is sent, and compared with the one on the screen: a text, a mark, a child or a step changed meanwhile stops it, with the names, and says who came into the class. After `changed_meanwhile` or a lost answer the sheet is read again and says whether it was done.
- **The Guardian's block** ("Quan sát và đánh giá") shows the latest stage and three notes, the rest on a press. When it cannot be read again it shows nothing of before: the stage may have been withdrawn.
- **The setting of marks** has a page of its own, `/setup/observation`, saved by a button.

### Known limits

- **A page loaded before `seen_gaps`** (as before `texts`) cannot release: it is refused each time, and says in its own words that the stage has just changed, not that it must be reloaded. Reloading it helps.
- **The principal board has no link to a class's stages** from its own pages; it reads them by address.
- **Outside the School year** the day page has no sheet, so the way in and the class's name are missing; the stages open by address, without "Thêm giai đoạn".
