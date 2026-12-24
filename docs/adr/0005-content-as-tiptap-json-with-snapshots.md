# Lesson and question content as Tiptap JSON, each subject block with its source and an SVG snapshot

Lessons and exam questions are stored as Tiptap JSON in Postgres `jsonb`; every subject block (formula, board, molecule) keeps its editable source and an SVG snapshot, so print, Word export and the exam bank reuse it without re-rendering. Subject tools are limited to permissively licensed libraries (KaTeX + mhchem, JSXGraph, Ketcher, 3Dmol.js): GeoGebra and ChemDoodle need paid commercial licences, Desmos and PhET terms could not be confirmed, so none of them is embedded. The cost is designing our own JSON spec for JSXGraph boards and building Word export ourselves.

**Amended 2026-12-24 (phase 3, decision Q11):** a formula has no SVG snapshot. KaTeX gives HTML and MathML, and the LaTeX is the source and is enough to render it again, in print too. The other subject blocks (board, molecule; phase 4) keep theirs. An image is no snapshot either: its node holds the id of an uploaded picture and its description, and the server keeps one allow-list of nodes, marks and attributes (`backend/content/schema.py`) that every document must pass.

**Amended 2026-12-25 (phase 4, slice 2):** the snapshot of a chemical structure and of a 3D molecule is a PNG. Ketcher's SVG draws its letters with `<use>`, which the server's allow-list for SVG leaves out, and 3Dmol.js draws in WebGL.
