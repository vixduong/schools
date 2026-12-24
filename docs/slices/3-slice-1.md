# Phase 3, slice 1: Content schema and question bank

Slice 1 of `docs/phase-3.md` (design notes and decisions Q1 to Q11 there). Standing rules: `backend/CODING_STANDARDS.md`, `frontend/CODING_STANDARDS.md`, `docs/slices/README.md`, `docs/roles.md`; ADR 0005, amended here (Q11).

Two parts, each committed on its own: **Part A, backend**, then **Part B, frontend**. Part A gets a review with a security focus before Part B starts: from here on one person's rich content is shown to another.

Done when a Chemistry teacher writes a question with `\ce{}`, an image and four options, a colleague of the group finds it and copies it, a teacher of another group does not see it, and markup or an unknown node sent straight to the API is refused.

## Terms (`GLOSSARY.md`)

- **Question**: one item of the bank, of one subject and Grade, with a history of versions.
- **Question version**: the content, options and answer of a question at one saving; never changes. The latest is the one shown.
- **Subject group's bank**: the questions a subject group's teachers share.

## Content schema (new app `content`)

`content/schema.py`, pure: `validate(document) -> Document` raises on anything not listed. A document is `{"v": 1, "type": "doc", "content": [...]}`.

- Nodes: `paragraph`, `text`, `hardBreak`, `bulletList`, `orderedList`, `listItem`, `table` with its rows and cells (no merged cells), `mathInline` and `mathBlock` (`latex`, at most 2,000 characters), `image` (`id`, `alt` not blank). Marks: `bold`, `italic`, `underline`, `subscript`, `superscript`. No link, no heading, no style, no HTML node. An attribute not listed is refused, not dropped.
- Limits: depth 12, 2,000 nodes, 100 kB, 20 images. No NUL character. LaTeX commands that fetch, define or attach (`\href`, `\url`, `\includegraphics`, `\html*`, `\def`, `\newcommand` and the like) are refused by name; the browser renders with `trust: false` as well.
- `plain_text(document)`: the text with LaTeX, for search. `image_ids(document)`.

