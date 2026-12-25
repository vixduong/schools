# Open decisions

Phases 1b to 6 were built on defaults where the owner had not decided. Each line: what the system does today, and what the owner may want otherwise. The reason and the place are in the plan named. Delete a line once it is decided; a decision that changes the design goes to `docs/adr/`. The numbered defaults stand in the phase plans, under their own numbers: O1 to O11 (`phase-1b.md`), P1 to P13 (`phase-2.md`), Q1 to Q11 (`phase-3.md`), L1 to L6 (`phase-4.md`), A1 to A6 (`phase-5.md`), M1 to M7 (`phase-6.md`); this page has the main points that came up while building. More are in the slice plans, under "For the owner to confirm" and "Known limits" (`git grep -nE "For the owner|Known limits" docs/slices`).

## Blocks something

| What | Where |
|---|---|
| The Ministry export (phase 1b slice 9) needs the Ministry's Excel templates. They are only behind a School's own sign-in; a letter to send is ready | `research/ministry-templates-2026-12.md` |
| No real signing provider is connected (recommended: ask VNPT SmartCA first). The report card's XML follows no official schema: the last one ended on 2026-09-01 and no successor was found | `research/providers-and-licences-2026-12.md` |
| No real Zalo or SMS provider is connected (recommended: Zalo ZNS, then SMS brandname). Before the first one: verify Guardians' phone numbers | `research/providers-and-licences-2026-12.md` |
| Drawing chemical structures (Ketcher) needs `'wasm-unsafe-eval'` in the content security policy; left out until decided | `slices/4-slice-2.md` |
| Pandoc is GPL and runs as a separate program on our server. Counsel is needed before an image with it is given to a customer | `research/providers-and-licences-2026-12.md` |

## Defaults to confirm

- **Report cards.** At the receiving School, whoever reads the student's gradebook can open the transferred file, with the signing certificates in it. A leave recorded in summer closes the family's access, and with it the consent to transfer. XML is for the principal board only.
- **Online tests.** Late answers at the deadline are refused. Releasing answers to one class while another still sits the test only warns. A copied test keeps an uncorrected key.
- **Activities.** Points have no upper limit, and fill nothing in the conduct rating.
- **Paid channels.** A Guardian agrees first (opt-in; the plan had opt-out). A notice skipped because the channel was turned off cannot be sent again on it. The principal board has no list of the School admin's notices to send them on.
- **Exports.** Three in progress per member. Files are kept 7 days. The Word button is offered until the first press finds that the server has no Pandoc.
- **Preschool, attendance.** Saving records every untouched child as present, and Guardians see it.
- **Preschool, medicine.** One giving a day per request; twice a day needs two requests.
- **Preschool, health.** A measurement needs height and weight. The limits at which the screen asks about a figure are ours, not from a medical source. The School admin can infer from the audit log which child has a condition. After a change of Level only the principal board opens the record.
- **Preschool, observation.** Notes for the family end when the child leaves; released stages stay until the year's end.
- **Preschool, after moving up.** The page of a Primary or secondary child has one more block when the child has Preschool years: their assessments and attendance, to read.
- **Preschool, pick-up.** Somebody a teacher lists may collect from the next day. A bar in words alone is shown and stops nobody. Photos and papers of people taken off the list have no deletion rule.

## Known limits

- `end_attempts`, `resume_sends` and `tend_exports` must run every five minutes, and exports need a worker of their own (`backend/README.md`).
- Two hundred students starting one test at the same moment has not been load-tested.
- A few writes can still deadlock with a student import, and the loser gets an error to try again: scores, traits, awards, carried results, leave requests, making report cards (`slices/6-slice-1.md`).
- Uploaded pictures have no quota per School.
- A molecule set to spin goes on being drawn while it is scrolled out of sight, which costs a phone's battery (`frontend/src/components/content/molecule-drawing.ts`).
- A test's file with answers can still be given when a key correction was being saved as its build began.
- An observation stage released with gaps does not say which gaps the teacher saw: a child who joined the class meanwhile goes out without a text.
- No Word file from an export has been opened in Word itself.
- Migration `online_tests/0005_grading` cannot be undone once a key was corrected.
