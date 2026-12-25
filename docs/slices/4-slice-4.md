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

## The spike on formulas

What WeasyPrint 70 and Pandoc 3.14 make of the same formulas; the pages were rendered and looked at.

| | `\ce{}` | fraction, root, matrix, cases | Vietnamese in `\text{}` |
| --- | --- | --- | --- |
| MathML in WeasyPrint | flat text on one line | flat text: no bar, no root sign | letters right, layout lost |
| KaTeX 0.19.1 (HTML), run by Node | right, with arrows, charges and isotopes | right | right, once the words are wholly in our merged font |
| Pandoc to Word equations | not read | right | right |

- **PDF: KaTeX run by Node**, one process for a document. WeasyPrint has no layout for MathML, so Pandoc's MathML is out. Needed on top of KaTeX's own CSS: `inline-block` for `\ne`, `\not` and `\rlap`, a stroke colour for the lines of `\cancel`, and Be Vietnam Pro for `\text{}` (as one merged font: subsets by unicode range garbled the Vietnamese). KaTeX's files are copied into `backend/exports/katex/`, as the server builds without `frontend/node_modules`; a test holds them to the version of the lockfile. The checks of the screen apply: what the screen refuses is printed as its source.
- **Word**: Pandoc does not read `\ce{}` and `\pu{}`, and drops `\tag{}` without a word. So Node also writes mhchem's formulas out as plain LaTeX and a tag as text. What Pandoc then reports as unread (`\colorbox`, `\textcolor` and the like) is printed as its source with a note, never dropped.
- Pandoc copies a picture's whole data address into the document as a description, and its table style has no borders: both are rewritten in the finished ZIP.
- `--sandbox` needs a Pandoc with its data files embedded: the official release, not a distribution's package.

## API and screen

- `POST /api/exports/` {kind, format, id}, `GET /api/exports/<id>/`, `GET …/file/`. Buttons **Tải PDF**, **Tải Word** on a lesson and a test, with the state in words, polled as the report card files are.

## Checks

1. `make check` green; new tests seen failing first; the PDF and DOCX tests also in a container with Pango and Pandoc.
2. Backend: the DOCX unzipped: OMML present, Vietnamese intact, no answer in **Đề** (search every part of the file and its metadata); a LaTeX that tries to read a file or run on; a path in an image; time-out; a source withdrawn or a right lost after building; another person's export; expiry; School B; RLS.
3. Frontend tests per state; screenshots at 375, 768 and desktop, light and dark, viewed. PDF pages looked at.

## As built (Part A)

What the plan left open, or was decided otherwise:

