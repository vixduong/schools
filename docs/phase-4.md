# Phase 4: build plan (lessons)

Phase 4 of `docs/roadmap.md`, cut into slices as `docs/phase-3.md`, whose content schema, images, viewer and editor it extends. Written 2026-12-24 on the documented defaults; the owner asked to build on and review open points afterwards (Decisions, below). ADR 0005; `docs/research/lesson-authoring-libraries.md`; `docs/roles.md` ("Author and publish lessons").

| # | Slice | Done when |
|---|---|---|
| 1 | **Lessons**: written by a subject teacher for a subject and Grade, with versions; published to classes they teach, on a day or at once; read by the students of those classes; withdrawn | a teacher publishes a lesson to 7A, a 7A student reads it on a phone, a 7B student gets 404, and a later edit reaches students only when published again |
| 2 | **Subject blocks**: JSXGraph boards from our own JSON spec, OpenChemLib structures, 3Dmol.js molecules, labelled images; each with its source, an SVG or PNG snapshot and a text alternative; usable in questions too, as display | each block is written, shown, and shown again from its snapshot with its library blocked; a board with script in it is refused |
| 3 | **Group library**: a lesson shared with the subject group, found by subject, Grade, chapter and words, copied into one's own | a colleague copies a shared lesson and edits the copy; the original does not change |
| 4 | **Print and export**: PDF and Word of a lesson, and of a test with or without its answers, built as tasks | a Word file opens with editable formulas and a PDF with every block, Vietnamese intact |

## Design notes

- **One schema, two profiles**: `content/schema.py` gains headings, callouts, links (https only, `rel` set, shown with their address) and the subject blocks; a profile says what a question may use and what a lesson may.
- **A board is data.** The spec lists allowed elements (point, line, segment, circle, polygon, function graph, slider, text, vector) with numbers and names; a function is an expression parsed by our own small grammar on both sides, never JavaScript and never JSXGraph's JessieCode from a stored string.
- **Snapshots** are made in the author's browser at saving and re-checked by the server: SVG is parsed, reduced to an allow-list of elements and attributes and stored as a file served like an image; a raster is re-encoded.
- **Heavy libraries load with the block that needs them**, never with the app or a student's first page.
- **Published means a version.** Students read the published version; the draft stays the author's.

## Decisions (defaults, for the owner to review)

- **L1**: Guardians do not see lessons (the matrix gives them none).
- **L2**: no approval before publishing; the principal board and the group leader read.
- **L3**: Lower and Upper Secondary first: Primary students have no accounts.
- **L4**: Word export uses Pandoc as a separate program (editable formulas); its GPL licence needs counsel's look before release, as the research says. Without Pandoc on the server the button says so.
- **L5**: 3D molecules come from an uploaded or pasted file (PDB, SDF, at most 1 MB), not fetched from the internet.
- **L6**: whether a student opened a lesson is not recorded.

## Not in phase 4

GeoGebra, Desmos, PhET (licences); video upload; comments and homework hand-in; co-editing; a library across Schools; interactive answers in blocks.
