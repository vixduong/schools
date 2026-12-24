# Phase 2, slice 2: Qualities and competencies

Slice 2 of `docs/phase-2.md`. Standing rules as slice 1; Circular 27/2020 Art. 5.1.b, 7.2 (`docs/research/assessment-regulations.md`, "Primary"). Builds on slice 1 and copies the pattern of conduct (`docs/slices/1b-slice-3.md` with its review fixes: the class that decides is the student's class on D = the earlier of today and the term's last day).

Two parts, each committed on its own: **Part A, backend**, then **Part B, frontend**.

Done when a homeroom teacher rates a class at a checkpoint, a subject teacher is refused, a locked semester takes no change, and the lock warns of students not rated.

## Terms (`GLOSSARY.md`)

- **Quality** (phẩm chất), **Competency** (năng lực): what a Primary student is rated on beside the subjects: five qualities, three general and seven specific competencies, each Tốt, Đạt or Cần cố gắng at a checkpoint, with one comment for the qualities and one for the competencies.

## Rules as data (in the Primary profile, in place, idempotent, reversible)

`traits`: ordered list of {code, group (`quality`, `general_competency`, `specific_competency`), name}: patriotism (Yêu nước), kindness (Nhân ái), diligence (Chăm chỉ), honesty (Trung thực), responsibility (Trách nhiệm); autonomy (Tự chủ và tự học), communication (Giao tiếp và hợp tác), problem_solving (Giải quyết vấn đề và sáng tạo); language (Ngôn ngữ), numeracy (Tính toán), science (Khoa học), technology (Công nghệ), informatics (Tin học), aesthetics (Thẩm mĩ), physical (Thể chất). `trait_levels`: `good` Tốt, `met` Đạt, `needs_effort` Cần cố gắng. Whether technology and informatics are rated in Grades 1 and 2, which have no such subject, was not found: all fifteen are asked in every Grade (P8, default).

## Model (app `grades`)

- **`TraitRating`** (tenant, append-only: INSERT and SELECT): school_year, term, school_class, student, `checkpoint` (`mid_term`, `end_term`), `levels` (JSON object: trait code → level), `qualities_comment`, `competencies_comment` (≤ 1000, may be blank), rated_by, rated_at. The latest row by id per student x term x checkpoint is current. One row holds a student's whole checkpoint: it is entered and signed as one thing, and a partial one is allowed while the semester is open.
- Trigger `traitrating_rules`: a Primary class; codes and levels are those of the profile version of the class; the student is in the class on D; the semester is not locked (class row FOR SHARE, as `conductrating_rules`). Every constraint has its name.
- The earlier checkpoints of an arrival are not entered: the previous School's record holds them. This covers earlier terms only (`traitrating_student_in_class`): a checkpoint has no date, so the mid-term of the term they arrived in can be entered. Slice 3 needs only the year's end.
- **Audit**: INSERT, with levels, both comments and `student_id` hidden, as `ConductRating` hides its own (check what it hides and match it).

## Permissions

New row **Rate qualities and competencies** (`traits.rate`): the cells of `conduct.rate`. Not `conduct.rate` itself, so that a School's documents can name each.

## API (`/api/setup/traits/`)

- `GET ?school_class=&term=&checkpoint=` (term optional, as `conduct/`): class_name, term, terms, checkpoint, `traits`, `levels`, locked, can, and per student {id, name, left_on, rateable, rating {id, levels, comments, by_name, at} or null}.
- `PUT`: rows {student, expected, levels, qualities_comment, competencies_comment}, all or nothing, `changed_meanwhile`, `not_in_class`, `semester_locked`.
- `GET traits/history/?student=&term=&checkpoint=`: rows of this class, newest first.
- `semester-locks/`: each entry has `level_kind`, the class's Level kind; for a Primary class `unrated` counts the students in the class on D whose end-term rating lacks a trait. It warns and does not refuse, as conduct.

## Screen (Part B)

`/classes/$classId/traits`, **Phẩm chất và năng lực lớp 4A**: term and checkpoint pickers; one student at a time open (fifteen choices each do not fit one row): the list shows "15/15" or what is missing, opening a student shows the three groups with Tốt, Đạt, Cần cố gắng and the two comments. **Mục còn lại: Tốt** and **Mục còn lại: Đạt** fill the open student's empty traits only, and skip those an offered draft still holds. Saving, drafts, conflicts, the lock and leaving as on the conduct page, with its code shared, not copied. Links from the teacher home and `/semester-locks`; the conduct link does not show for a Primary class, the class results link does (slice 3).

## Checks

1. `make check` green; new tests seen failing first.
2. `test_traits.py`: the pattern of `test_conduct.py` (who may, in class, class change, leaving, lock and races, conflict, audit, RLS, query count), an unknown code and level by API and by INSERT, a partial row, a secondary class refused and a Primary class refused on `conduct/`.
3. Frontend tests per state; screenshots at 375, 768 and desktop, light and dark, viewed.

## Not in this slice

The annual rating (slice 3); subject teachers' notes to the homeroom teacher; a student's or a peer's own assessment (Art. 6); Guardians (slice 5).

## Deviations (Part A)

- Audit: `student_id` is logged, not hidden. `ConductRating` hides only its level and comment (only `ConductException` hides the student), and the plan says to match it. The levels and both comments are hidden.
- `GET traits/history/` also takes `school_class` (the permission is on the class) and answers this class's rows only, so a student's ratings by an earlier class are not listed; the sheet still shows the current one to the class the student is in.
- Shapes: `PUT traits/` is `{term, school_class, checkpoint, ratings: [...]}`, as `conduct/`; a rating's "comments" are `qualities_comment` and `competencies_comment`; `can` is `["rate"]` or `[]`. A duplicate student answers `{"ratings": ["duplicate"]}`; an unknown code or level answers `{"constraint": ["traitrating_levels_known"]}`, a key that is no identifier `{"ratings": {"0": {"levels": ["not_a_code"]}}}` (by the row's place); a Secondary class answers `{"school_class": ["not_primary"]}`.
- `semester-locks/`: `unrated` is a number for a Primary class too, never null. The lock screen read `null` as "Primary" (hiding the conduct and class results links and the conduct warning): `level_kind` tells them apart instead (review fixes).

## Deviations (Part B)

- The page opens on the mid-term checkpoint when the URL names none (the plan gives no default): an end of term entered there by mistake is caught by the lock warning, the reverse would not be. The link from `/semester-locks` opens the end of term.
- A closed row names the missing traits when there are at most three, else counts them ("3/15 · thiếu 12 mục").
- `/semester-locks` shows a Primary class the traits link to members with `traits.rate`; Học bạ stays hidden for it, as before. The teacher home asks `traits/` only for a class `conduct/` refuses.
- `traits/history/` has no screen: the plan's Screen section names none.
- The conduct page's sheet (drafts, conflicts, save, refusals, pickers) moved to `components/rating-sheet.tsx`, which both pages use; its tests are unchanged.

## Review fixes (Part B)

- The fill buttons were **Tất cả Tốt** and **Tất cả Đạt**, and filled traits an offered draft held, so restoring it afterwards did not bring its ratings back.
- The sign-out warning counts conduct, quality and competency drafts by student ("học sinh"), not as "ô". Cells and comments are counted as before.
- A refused right (403) on either rating page says "Bạn không còn quyền với bảng này. Tải lại trang để xem."
- Spaces typed over an empty comment are no change: no draft and no row. Over a saved comment they clear it, as emptying the box does.
