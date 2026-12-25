# Phase 4, slice 2: Subject blocks

Slice 2 of `docs/phase-4.md` (design notes, L5). Standing rules: `backend/CODING_STANDARDS.md`, `frontend/CODING_STANDARDS.md`, `docs/slices/README.md`, `docs/roles.md`. Builds on slice 1.

Two parts, each committed on its own: **Part A, backend**, then **Part B, frontend**. Part A gets a review with a security focus: a stored figure is drawn in another person's browser.

Done when each block is written, shown, and shown again from its snapshot with its library blocked, and a board with script in it is refused.

## Blocks (`content/blocks.py`, pure, called by `schema.py`)

Each is a node with `v: 1`, its source, `alt` (not blank) and `snapshot` (id of a `ContentFigure`, or for a raster a `ContentImage`). Allowed in lessons and, as display only, in questions.

- **`board`** (JSXGraph): `spec` = `{box: [x1, y1, x2, y2], axis, grid, elements: [...]}`, at most 100 elements. An element: `{id, kind, …}` with `kind` one of `point`, `line`, `segment`, `circle`, `polygon`, `function`, `slider`, `text`, `vector`; parents are ids of **earlier** elements (no cycles); coordinates are finite numbers within ±1e6; labels at most 100 characters of plain text; colours by name from our palette. Unknown keys are refused.
- **A function** is text parsed by our own grammar: numbers, `x`, slider ids, `+ - * / ^`, parentheses, unary minus, and `sin cos tan sqrt abs ln log exp`; at most 200 characters, depth 20. One table of cases (accepted, refused, value at three points) in a JSON file both the Python and the TypeScript parser are tested against. The board gets our compiled closure, **never a string**: JSXGraph would read a string as JessieCode; text elements are drawn with `display: "internal"` and never as HTML.
- **`molecule`** (OpenChemLib; the plan had Ketcher, see "Chemical structures" below): `molfile` (at most 50 kB, printable), and optionally `ket`, Ketcher's own source (JSON, at most 100 kB, parsed; only its known top keys).
- **`molecule3d`** (3Dmol.js): `file` (a `ContentFile`), `format` (`pdb`, `sdf`), `style` (`stick`, `sphere`, `cartoon`), `spin` false by default.
- **`labelledImage`**: `image`, `labels`: at most 30 `{x, y, text}`, 0 to 1. Its snapshot is the image; labels are also listed under it.

## Files

- **`ContentFigure`** (tenant, append-only): an SVG reduced on the server: parsed without entities or a DTD (size and depth limited before parsing), rebuilt from an allow-list of elements (`svg g path line polyline polygon rect circle ellipse text tspan defs clipPath title`) and attributes (geometry, `fill`, `stroke`, `transform`, `font-size` and the like; an `id` renamed by us, `clip-path` only to one of ours); no `style`, `script`, `foreignObject`, `image`, `use`, `a`, event attribute or address. At most 500 kB. **Shown only through `<img>`**, never in the page; served with `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; sandbox`, `nosniff`.
- **`ContentFile`** (tenant, append-only): PDB or SDF text, at most 1 MB, ASCII, first lines checked for the format; served as `text/plain` attachment.
- Both follow `ContentImage`: who may read, the check of every id when saving, the table of uses per version (one more column for the kind, or a table each: say which).

## Screen (Part B)

- **Chèn hình** in the editor: Hình học và đồ thị, Công thức cấu tạo, Phân tử 3D, Hình có chú thích. The board's editor is a list of elements with a form each beside the live board (no free code); the others use the library's own editor.
- A block shows its snapshot first; **Mở hình tương tác** loads the library. On a failure the snapshot stays. The snapshot is made at saving; if it cannot be made the block is not saved, and says so.
- Libraries: `jsxgraph`, `openchemlib` (the plan had `ketcher-react` with `ketcher-standalone`), `3dmol`: versions, licences and APIs from their own docs; each its own chunk. Say each chunk's size. If one needs a CSP looser than ours (`unsafe-eval`, WASM), stop at that block and report it: the CSP is not loosened.

## Checks

1. `make check` green; new tests seen failing first.
2. Backend: every key and bound of a spec; an expression with a name, a call, a bracket or a Unicode look-alike outside the grammar; SVG with script, `xlink:href`, `url()`, entities, a billion laughs, CDATA, another namespace, an event attribute in odd case; an id of another person's figure; a file that is not PDB; who may read each; RLS.
3. Frontend tests per state; screenshots at 375, 768 and desktop, light and dark, viewed. Also: no request leaves for another host; the snapshot with the library blocked.

## Not in this slice

Answers read from a block; GeoGebra, Desmos, PhET; animations; editing someone else's SVG; fetching a molecule by its code.

## Deviations (Part A)