- `id` in `POST /api/exports/` is the lesson's or the test's. A lesson takes an optional `version` (its number): the API names no other id of a version. Without it: the latest one, or for a colleague the one that is shared. Asking for the same again while it is in progress answers 200 with that one; a new one is 201.
- A version shared in the group library can be exported by whoever reads it there. Đề, too, needs the right to read the answers (`question.view`): it is the plan's rule, and a member who may only grade the test exports neither.
- Đề kèm đáp án has the key in force (`KeyCorrection`), not its reason.
- Only the status, the error with its letters, the file's name, the start of the build and the correction it read ever change (grants and trigger). The file is named before it is written, so whatever a dead worker leaves has a row that expires.
- `tend_exports` is the periodic job. It also ends an export that has been building for 15 minutes, or is queued with no task left; asking again does so for that export too.
- `no_word_export` also when poppler is missing, which turns an SVG into a PNG. Node, Pango or Pandoc missing while building: the export fails with `unavailable`.
- Labels of a labelled image are numbers on the picture with a list under it, in both files.
- A formula wider than the page or its table cell goes on in the next line; one that cannot be broken is written smaller.
- An array with lines between its rows or columns is printed in Word as its source with the note, as Pandoc leaves the lines out without a word. The same note stands for what else Pandoc cannot read (`\colorbox`, `\smash`, mhchem's `<=>>`).
- Italics in a PDF: Be Vietnam Pro Italic is added to the fonts of the report cards, which only had it upright.
- A source is refused as `too_large` over 40,000 nodes, 200 pictures, or 50 MB of pictures or of drawn formulas, each counted at every place it stands.
- The builds have a queue and a worker of their own (`exports`, `backend/README.md`). A member has three in progress at most; a further one is a 409 `too_many_exports`, and asking for one of the three again still answers 200.
- Đề kèm đáp án is not given any more once its test has a later correction of a key than the build read: its file answers 409 `key_corrected`, a new one can be asked for. The export keeps the id of the latest correction the build read with the keys (`correction_read`, 0 without one), so one that was still being saved then counts as later. A file from before that column goes by the times, as it did: refused when a correction is not older than the start of its build. Going back (`migrate exports 0002`) drops the column, and every file goes by the times again.
- Greek, arrows, ≤ ≥ and small digits are drawn by DejaVu Sans, a third bundled font. A letter that none of the three has (nor KaTeX's fonts, in a formula) fails the build as `letters_not_printed`, and the export's answer names them in `letters` (a text of ten at most). They are looked up in the bundled fonts before anything is drawn, so a font of the machine changes nothing; of a Word file only the boards are, as its words are drawn by the fonts of who opens it. The bullet copied from Word (U+F0B7) is printed as "•", a line or paragraph separator (U+2028, U+2029) as a space. WeasyPrint's own warning of an empty box, or of a font that does not load, still fails the build (`failed`). Pandoc's warnings fail it too, except for a formula, which is printed as its source.
- `\ce`, `\pu` and `\tag` without a plain `{…}` after them (`\ce[a]{b}`, `\tag1`) are printed in Word as their source with the note: KaTeX takes the next letter alone.
- Who is no longer a member has no exports: nothing is built or given.
- **The Word file's page** is A4 with the PDF's margins, and its language Vietnamese: Pandoc writes no page size, and LibreOffice then laid it out on the American one; and it names English, the language a word processor checks the spelling in. A picture in a table is no wider than its cell, for the rest was cut off, but never under 0.5 cm: with some nine columns and a list in the cell no room is left by our count, and a picture of no width would not show at all. There it may stand out of the cell and be cut off. The columns' widths in the file add up to the page's: Pandoc counts on a narrower one.
- Temporary folders begin with `school-export-`; `tend_exports` deletes those a dead build left.
- The memory limit is each program's own (Pandoc `-M512M`, Node's heap) and the kernel's for WeasyPrint and poppler, on Linux only.

## As built (Part B)

- One section **Tải về** on a lesson, a shared lesson and a test. A press asks for the file; when it is ready the same button saves it, so that a second press never builds again. The button, the state and the file each name Đề or Đề kèm đáp án.
- **Which version**: a lesson's own page sends the number on the page. A shared lesson is numbered nowhere for a colleague, who sends none; for a member who also reads the later versions the page first asks which one is shared, as none would mean the latest. A ready file is offered only after the page has been read again and still shows what it showed at the press; else the page says that the lesson or test has changed. It says so too of a build that failed and of an export that is gone (404): a colleague is given an export only of the version shared now.
- **A test's export names no version.** When the server answers with a build that had already begun (200, `building`), it may have read the test before its last change: the file is offered with the time it was asked for, beside **Tạo tệp mới**. It is not offered when the test has changed since the press. A new file that is refused leaves the ready one on offer.
- With something unsaved nothing new can be asked for; a finished file can still be saved.
- The exports of this session are kept while the app is open: leaving the page and coming back takes a build up again, a reload does not (the API lists no exports). Asked for again after a reload, a build in progress is the same one, a finished one is built anew. A refusal, of a request or of a file, is kept as long.
- After 2 minutes the page says that it takes longer than usual, after 15, counted from the request also when its state could never be read, that it can be asked for again. Polling ends with the page and rests in a hidden tab.
- **Word**: only asking tells that the server makes no Word files, so the button is there until the first `no_word_export`; from then on no page offers it until the app is loaded again. To know before the press would take a flag in the API.
- The section is on a test only for who is given its answers, and only when it has a question.

## The Word file looked at (2026-12-25)

A lesson with every block and a test of 18 questions, with and without answers, were built in the container of `backend/README.md`, opened in LibreOffice 7.4.7 and (without the answers) 26.8.3 without a screen, and the pages with each kind of block looked at. That is not Microsoft Word: nobody has opened one there.

- Right in both: the Vietnamese, headings, lists, links, tables with their lines, a table over several pages, wide and tall pictures, a board's letters, the numbers on a labelled image, the notes for a formula that cannot be written.
- Wrong and ours, corrected: the page's size, a picture wider than its cell, the language (all three above).
- Wrong in LibreOffice alone, for the equation in the file is as it should be: 7.4 writes red question marks for a charge that is only a sign (`\ce{H+}`), and for a matrix after a sum, and an `R` for ℝ; 26.8 does not. Both show the `&` that aligns the lines of `aligned` (7.4 as ∧ and a question mark), draw a small box before an isotope's numbers and write chemistry in italics; 26.8 puts a limit inside the fraction after it.
- Left as it is: a table's first row is not repeated on the next page, and a row may go on there.

## Not in this slice

Import from Word; several variants of a test with shuffled codes; templates per School; export for students.
