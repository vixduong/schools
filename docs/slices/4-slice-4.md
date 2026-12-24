# Phase 4, slice 4: Print and export

Slice 4 of `docs/phase-4.md` (decision L4). Standing rules: `backend/CODING_STANDARDS.md`, `frontend/CODING_STANDARDS.md`, `docs/slices/README.md`, `docs/roles.md`. Builds on slices 1 to 3, the test of phase 3 slice 2 and the build tasks of phase 1b slice 7.

Two parts, each committed on its own: **Part A, backend**, then **Part B, frontend**.

Done when a Word file opens with editable formulas and a PDF with every block, Vietnamese intact.

## Rules

- What can be exported: a lesson version its reader may read (staff only; students print the page from the browser), and a test version by who may read it with its answers: **Đề** (no answers, no solutions) or **Đề kèm đáp án**. The two are separate builds from separate data: the first never receives an answer.
- **`Export`** (tenant): `kind` (`lesson`, `test`, `test_with_answers`), `format` (`pdf`, `docx`), `lesson_version` or the test, `asked_by`, `status` (`queued`, `building`, `ready`, `failed`), `error`, `file`, `expires_at` (7 days). One in progress per person x source x format (partial unique). Only who asked downloads it, and only while they may still read the source. A periodic job deletes expired files. Audited without the file.
- **PDF** by WeasyPrint, as the report card, with its URL fetcher that fetches nothing but our own files. Formulas: rendered on the server to what WeasyPrint can draw. Compare by a spike before choosing, and record in the plan: KaTeX run by Node at build time, or Pandoc's MathML. If neither draws `\ce{}`, fractions, roots and Vietnamese in `\text{}` rightly, stop and report.
- **DOCX** by Pandoc as a separate program: `pandoc --sandbox`, input built by us (its JSON AST, never raw HTML or LaTeX blocks), no shell, a time limit of 60 s, memory limit, a new temporary directory. Formulas become Word equations. Blocks: their snapshot (SVG turned to PNG) and the text alternative. `PANDOC_PATH` unset or missing: 409 `no_word_export`, and the button says so.
- Untrusted text: names in file names are ours; LaTeX is the already validated text; a formula Pandoc cannot read is printed as its source, with a note.

## API and screen

- `POST /api/exports/` {kind, format, id}, `GET /api/exports/<id>/`, `GET …/file/`. Buttons **Tải PDF**, **Tải Word** on a lesson and a test, with the state in words, polled as the report card files are.

## Checks

1. `make check` green; new tests seen failing first; the PDF and DOCX tests also in a container with Pango and Pandoc.
2. Backend: the DOCX unzipped: OMML present, Vietnamese intact, no answer in **Đề** (search every part of the file and its metadata); a LaTeX that tries to read a file or run on; a path in an image; time-out; a source withdrawn or a right lost after building; another person's export; expiry; School B; RLS.
3. Frontend tests per state; screenshots at 375, 768 and desktop, light and dark, viewed. PDF pages looked at.

## Not in this slice

Import from Word; several variants of a test with shuffled codes; templates per School; export for students.