- **Every key of a block, a spec and an element is required** (but `ket`, since 2026-12-25), as in the rest of the schema: an element is `{id, kind, label, color}` (`label` may be `""`) and the keys of its kind. `point`: `x, y`; `line`, `segment`, `vector`: `from, to`; `circle`: `center, through`; `polygon`: `points` (3 or more); `function`: `expression`; `slider`: `x1, y1, x2, y2, min, start, max`; `text`: `x, y`, its `label` is the text. Parents are points, a function's names are sliders. No circle by a number, no step of a slider, no domain of a function: the plan names none.
- **`box`** is the upper left and the lower right corner, as JSXGraph's `boundingbox`. **`color`**: `ink`, `muted`, `accent`, `error`, `success` (`tokens.css`). **An `id`** is up to 20 ASCII letters and digits, not `x` and not a function's name. `constructor` is a possible `id`, so the browser must keep elements in a `Map`, not a plain object.
- **Labels, and every text in a `ket`** (`bad_text`): at most 100 characters; letters, marks, digits, punctuation, symbols and the space, without `<`, `>`, `&` and `\` or what folds to one: JSXGraph reads `<value>` in a text as JessieCode. "a < b" on a board is written another way.
- **The grammar** (`content/expressions.py`; cases for both sides in `backend/content/tests/expression_cases.json`): a sign before an exponent as in mathematics (`-x^2` is `-(x^2)`, `2^3^2` is `2^(3^2)`), `log` of base 10, no `2x`, no `1e3`, no `.5`, no `pi` or `e`. A bracket, a minus sign and an exponent each go one deeper. A value is undefined (`null`) where any step is not finite. The server only parses.
- **`snapshot`** is a bare id and its kind follows from the block's: `board` a `ContentFigure`; `molecule3d` a `ContentImage` (WebGL gives pixels); `labelledImage` has none, its image is it; `molecule` a **`ContentImage`, not an SVG**: Ketcher's SVG is drawn by Indigo, which writes each letter as `<use xlink:href="#glyph…">`; without `use` the atoms' names would be gone. `generateImage` gives a PNG.
- **`ket`** is sent as an object (`JSON.parse` of `getKet()`), not as text. Beside the top keys (`ket_version`, `header`, `root`, `molN`, `rgN`) every key inside is on a list, from Ketcher 3.18, and Ketcher's own `image` (it holds a whole SVG) and `text` (a document in a string) nodes are refused: Part B hides those two tools. Monomers and `connections` too. A `molfile` has the shape of one and no `<`, `>`, `&`.
- **Limits of the document stay** (100 kB for a question, 300 kB for a lesson), so a `ket` near its own 100 kB fits a lesson only. A block counts among the images (20 and 50).
- **A test's instructions hold no block** (`image_not_allowed`), as they hold no image.
- **`ContentFigure`**: what is not listed is left out, not refused, with all in it; a document type, another encoding than UTF-8, more than 32 levels, 5,000 elements or 50 in one `clipPath`, or nothing drawn is refused. Depth and count are held while it is read, before anything is made of it. `svg` is the root only. An `id` is kept on a `clipPath` only. A `clip-path` inside a `clipPath` is left out: clips through clips multiply as entities do.
- **For Part B**: `style` is left out, so what JSXGraph says there (the size of a text, `visibility: hidden`) has to be written as attributes before the snapshot is sent, and **a vector's arrowhead is a `<marker>`**, which is not on the plan's list: draw it as a path, or the snapshot shows a segment. Look at the stored figure before saving the block.
- **`ContentFigure` has no width or height**: the figure's `viewBox` says its shape, and an `<img>` takes it from there.
- **For Part B**: the new codes (`bad_text`, `bad_expression`, `too_many_elements`, `figure_not_found`, `file_not_found`, `too_complex`, `empty`) have no Vietnamese message yet. The glossary calls the picture a "Block snapshot": "Snapshot" is a Report card's.
- **`ContentFile`**: the format is judged by the text (`format` of the answer), and a block that says another is `file_not_found`. A PDB file has known records in its first three lines and an atom.
- **Uses per version: a table each** (`QuestionVersionFigure`, `QuestionVersionFile`, `LessonVersionFigure`, `LessonVersionFile`), so that each keeps a foreign key with the School. None is audited, as `ContentImage` and its tables.
- **Who may upload**: `question.author`, as images. **Paths**: `/api/content/figures/` and `/api/content/files/`.
- `content/schema.py`'s small checks moved to `content/checks.py`, which `blocks.py` and `expressions.py` use too.

## Deviations (Part B)

- **`molecule` was stopped with Ketcher, as the plan asks, and is built with OpenChemLib instead** (next section). Ketcher's chemistry is Indigo, compiled to WebAssembly: under `script-src 'self'` Chrome refuses it, it needs `'wasm-unsafe-eval'`. Seen with ketcher-react and ketcher-standalone 3.21.0 (Apache-2.0); Indigo's wasm alone is 11.9 MB, and the packages take 387 MB in `node_modules`. **The app sends no CSP for its own pages yet**: the checks were made with `script-src 'self'` set by hand, under which the app's own inline script in `index.html` and a `data:` font were refused too; neither comes from a block.
- **Libraries and sizes** (their own chunks, minified, then gzip): JSXGraph 1.14.4 (MIT or LGPL-3.0-or-later; used under MIT), 1,043 kB, 261 kB; 3Dmol.js 3.0.0 (BSD-3-Clause), 614 kB, 177 kB. Both are loaded by **Mở hình tương tác** or by a dialog of the editor, never by a page that shows a snapshot. The build drops their licence comments, so their notices are in `frontend/public/third-party-notices.txt`, which a test holds to the installed versions. Both hold an `eval` that is not reached: the built app ran both, and the dialogs, under `script-src 'self'` without it.
- **The curve of a function is a JSXGraph `curve` with our closure**, not a `functiongraph`: that one passes its own `"x"` through JessieCode, which is `eval`.
- **Beside the board's forms is its snapshot as it will be saved**, drawn again at each change, not a board to pull at: what is seen is what is stored. A board with a fault keeps the last right picture and says so.
- **The snapshot of a board**: 640 px wide, on light paper in dark mode too, in the light tokens' colours written out, since a picture has no tokens. Its shape is that of the `box`, between 1:2 and 2:1; beyond that the two axes have different scales. Arrowheads are paths.
- **Ids are made by the editor**, not typed: points A, B…, sliders a, b…. Points and sliders are put before what is made of them, and one that is in use is not removed.
- **A question shows blocks only**: no **Mở hình tương tác** there, for a student or a teacher.
- **The labels of an image** are numbers on the picture and a list under it, so that nothing is cut at 375. The plan has the words on the picture too.
- **The editor of an option or a statement has no Chèn hình**: its line of tools has no room for a word. A block that is in one is shown and kept. A test's instructions have none either, as they take no image.
- **A molecule is a file or pasted text**; its dialog has no preview. 3Dmol.js draws no ribbon from an SDF, and a style that draws nothing is said and not saved.
- **Numbers have a decimal comma**, on the axes and a slider too, and no dot of thousands. "10.000" and "1.125" can be read in two ways: the form asks for "10000" or "10,000" instead of guessing. A picture stored before this keeps its dots until the board is saved again.
- **A block copied from a page that shows it is pasted whole**: its figure carries the source for the editor, which checks it as a stored one. One without its source (a student's question) is left out, and the editor says so.
- **A molecule whose WebGL context the browser takes back stands still** in 3Dmol.js 3.0.0, which listens for it on another canvas than it draws on: the page then shows the snapshot again and says so.
- **A student is given no block's source with a question** (the function of a board, the head of a molecule file): an attempt and its released result hold `v`, the snapshot, the description and the captions with their places, and nothing else of a block, in the question, its options or statements and its solution. The file of a molecule is not served to them through a question either. Staff get the question whole, and a lesson has the source, since students open its blocks. The description is the author's text: the dialogs say that students can read it during the test.

## Chemical structures (2026-12-25, OpenChemLib in place of Ketcher)

**Công thức cấu tạo** is in the menu. Why the library changed is in ADR 0005.

- **The library**: `openchemlib` 9.26.0 (BSD-3-Clause), the version pinned; 1,090 kB minified, 344 kB gzip, in a chunk of its own that only the dialog loads. The built app drew, saved, opened and changed a structure under `script-src 'self'` with no violation from it: no `eval`, no WebAssembly. Its `registerCustomElement` is not used: it puts a `<style>` in the page. A policy for the app needs `img-src data:` (the picture is made from an SVG in a `data:` address, as a board's is; the tools' cursors too).
- **The source is the molfile**, V2000, under three blank lines of ours: a title or a program's name could name the answer. A structure with a `ket` keeps it until it is drawn anew; then the block has the molfile alone.
- **The picture is drawn from the molfile that is saved**, never from the editor, on white, as a PNG. It does not say R or S, nor marks a centre that was left open: the library would, and that can be the question. The editor itself does show them to the teacher. A wedge is drawn as it stands in the file, also where the file's chiral flag is 0 (either form).
- **Without a pointer**: a SMILES or a molfile typed or pasted, or a `.mol` or `.sdf` file (the first structure in it). The page says the formula of what it read.
- **What comes from outside is looked at before the library reads it**: 50,000 characters, 500 for a SMILES, 200 atoms, 20 rings, V2000 only. A V3000 file of ten lines that counts a billion atoms took all of the memory. The rings are what bonds are limited by (219 for 200 atoms): laying out rings that share atoms took 2 seconds for 20, 19 for 31, and did not end for ten atoms with all their 45 bonds, so a limit on the bonds alone would not hold. It leaves out fullerene C60 (31 rings): a picture serves there. A SMILES or a file that is read only in part is refused.
- **Opened and closed, or given another description, a structure keeps its source and its picture.** Where the library cannot be loaded or cannot read what is stored, the picture stays, the dialog says so, and the description can still be changed.
- **A lesson or a question shows the picture only**: there is no **Mở hình tương tác** for a structure, as there is nothing to turn or move.
- **Licences**: the notice of OpenChemLib JS and that of the Java library it is made from (Actelion) are in `frontend/public/third-party-notices.txt`; a test holds the first to the installed version.

A letter typed over an atom needs a click on the drawing first: the library would take the keyboard from a field as soon as the pointer comes over it, and that is stopped.

Known limits: the library's toolbar has buttons of 21 pixels, small for a finger, with no names for a screen reader (the SMILES field is the other way); its dialog for another element, isotope or charge is in English.
