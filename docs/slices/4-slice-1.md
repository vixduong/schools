# Phase 4, slice 1: Lessons

Slice 1 of `docs/phase-4.md` (design notes and decisions L1 to L6 there). Standing rules: `backend/CODING_STANDARDS.md`, `frontend/CODING_STANDARDS.md`, `docs/slices/README.md`, `docs/roles.md`. Builds on `backend/content` and the editor of phase 3 slice 1, and on the way a test is given to classes (phase 3 slice 2).

Two parts, each committed on its own: **Part A, backend**, then **Part B, frontend**.

Done when a teacher publishes a lesson to 7A, a 7A student reads it on a phone, a 7B student gets 404, and a later edit reaches students only when published again.

## Terms (`GLOSSARY.md`)

- **Lesson**: written teaching content of one subject and Grade, by one teacher. (A period in the timetable is a period, never a lesson.)
- **Lesson version**: the content at one saving; never changes.
- **Publication**: one version given to one class from a day on.

## Content schema

- `validate(document, profile="question")`: the default stays exactly what it is; `profile="lesson"` adds `heading` (`level` 2 or 3, inline children, only at the top of the document), `callout` (`tone`: `note`, `example`, `remember`; holds blocks, no callout inside one) and the mark `link` (`href`: https, at most 2,000 characters, a host, no user or password, no control character). Limits for a lesson: 5,000 nodes, 300 kB, 50 images.
- A question with one of these is refused as today (test each).
- Links are shown with their host after the text, `rel="noopener noreferrer nofollow"`, new tab.

## Model (new app `lessons`)

