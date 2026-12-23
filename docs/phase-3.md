# Phase 3: build plan (online tests and question bank)

Phase 3 of `docs/roadmap.md`, cut into slices as `docs/phase-1b.md`. Written 2026-12-24 on the documented defaults; the owner asked to build on and review open points afterwards (Decisions, below). Lower and Upper Secondary only. Rules: `docs/roles.md` ("Online tests" and the four test rows), ADR 0005, `docs/research/lesson-authoring-libraries.md` (sections 3.4 and 4). Phase 4 reuses the content schema and the editor.

| # | Slice | Done when |
|---|---|---|
| 1 | **Content schema and question bank**: Tiptap editor with KaTeX + mhchem and images; questions per subject group with subject, Grade, chapter, difficulty, four kinds; edits make a new version; search and filter | a Chemistry teacher writes a question with `\ce{}`, an image and four options, a colleague of the group finds it and copies it, a teacher of another group does not see it, and markup or an unknown node sent straight to the API is refused |
| 2 | **Tests**: a test built from the bank or from new questions, with points; regular published by the subject teacher, periodic approved by the group leader first; window, duration, attempts, shuffling; frozen once published | a regular test is published to 7A alone, a periodic one cannot be published before approval, and a published one no longer changes when its questions do |
| 3 | **Taking a test**: the student starts inside the window, answers are saved as they go, the server keeps the time, submits at the end and grades the objective items | a student loses the network, comes back on another device and goes on with the same clock; nothing after the deadline counts; no answer key ever reaches the student's browser |
| 4 | **Grading, release, gradebook**: written items graded by the teacher, results released with or without answers, pushed into a chosen column | a pushed column holds the released scores and follows the gradebook workflow from there, and a second push does not overwrite an edited cell silently |

Order follows dependencies. Slice 1 changes the threat model (rich content written by one person and shown to another) and slice 3 holds answer keys back, so both get the reviewer's security focus.

## Design notes

- **Apps**: `content` (the node schema, its validator, images) and `online_tests` (bank, tests, attempts). Terms: Question, Question version, Online test, Attempt (added to `GLOSSARY.md` by the slice that builds them). In prose and code never "exam" or a bare "test".
- **Content is JSON, never HTML.** The server validates every document against one allow-list of nodes, marks and attributes (depth, length and count limits), and stores it with `v`. The browser renders it from the same list, with no `dangerouslySetInnerHTML` except KaTeX's own output with `trust: false` and limits on macros and size. A formula stores its LaTeX.
- **Images** are uploaded files of the School (PNG, JPEG, WebP by their first bytes, size limit; no SVG upload), served through the API with the permission of the content that uses them, never by a public address.
- **Answer keys live beside the content, not in it**: `QuestionVersion.answer` is its own column, written and read by staff serializers only. The student's serializers name every field they give.
- **Frozen on publishing**: a published test points at question versions, which never change; so does an attempt.
- **Time is the server's.** An attempt's deadline is its start plus the duration, cut at the window's end; stored when it starts.
- **The gradebook stays the only place of a score.** A push writes score entries through the same function as a teacher's save, as that teacher, with every rule of the gradebook.

## Decisions (defaults, for the owner to review)

- **Q1**: question kinds are those of the graduation exam since 2025 (Decision 764/QĐ-BGDĐT 2024: four options with one right; true or false with four statements; short answer) and written answers. Read from secondary sources, not the decision's annex.
- **Q2**: a true-or-false question gives 10, 25, 50 or 100 percent of its points for one to four right statements: the text of Decision 764/QĐ-BGDĐT as a legal site reproduces it (https://la-lawandlife.com/thong-tin-van-ban/quyet-dinh-764-qd-bgddt-ban-hanh-cau-truc-dinh-dang-de-thi-ky-thi-tot-nghiep-thpt-tu-nam-2025/, read 2026-12-24); the signed PDF was not reached.
- **Q3**: difficulty is Biết, Hiểu, Vận dụng (Official Letter 7991/BGDĐT-GDTrH, by secondary sources). The app does not enforce a test's matrix or shares.
- **Q4**: a question is seen by the teachers of its subject group (the subject's teachers when it has no group), edited by its author; others copy it. The principal board reads.
- **Q5**: chapter is free text with suggestions from the group's own questions; no curriculum catalogue.
- **Q6**: a short answer is right when it equals one of the accepted answers after trimming, ignoring case unless the author says case counts ("Co" is not "CO"), and reading "," as "."; numbers compare by value.
- **Q7**: with several attempts the best one counts.
- **Q8**: a test's result is on a scale of 10, to one decimal, rounded half up once at the end, as a gradebook score is entered.
- **Q9**: Guardians see a released result, not the questions. Students see the questions with the right answers only if the teacher chooses.
- **Q10**: a periodic test is the mid-term or end-of-term one. The group leader or the principal board approves; the author never approves their own, though they lead the group: then the principal board does.
- **Q11**: a formula has no SVG snapshot, unlike ADR 0005 says: KaTeX gives HTML and MathML, and the LaTeX is the source and is enough to render it again. Slice 1 amends the ADR. The other subject blocks (phase 4) keep theirs.

## Not in phase 3

Proctoring and browser lock; a test on paper with answer sheets; drawing or file answers; random draws from the bank by a matrix; item statistics; import from Word; Primary; practice without a teacher; AI-written questions or grading.
