# Phase 4, slice 2: Subject blocks

Slice 2 of `docs/phase-4.md` (design notes, L5). Standing rules: `backend/CODING_STANDARDS.md`, `frontend/CODING_STANDARDS.md`, `docs/slices/README.md`, `docs/roles.md`. Builds on slice 1.

Two parts, each committed on its own: **Part A, backend**, then **Part B, frontend**. Part A gets a review with a security focus: a stored figure is drawn in another person's browser.

Done when each block is written, shown, and shown again from its snapshot with its library blocked, and a board with script in it is refused.

## Blocks (`content/blocks.py`, pure, called by `schema.py`)

Each is a node with `v: 1`, its source, `alt` (not blank) and `snapshot` (id of a `ContentFigure`, or for a raster a `ContentImage`). Allowed in lessons and, as display only, in questions.

- **`board`** (JSXGraph): `spec` = `{box: [x1, y1, x2, y2], axis, grid, elements: [...]}`, at most 100 elements. An element: `{id, kind, …}` with `kind` one of `point`, `line`, `segment`, `circle`, `polygon`, `function`, `slider`, `text`, `vector`; parents are ids of **earlier** elements (no cycles); coordinates are finite numbers within ±1e6; labels at most 100 characters of plain text; colours by name from our palette. Unknown keys are refused.
- **A function** is text parsed by our own grammar: numbers, `x`, slider ids, `+ - * / ^`, parentheses, unary minus, and `sin cos tan sqrt abs ln log exp`; at most 200 characters, depth 20. One table of cases (accepted, refused, value at three points) in a JSON file both the Python and the TypeScript parser are tested against. The board gets our compiled closure, **never a string**: JSXGraph would read a string as JessieCode; text elements are drawn with `display: "internal"` and never as HTML.
- **`molecule`** (Ketcher): `ket` (JSON, at most 100 kB, parsed; only its known top keys) and `molfile` (at most 50 kB, printable).
- **`molecule3d`** (3Dmol.js): `file` (a `ContentFile`), `format` (`pdb`, `sdf`), `style` (`stick`, `sphere`, `cartoon`), `spin` false by default.
- **`labelledImage`**: `image`, `labels`: at most 30 `{x, y, text}`, 0 to 1. Its snapshot is the image; labels are also listed under it.

## Files

- **`ContentFigure`** (tenant, append-only): an SVG reduced on the server: parsed without entities or a DTD (size and depth limited before parsing), rebuilt from an allow-list of elements (`svg g path line polyline polygon rect circle ellipse text tspan defs clipPath title`) and attributes (geometry, `fill`, `stroke`, `transform`, `font-size` and the like; an `id` renamed by us, `clip-path` only to one of ours); no `style`, `script`, `foreignObject`, `image`, `use`, `a`, event attribute or address. At most 500 kB. **Shown only through `<img>`**, never in the page; served with `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; sandbox`, `nosniff`.
- **`ContentFile`** (tenant, append-only): PDB or SDF text, at most 1 MB, ASCII, first lines checked for the format; served as `text/plain` attachment.
- Both follow `ContentImage`: who may read, the check of every id when saving, the table of uses per version (one more column for the kind, or a table each: say which).

## Screen (Part B)

- **Chèn hình** in the editor: Hình học và đồ thị, Công thức cấu tạo, Phân tử 3D, Hình có chú thích. The board's editor is a list of elements with a form each beside the live board (no free code); the others use the library's own editor.
- A block shows its snapshot first; **Mở hình tương tác** loads the library. On a failure the snapshot stays. The snapshot is made at saving; if it cannot be made the block is not saved, and says so.
- Libraries: `jsxgraph`, `ketcher-react` with `ketcher-standalone`, `3dmol`: versions, licences and APIs from their own docs; each its own chunk. Say each chunk's size. If one needs a CSP looser than ours (`unsafe-eval`, WASM), stop at that block and report it: the CSP is not loosened.

## Checks

1. `make check` green; new tests seen failing first.
2. Backend: every key and bound of a spec; an expression with a name, a call, a bracket or a Unicode look-alike outside the grammar; SVG with script, `xlink:href`, `url()`, entities, a billion laughs, CDATA, another namespace, an event attribute in odd case; an id of another person's figure; a file that is not PDB; who may read each; RLS.
3. Frontend tests per state; screenshots at 375, 768 and desktop, light and dark, viewed. Also: no request leaves for another host; the snapshot with the library blocked.

## Not in this slice

Answers read from a block; GeoGebra, Desmos, PhET; animations; editing someone else's SVG; fetching a molecule by its code.
