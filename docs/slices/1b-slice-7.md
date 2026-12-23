# Phase 1b, slice 7: Report card files

Slice 7 of `docs/phase-1b.md`. Standing rules as slice 6; Circular 70/2026 Art. 16.3; `docs/tech-stack.md` (PDF: WeasyPrint; files: `django-storages`; tasks: `django-tasks`). Builds on slice 6.

Two parts, each committed on its own: **Part A, backend**, then **Part B, frontend** (small: actions on slice 6's class screen).

Done when a class's PDFs and XML are built by a task and downloaded by the right roles, each XML validates against the schema in the repo, and every download leaves a card event.

## Model (app `report_cards`)

- **`CardFile`** (tenant, append-only): `card`, `kind` (`xml`, `pdf`), `file` (`<school_id>/report-cards/<card number>.<ext>`), `sha256`, `built_at`. Unique per card x kind. Trigger `cardfile_card_issued`: the card is `issued` when the file is added; the file of a card revoked later stays readable. Audited with `file` hidden.
- `CardEvent` gains `downloaded` (kind, member).

## Building

- `POST report-cards/build-files/` {school_class}: queues `build_class_files(school_id, class_id)`, which builds the missing files of the class's issued cards, one card per `school_scope` transaction, the file written before its row and removed if the row fails. Running it again builds only what is missing. The task logs card ids and counts, never names or values, and one failing card does not stop the others.
- **Everything comes from the snapshot and its signatures**, never from live tables: the same card always gives the same content. (As built, the PDF has one exception: signers' names, under Deviations.)
- **XML** (`report_cards/xml.py`): the shape of Decision 3016 as the mirror describes it (`HOC_BA` > `DU_LIEU_HOC_BA`, signatures by `GVBM`, `GVCN`, `CBQL`, `KY_PHAT_HANH`; UTF-8, tags without diacritics, empty values left out, dates `dd/MM/yyyy`, times ISO 8601). Schema `report_cards/schemas/hoc-ba-unverified.xsd` is written by us from that description. The file carries a comment and the docs a line: **unverified, not accepted by the Ministry**, until ticket 12 brings the official schema. A file that does not validate is not saved.
- **PDF** (`report_cards/pdf.py`): WeasyPrint from one Django template, A4, Be Vietnam Pro embedded from the repo, the template's own CSS. The URL fetcher serves the font files only and refuses every other address. Page foot: the card's number and "Bản thể hiện của học bạ số, không thay thế bản số đã ký". Django autoescape on: names and comments are text.
- New dependencies: `weasyprint`, `lxml`. WeasyPrint needs Pango: `backend/README.md`, the CI workflow and `make check` on a machine without it (a clear message, not a stack trace).

## Permissions and API (under `/api/setup/`)

New row **Build report card files** (`report_card.build`): ✔ School admin, ✔ principal board. The School admin starts the build and sees counts only, no card, name or file. Downloads need `report_card.view` (principal board, homeroom teacher of the class).

- `GET report-cards/build-files/?school_class=`: issued, built, failed counts (`report_card.build`).
- `GET report-cards/<id>/files/<kind>/`: the file, headers as the transfer document of 1a slice 6; one `downloaded` event.
- `GET report-cards/files/?school_class=&kind=pdf`: a ZIP of the class's files (stdlib `zipfile`), one event per card.

## Screen (Part B)

On `/classes/$classId/report-cards`: **Tạo tệp** with progress ("12/38 học bạ đã có tệp"), **Tải PDF cả lớp**, and per card **PDF** and **XML**. The School admin gets the build action on `/setup` classes only if a class list exists there; otherwise the principal board alone uses it from this screen.

## Checks

1. `make check` green; new tests seen failing first.
2. Backend: XML validates and a broken one is refused; every snapshot case of slice 6 (carried, comment-only, lifted, pending, award, long names, a comment with `<script>` and `file://`); the fetcher refuses `http`, `file` and data outside the fonts; the PDF opens, has the font embedded and the text in it; re-run builds nothing; a failing card; a revoked card; roles; School B; events; the log holds no names.
3. The PDF rendered to an image and viewed, with a long name, 14 subjects and a long comment. Screenshots at 375, 768 and desktop, light and dark.

## Not in this slice

XML signatures (slice 6's `payload_format`); PDF/A; the Ministry's display template; submission; copies for a named recipient and transfer (slice 8); Guardians and students (slice 10); deleting files after a retention period (the period is not known).

## Deviations (Part A)

- **Signers' names.** A signature row holds the member, not a name. The PDF's signature list names each signer, **read from their account when the file is built**: the one value not from the snapshot or the signatures, so an account renamed before the build shows the new name (a built file does not change). Freezing the name with the signature would close this (a later slice, or a decision here). The XML names no signer. The teachers the snapshot names beside the subjects are those in force when the card was made, not necessarily who signed.
- **The rules' source** is written in Vietnamese in the PDF, by the screens' rule (`sourceName`); the XML keeps it as stored.
- **Signatures in the XML** carry the provider's value and certificate with `DINH_DANG_DU_LIEU_KY` and the hash: they sign the snapshot, not the XML. **Open:** the API never returns the signature itself (`CardSignatureSerializer`), but whoever downloads the XML, the homeroom teacher too, now has it and the certificate. To decide before real files are built.
- **`failed`** is kept nowhere in the model: it is the return value of the class's latest build task, 0 while one is queued or running. `built` counts issued cards that have both files. `POST build-files/` answers 202 with the counts.
- **One School scope per card and kind**, not per card, so a PDF that fails leaves the XML. The card is locked meanwhile.
- **The class ZIP** holds only issued cards; a revoked card's files are downloaded one by one. A file or a ZIP with nothing in it is 404. Names are the card numbers, the ZIP `report-cards-<class>-<kind>.zip`.
- **`CardEvent.file_kind`** says which file a `downloaded` event is of. The audit log hides `CardFile.sha256` as well as `file`.
- **Fonts.** The bundled @fontsource subsets (Latin and Vietnamese, 400 and 700) are merged into one font per weight in memory: as two, the PDF's text could not be searched or copied.
- **PDF tests need poppler** beside Pango (`pdftotext`, `pdffonts`), in place of a PDF library.
- **Logging.** `weasyprint` and `fontTools` log from WARNING up: their progress lines say which glyphs a card has.