- **`Lesson`** (tenant): `subject`, `grade_number` (6 to 12), `author`, `created_at`, `archived_at`. The first three never change (trigger `lesson_frozen`).
- **`LessonVersion`** (append-only): `lesson`, `number`, `title` (at most 200), `chapter` (at most 200), `content`, `search_text`, `made_by`, `made_at`. Unique lesson x number.
- **`LessonVersionImage`**: which images a version uses, written with it, as `QuestionVersionImage`.
- **`LessonPublication`** (append-only but for the withdrawal): `lesson`, `version` (of that lesson: composite key), `school_class` (of the lesson's Grade, in the current School year: trigger), `visible_from` (date), `by`, `at`, `withdrawn_at`, `withdrawn_by`. The newest per lesson x class counts; withdrawn: the class sees nothing of it.
- Audited, with `content`, `search_text` hidden. RLS on all; composite keys.

## Permissions

- `lesson.author` **Author and publish lessons**: the row in `docs/roles.md` exists: ✔ subject teacher own subject; publishing only to classes they teach the subject in on that day. `lesson.view`: 👁 principal board; 👁 group leader, own group; the author. A colleague sees nothing until slice 3. Only the author edits, publishes, archives; once they no longer teach the subject nobody edits, and the principal board may withdraw.
- `lesson.read` for a student: a publication in force of a class they are in today (or a continuing student's last class), `visible_from` reached on the School's day. A former class: no (it is the class's own record, roles.md "After leaving"). Guardians: none (L1).
- **Images**: the read rule of `ContentImage` gains: whoever may read the version shown to them. A student gets the images of the published version only, never those of a later draft.

## API

- `/api/lessons/`: `GET lessons/?subject=&grade=&chapter=&q=&archived=` (cursor), `POST`, `GET lessons/<id>/?version=`, `POST …/versions/` {…, expected}, `/archive/`, `/restore/`, `GET …/publications/`, `POST …/publish/` {classes, version, visible_from}, `POST …/withdraw/` {classes}.
- Student: `GET /api/my-lessons/?subject=` (title, subject, chapter, day; no content), `GET /api/my-lessons/<id>/`: the published version. Its serializer names every field; a test lists them.

## Screen (Part B)

- Nav **Bài giảng**: staff `/lessons`, `/lessons/new`, `/lessons/$lessonId`; the editor of the question bank with headings, callouts and links added by profile. Beside the editor what each class sees now: "7A: bản 3, từ 02/03. Bản đang soạn là 5."
- **Giao cho lớp**: classes, the day, which version. **Thu hồi**.
- Student `/my-lessons` and `/my-lessons/$lessonId`: reading width, headings as an outline, works at 375 px; loads KaTeX with the page and no editor.

## Checks

1. `make check` green; new tests seen failing first.
2. Backend: every new node, mark and attribute accepted in a lesson and refused in a question; hostile links (`javascript:`, `https://user:pass@`, a newline, no host, IDN shown as sent); publish: another class, Grade, year, a class no longer taught, a version of another lesson; before the day; withdrawn; published again; a student of 7B, one who moved class, one who left; images of a draft; author gone; races of versions; RLS; School B; audit without content; query counts.
3. Frontend tests per state; screenshots at 375, 768 and desktop, light and dark, viewed.

## Not in this slice

Sharing with colleagues (slice 3); subject blocks (slice 2); print (slice 4); who opened it (L6); attachments; comments.

## Deviations (Part A)

- **Permissions**: the matrix had the row already, so no action is added: `lesson.view` is `lessons.view`. Writing, archiving and publishing ask `question.author` on the subject, as the online tests do: taught in a secondary class (L3), and the same teachers may upload images. "Teaches it in that class on that day" is the database's (`lessonpublication_taught`).
- **View only**, as with questions: the database does not hold who saves a version, archives or withdraws; that whoever publishes is the author it does.
- **For Part B's nav**: the capabilities `lessons.author` and `lessons.view` also reach a Primary subject teacher, who gets 403 here. For authors `question.author` is the one that agrees with the API.
- **The student's class**: the row's scope is now `latest_class`, the class of today or between school years the last one; taking a test keeps `enrolled_class`. Whoever has no such class (staff, a Guardian, a student who left) gets 403 from `my-lessons/`, a student of another class 404.
- **The board's withdrawal** is open only once the author no longer teaches the subject in any secondary class, as with online tests. The author can then no longer withdraw it either.
- **The newest publication counts alone**: one for a later day takes away what the class sees until that day, and withdrawing does not bring an older one back. Part B should say the first before publishing.
- **Archiving** takes a lesson out of the staff's list and changes nothing for its classes; an archived lesson can still be saved and published. To take it from a class it is withdrawn.
- **Callouts** stand at the top of the document only, as headings do: so none is in another, through a list or a table either. A heading, like every block but a paragraph, is not empty (`malformed`): Part B's editor leaves an empty one out.
- **Links** (`bad_link`): beside the plan's list no space, backslash or invisible character anywhere, a host of letters, digits, "-", "_" and dots (no `%`, no IPv6 in brackets) and a port up to 65535, so that the host shown is the one the browser opens. The mark holds `href` alone: Tiptap's `target`, `rel` and `class` are not sent (`unknown_attribute`). The host shown is Part B's.
- **Publishing**: `version` is the version's number, so another lesson's cannot be named (`not_found`; the database holds it too). `visible_from` left out is today, by the School's clock. Both `publish/` and `withdraw/` are all classes or none, and answer as `publications/`: the newest row per class. A withdrawal of what is not in force is `not_published`.
- **Paths**: `/api/lessons/…` and `/api/my-lessons/…`.
- `LessonVersionImage` is not audited, as `QuestionVersionImage`. An inactive subject gets no new lesson (`lesson_subject_is_active`).
- `q` searches the title and the content of the latest version.

## Deviations (Part B)

- **Who sees the menu entry**: staff by `question.view` (the button and `/lessons/new` by `question.author`), a student by a `lessons.view` scope of the kind `latest_class`. A Primary teacher who types the address, and whoever has no class at `/my-lessons`, is told so, and nothing is asked of the server.
- **No filter by chapter** in the staff's list: no endpoint names the chapters of lessons. The words, subject, Grade and "Đã cất" are there. The chapters suggested while writing are those of the question bank.
- **Classes to give a lesson to** come from `gradebooks/mine`, which names no Grade: the dialog lists every class the member teaches the subject in this year and says the lesson's Grade. A refusal is said with the class when one was chosen; of several the server does not say which, so none is named.
- **The day**: one left as it stands is not sent, so that "today" is the server's. An empty one is refused on the page, since without a day the server gives the lesson out today.
- **Editor**: a callout goes round the whole block the caret is in and comes off with the same button; a heading is offered only at the top of the document. A pasted `h1` or `h2` becomes the large heading, the others the small one, in a list or a table a plain line. A link the server would refuse is refused at once, by the same rule.
- **Reading**: words of one link that are marked differently make one link with its host once. A link that breaks the rule, which the server never stores, is drawn as text. The list of headings is shown from two headings on.
- **Wide content**: a table, and a paragraph with a formula wider than the page, scroll alone; also in questions and online tests, which share the drawing. Such a box has a `tabindex` only while it is too wide (Safari gives the keyboard no way in without one), and none in an option's label, where a press must choose the option.
- **A new lesson or question whose answer was lost** is held: the page says to look at the list, which opens in a new tab, and goes on when told that it is not there.
- The class list shows each class once; a lesson given again in a later School year would list two classes named alike, since `publications/` names no year.
