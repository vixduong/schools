# Phase 1b, slice 7: Report card files

Slice 7 of `docs/phase-1b.md`. Standing rules as slice 6; Circular 70/2026 Art. 16.3; `docs/tech-stack.md` (PDF: WeasyPrint; files: `django-storages`; tasks: `django-tasks`). Builds on slice 6.

Two parts, each committed on its own: **Part A, backend**, then **Part B, frontend** (small: actions on slice 6's class screen).

Done when a class's PDFs and XML are built by a task and downloaded by the right roles, each XML validates against the schema in the repo, and every download leaves a card event.

## Model (app `report_cards`)

- **`CardFile`** (tenant, append-only): `card`, `kind` (`xml`, `pdf`), `file` (`<school_id>/report-cards/<card number>.<ext>`), `sha256`, `built_at`. Unique per card x kind. Trigger `cardfile_card_issued`: the card is `issued` when the file is added; the file of a card revoked later stays readable. Audited with `file` hidden.
- `CardEvent` gains `downloaded` (kind, member).

## Building

- `POST report-cards/build-files/` {school_class}: queues `build_class_files(school_id, class_id)`, which builds the missing files of the class's issued cards, one card per `school_scope` transaction, the file written before its row and removed if the row fails. Running it again builds only what is missing. The task logs card ids and counts, never names or values, and one failing card does not stop the others.
- **Everything comes from the snapshot and its signatures**, never from live tables: the same card always gives the same content.- **XML** (`report_cards/xml.py`): the shape of Decision 3016 as the mirror describes it (`HOC_BA` > `DU_LIEU_HOC_BA`, signatures by `GVBM`, `GVCN`, `CBQL`, `KY_PHAT_HANH`; UTF-8, tags without diacritics, empty values left out, dates `dd/MM/yyyy`, times ISO 8601). Schema `report_cards/schemas/hoc-ba-unverified.xsd` is written by us from that description. The file carries a comment and the docs a line: **unverified, not accepted by the Ministry**, until ticket 12 brings the official schema. A file that does not validate is not saved.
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

- **Signers' names** are frozen at signing: `CardSignature.signer_name`, set by the database from the signer's account when the signature is recorded (trigger `cardsignature_signer_name`, migration 0007, which names the signatures made before it). The PDF and the card's signature list read it. It is in the audit log, which hides no person's name today. The XML names no signer. The teachers the snapshot names beside the subjects are those in force when the card was made, not necessarily who signed. **The principal's name** is on a card's PDF as the signer of that step.
- **The rules' source** is written in Vietnamese in the PDF, by the screens' rule (`sourceName`); the XML keeps it as stored.
- **Signatures in the XML** carry the provider's value and certificate with `DINH_DANG_DU_LIEU_KY` and the hash: they sign the snapshot, not the XML.
- **The XML is downloaded with `report_card.manage` only** (decided in review), one card's or the class ZIP: a personal certificate may hold an identity number, and a built file is never replaced. The PDF stays with `report_card.view`. The class list's `can` (`GET report-cards/?school_class=`) holds **`download_xml`** for who may; Part B shows the XML download only then. Others get 403, also where there is no file.
- **`failed`** is kept nowhere in the model: it is the return value of the class's latest build task, 0 while one is queued or running. `built` counts issued cards that have both files. `POST build-files/` answers 202 with the counts.
- **One School scope per card and kind**, not per card, so a PDF that fails leaves the XML. The card is locked meanwhile.
- **The build waits behind signing polls** (same queue, `priority=-10`): a request expires after ten minutes. A build already running is not interrupted. The task takes `member_id`, who asked, and the audit log names them on each file's row.
- **A failed build step.** A written file whose row did not come is removed only after a look, under the card's lock, finds no row naming it; a commit whose answer was lost keeps its file and counts as built. If the look or the removal fails, or a write stops midway, the log says a file may be left in storage.
- **The class ZIP** holds only issued cards; a revoked card's files are downloaded one by one. A file or a ZIP with nothing in it is 404. Names are the card numbers, the ZIP `report-cards-<class>-<kind>.zip`.
- **`CardEvent.file_kind`** says which file a `downloaded` event is of. The audit log hides `CardFile.sha256` as well as `file`.
- **Fonts.** The bundled @fontsource subsets (Latin, Latin Extended and Vietnamese, 400 and 700) are merged into one font per weight in memory: as several, the PDF's text could not be searched or copied. Be Vietnam Pro lacks some letters of minority names: č is in Latin Extended; ŏ ĕ ĭ ŭ ƀ and their capitals are in none of the package's subsets. They are drawn from a second bundled font, Noto Sans (`@fontsource/noto-sans` 5.3.1, Latin Extended, 400 and 700, OFL), the PDF's fallback. **Open:** the combining breve alone (U+0306, as in ơ̆) is in neither font; it still needs a font of the server.
- **PDF tests need poppler** beside Pango (`pdftotext`, `pdffonts`), in place of a PDF library.
- **Logging.** `weasyprint` and `fontTools` log from WARNING up: their progress lines say which glyphs a card has.

## Deviations (Part B)

- **Who may.** The list's `can` says nothing about building, so "Tạo tệp" and the counts follow `report_card.build` in the member's capabilities. The XML button and its note follow `download_xml`.
- **A queued build** reads the same as none (`failed` is 0 for both). The counts are polled only after this screen's own "Tạo tệp", until built and failed reach the issued cards it asked for. After a reload they are read once, and again on return to the tab. A `building` flag in the counts would close this.
- **A homeroom teacher** is refused the counts, so their class ZIP can hold part of the class without saying so.
- **Revoked cards** have no buttons; their files are reached through the API only.
- **No XML ZIP button**: the screen names the class's PDFs only.

## Deviations (Part B, review fixes)

- **Writes while offline.** The app's mutations run with `networkMode: "always"` (`makeApp`): a press with no connection fails at once with the network message, and nothing runs by itself on reconnect. This covers every write, not only this screen's. Marking a notice read is no longer queued: it stays unread until opened again.
- **Reads while offline** are unchanged (TanStack's default): a refetch pauses, the screen keeps what it had and says nothing, and the read runs on reconnect. A first read shows the loading line until then.
- **Following a build** ends when the build does, and on any read of the counts that still fails after its retries (a refusal and an outage look the same here): "Tạo tệp" is offered again and the alert says to reload.
- **"Chưa có tệp"** is cleared when the number of cards with files changes, which only a member who reads the counts can see.
- **Failures are said at once** on `/sign`, the report cards, traits, conduct and gradebook screens: their failure messages no longer wait for the re-read (the grid's cell save says its own at once, but keeps the cells locked until the re-read ends). Refused rows of a rating sheet or of comments still wait for it, since the focus needs the list read again. Semester locks and leave requests (decide, cancel) wait only after a success. The bell schedule, the timetable and the subjects page read again only after a success, so no failure of theirs waits; marking a notice read says no failure.
- **A failed write holds its form until it is read again** (rating sheets, comments, the transfer dialog): the answer of a saved write can be lost, and the old value typed back would pass for no change. Fields, discard and Lưu are held while that read runs, not while it is paused (offline); if it fails after its retries they open on the old values. The transfer dialog does not hold on a refusal (the server's or its own). The grid needs nothing: its cells stay locked until the read ends.
- **A transfer's 201 and 200 are the gradebook**: the dialog shows them and reads nothing more of its own.