**`ContentImage`** (tenant): `file`, `content_type`, `sha256`, `width`, `height`, `uploaded_by`, `uploaded_at`. PNG, JPEG or WebP by its first bytes, at most 5 MB and 20 megapixels, re-encoded by Pillow so that metadata (a phone's location) and anything appended is gone; no SVG. Append-only.
- Who may read one: its uploader, and whoever may read a question version (later a test or an attempt) that uses it. Which versions use it is a table, `QuestionVersionImage`, written with the version.
- **Saving checks every referenced image**: the author may already read it, else 400 `{"content": ["image_not_found"]}`, the same words as for an id that does not exist. Otherwise pasting an id would open another group's image.
- Served by `GET /api/content/images/<id>/` with the type we stored, `X-Content-Type-Options: nosniff`, `Content-Disposition: inline` with a name of ours, private caching.

## Model (new app `online_tests`)

- **`Question`** (tenant): `subject` (active, of the School), `grade_number` (6 to 12: check), `author` (Membership), `created_at`, `archived_at`, `copied_from` (a question version, or null). `subject`, `grade_number` and `author` never change (trigger `question_frozen`); a wrong one is archived and copied.
- **`QuestionVersion`** (tenant, append-only): `question`, `number` (1, 2, …; unique per question), `kind` (`single_choice`, `true_false`, `short_answer`, `written`), `chapter` (at most 200), `difficulty` (`know`, `understand`, `apply`), `content`, `options` (list of `{id, content}`), `answer`, `solution`, `search_text`, `made_by`, `made_at`.
  - `single_choice`: 2 to 6 options, one id in `answer`. `true_false`: exactly 4 statements, `answer` a boolean per id. `short_answer`: 1 to 10 accepted answers of at most 100 characters, and `match_case` (Q6). `written`: no options; `answer` empty.
  - Option ids are random (8 characters, made by the server at each saving), so neither an id nor the stored order says which is right. An answer names an id of its own options (check in the view and in a trigger, `questionversion_answer_fits`).
  - `answer` and `solution` (a worked solution, a document or null) are never inside `content`. One serializer for staff, `QuestionSerializer`; a test lists the fields of every serializer that a student's endpoint may use later, so that adding `answer` or `solution` fails.
  - `kind` may change between versions.
- Audited: `Question` (all), `QuestionVersion` with `content`, `options`, `answer`, `solution`, `search_text` hidden. RLS on all; composite keys.

## Permissions

New action `question.author`: ✔ subject teacher, own subject (any class); ✘ for the group leader unless they teach. New action `question.view`: 👁 principal board; 👁 group leader, own group; 👁 subject teacher, the subjects of the groups they teach in. In `docs/roles.md`: **Write questions for the bank**, **See the question bank**. The School admin, homeroom teacher, students and Guardians see none.

- Only the author saves a new version or archives (view, 403 for others who may read). Whoever may read and author in the subject may copy.
- A subject with no group: its own teachers only (Q4). The right to edit ends with the assignment; the questions stay in the bank.
- A Primary teacher has no bank yet: the subject must be taught in a secondary class by that person, or in a group with one.

## API (`/api/online-tests/`)

- `GET questions/?subject=&grade=&kind=&difficulty=&chapter=&q=&mine=&archived=`: page of 50, newest first, content without answers in the list; a fixed number of queries. `q` searches `search_text` without accents and case.
- `GET questions/<id>/`: latest version with answer and solution, `can`; `?version=` for an earlier one. `POST questions/`; `POST questions/<id>/versions/` {…, expected}: `changed_meanwhile` when `expected` is not the latest number. `POST questions/<id>/archive/`, `/restore/`. `POST questions/<id>/copy/` {subject, grade_number}.
- `GET chapters/?subject=&grade=`: the chapters used in that bank. `POST /api/content/images/`.
- A question the member may not read is 404.

## Screen (Part B)

- Nav **Ngân hàng câu hỏi** for `question.view`: `/questions` with filters in the URL (Môn, Khối, Chương, Mức độ, Dạng, Của tôi), results as a plain list with the rendered question.
- `/questions/new`, `/questions/$questionId`: the editor. Toolbar: chữ đậm, nghiêng, gạch chân, chỉ số trên, chỉ số dưới, danh sách, bảng, **Công thức**, **Hình ảnh**. A formula opens a field for LaTeX with a live preview and short examples (phân số, căn, `\ce{H2SO4}`); an error is said in words and never breaks the page. An image asks for its description.
- Options as rows, each with its small editor and the choice of the right one; true or false per statement; accepted answers as rows; **Lời giải** folded.
- Unsaved work: a leave prompt and a draft on the device (`lib/drafts.ts`); a save refused as `changed_meanwhile` keeps what was typed.
- `components/content/`: one `ContentView` that renders the JSON from the allow-list, and one `ContentEditor`. The editor and KaTeX load with their routes, not with the app: the first page's bundle does not grow (say the size before and after).
- New dependencies: `@tiptap/react` with the extensions used, `katex` (mhchem from `katex/contrib/mhchem`). MIT each; versions and APIs from their docs. MathLive is left out until a teacher asks.

## Checks

1. `make check` green; new tests seen failing first.
2. Backend: every refused node, attribute, mark, limit and command, by API and for a version written directly where a trigger holds it; hostile documents (deep nesting, a string where a list belongs, huge numbers, duplicate keys); an image that is really HTML or SVG, a decompression bomb, one with GPS data; another group's image id; every role and School B; author gone; versions race; answers nowhere in the list; audit without content; RLS; query counts.
3. Frontend: rendering of each node; a document with an unknown node shows a plain message; a formula with `\href{javascript:…}` renders no link; keyboard use of the toolbar and labels; screenshots at 375, 768 and desktop, light and dark, viewed, with Vietnamese inside a formula.

## Not in this slice

Tests, attempts and grading (slices 2 to 4); drag to resize, merged table cells, links; subject blocks of phase 4; import from Word; deleting an unused image; sharing a question with another group; approval of questions.

## Deviations (Part A)

- **Permissions**: a question has a subject and no class, so the engine takes a `Subject` as a target, with `visible_subjects` and two scopes: `secondary_subjects` (taught in a secondary class) and `secondary_groups` (those and every subject of their groups). The matrix's words are "own subject, any class", "own group" and "own groups' subjects".
- **Nodes**: cells are `tableCell` and `tableHeader`, rows `tableRow`. Lists, rows and cells take **no attributes**, so Part B's editor sends its JSON without Tiptap's defaults (`start`, `colspan`, `rowspan`, `colwidth`); left out, they are the defaults when it is opened again. A list item starts with a paragraph, and marks may be on any inline node, as the editor writes them. Lone surrogates are refused beside NUL (Postgres stores neither).
- **An empty document** (no text, formula or image) is refused as `required`, in the content, an option or the solution; no solution is `null`.
- **LaTeX**: a refused command is found after any backslash, also right after a line break: `\\def` needs a space (`\\ def`). KaTeX's `\verb` could otherwise hide a link from the check.
- **View only**: the document's allow-list is Python's and no trigger repeats it; the triggers hold the options' and the answer's shape, the active subject and what never changes.
- **`answer`** is `{"option": id}`, `{"statements": {id: true or false}}`, `{"accepted": [...], "match_case": …}` or `{}`. The ids the client sends for options only tie the answer to an option; every saving replaces them.
- **`image_not_found`** is under the field that names the image: `content`, `options` or `solution`.
- **Who may upload an image**: whoever has `question.author` for some subject. There is no limit on how many. `ContentImage` and `QuestionVersionImage` are not audited; both are append-only and the first says who uploaded it. Of an animated picture the first frame is kept, and a colour profile is dropped.
- **Lists** page by a `cursor`, as the audit log does. Filters and `q` look at the latest version; `q` searches the content and the options, never the solution. `archived=1` lists the archived ones only. A member with no bank gets 403 from the lists and 404 from a question.
- `GET subjects/` (added with slice 2): the subjects whose questions the member may read, by name, as `{id, name, can_author}`; the screen has no other way to name them.
- **Copy** goes into any subject the copier writes for, also another one of the group; `can.copy` says there is one. `copied_from` is stored and not shown.
- A body of more than 1 MB is refused before it is parsed, and one nested past Python's limit is a 400. An upload's length is checked before the sign-in, whose CSRF check would otherwise read the whole form; without a length it is a 411.
- **For slices 2 and 3**: `QuestionVersionImage` does not say whether an image is the solution's. A student's right to an image is to be taken from the content and the options, not from that table.

## Review fixes (Part A)

- **Cursor**: a position that is no number is a 404 "Invalid cursor", as DRF answers one it cannot read, in this list and in the audit log (`config.pagination.NewestFirst`).
- **Uploads**: the length check before the sign-in is `config.uploads.BoundedUploadMixin`, for the images and for the transfer document of phase 1a, whose own check came after the CSRF check had read the form. A request that is too long is now refused before the member's right is asked.
- **WebP**: the canvas is read from the header before Pillow opens the file: Pillow makes the canvas on opening, and refuses by itself only above 179 megapixels.
- **Search**: compatibility signs are taken apart before case is dropped ("℃" is found by "°c"). `search_text` written before this fix keeps the old form until its question is saved again.
- **The list** does not load `answer`, `solution` and `search_text`.
- **Combining marks are not capped**: folding a letter with 50,000 of them takes 2 ms on Python 3.13.15.

## Deviations (Part B)

- **Subjects**: no endpoint names a teacher's subjects (`/api/setup/subjects/` needs `school.configure`). The names come from the member's gradebooks; the filter Môn adds the subjects of the questions on the first page, and all active ones for who may read them.
- **Đã cất** is one more filter, so that an archived question can be found and taken back. Copy, archive and restore are buttons on the question's page.
- **Not on the screen**: the search `q` and the earlier versions, which the Screen section does not name.
- **Editor**: typing "1. " or "**" formats nothing. Tables get buttons to add and delete rows and columns. A paste is reduced to the schema and says what was left out: pictures, drawn formulas, links and headings; a merged cell is split, its text in the first cell and blank ones after it. A list from Word stays as lines with their bullets, since Word writes no list.
- **A draft on the device** is restored or dropped before writing goes on.
- **Formulas**: the box clips with `contain: paint`, since `overflow` would move an inline formula off its line. jsdom draws nothing, so this was checked in Chrome and has no test in the suite.

## Review fixes (Part B)

- **A formula more than 100 em high is not drawn** (our words for an unreadable one): `maxSize` caps no negative size. Every vertical length KaTeX writes counts, added up line by line, not the struts alone: `\smash` and `\\[-9999em]` leave those small.
- **A table's buttons** are before the text, where Shift+Tab reaches them; Tab moves between cells. The row shows while the text has a table, its buttons off outside one: appearing with the caret, it moved another cell under a pressed mouse and selected it.
- **Drafts**, on every screen: leaving the page or closing the tab writes the typed parts again, beside what another tab stored, unless someone signed out on this browser since the screen opened. A new question has a draft id of its own (`question-new-<id>`); the newest one left unsaved, the old `question-new` too, moves under the next new screen's id. If its tab is still open, that leaves a second copy, offered until dropped; dropping it leaves the open tab nothing stored until it types or is left.
- **A right to edit lost while typing** keeps the form, with a message and no saving; with nothing typed the question is shown to read.
- **A question with a node or mark the page does not know** is not saved from it.
- **Difficulty** reads Biết, Hiểu, Vận dụng (`docs/phase-3.md` Q3).
- **First page** (before Part B → after it): entry JS gzip 87.95 → 88.33 kB, all preloaded JS 122,636 → 123,246 B, CSS 23,229 → 23,510 B.
