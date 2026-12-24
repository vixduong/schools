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
