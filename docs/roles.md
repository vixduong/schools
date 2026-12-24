# Roles and permissions

Decided in the ticket *Who are the users, and what may each role see and change?* (`.scratch/school-platform/issues/04-roles-and-permissions.md`). Terms follow `GLOSSARY.md`.

## Model

- One **Account** per person across the platform; one **Membership** per School it belongs to; signed in per School subdomain, one session per School.
- Permissions come from **Role Assignments** in force: role × scope (School, Grade, class, subject, subject group) × school year. A person may hold several at once (homeroom teacher of 7A, Maths teacher of 7A and 7B, Maths group leader, Guardian of a Grade 3 student). Last year's assignments expire; their history stays.
- A student and a Guardian get no Role Assignment rows: a student's rights come from `Student.membership` + Enrollment, a Guardian's from a `GuardianLink`, so each link has one source of truth (the Role Assignment roles are the staff roles only).
- Records belong to the School that made them. A transfer ends one **Enrollment** and starts another; the report card moves by the official route, never by sharing data between Schools.

## Roles (MVP)

| Role | Scope | In one line |
|---|---|---|
| Platform operator | the platform | runs the service; no access to School data unless granted |
| School admin | School | configures the School: years, classes, subjects, accounts, assignments |
| Principal board (hiệu trưởng, phó hiệu trưởng) | School | sees everything academic, approves, reopens locked records |
| Subject group leader (tổ trưởng chuyên môn) | subject group | approves gradebooks and periodic tests of the group |
| Homeroom teacher (giáo viên chủ nhiệm) | class | owns the class: leave requests, attendance overview, conduct rating |
| Subject teacher (giáo viên bộ môn) | subject × classes | teaches: attendance per period, scores, lessons, tests |
| Student | own record | Lower and Upper Secondary only: views own data, takes published tests |
| Guardian | linked students | views the linked students' data, sends leave requests |

Deferred past the MVP: clerical staff (văn thư), accountant (kế toán), school nurse (y tế).

## Permission matrix

✔ = may · 👁 = read only · ✘ = no. "Own" means within the assignment's scope.

| Action | Operator | School admin | Principal board | Group leader | Homeroom | Subject teacher | Student | Guardian |
|---|---|---|---|---|---|---|---|---|
| Configure School, years, classes, subjects | ✘ | ✔ | 👁 | ✘ | ✘ | ✘ | ✘ | ✘ |
| Create accounts, import from Excel, assign roles | ✘ | ✔ | 👁 | ✘ | ✘ | ✘ | ✘ | ✘ |
| Issue Guardian invite codes | ✘ | ✔ | ✘ | ✘ | ✔ own class | ✘ | ✘ | ✘ |
| See student profiles | ✘ | ✘ | 👁 all | 👁 all | 👁 all | 👁 all | 👁 self | 👁 linked |
| See students' sensitive details (national and Ministry IDs, Guardian contact details) | ✘ | 👁 | 👁 all | ✘ | 👁 own class | ✘ | ✘ | ✘ |
| Take attendance per period | ✘ | ✘ | ✘ | ✘ | ✘ | ✔ own periods | ✘ | ✘ |
| Take a Preschool class's attendance for the day | ✘ | ✘ | ✘ | ✘ | ✔ own class | ✘ | ✘ | ✘ |
| Write and send a Preschool class's daily log | ✘ | ✘ | 👁 | ✘ | ✔ own class | ✘ | ✘ | 👁 linked, once released |
| See a Preschool child's health notes and medicine | ✘ | ✘ | 👁 all | ✘ | 👁 own class | ✘ | ✘ | 👁 linked |
| Write a health note, record medicine given | ✘ | ✘ | ✔ | ✘ | ✔ own class | ✘ | ✘ | ✘ |
| Ask for a medicine to be given | ✘ | ✘ | ✘ | ✘ | ✘ | ✘ | ✘ | ✔ linked |
| Record who collects a Preschool child | ✘ | ✘ | 👁 | ✘ | ✔ own class | ✘ | ✘ | ✘ |
| Say who may collect a Preschool child | ✘ | ✘ | ✘ | ✘ | ✔ own class | ✘ | ✘ | ✔ linked |
| Bar somebody from collecting a Preschool child | ✘ | ✘ | ✔ | ✘ | 👁 own class | ✘ | ✘ | ✘ |
| See attendance | ✘ | ✘ | 👁 all | ✘ | 👁 own class | 👁 own periods | 👁 self | 👁 linked |
| Send a leave request | ✘ | ✘ | ✘ | ✘ | ✘ | ✘ | ✘ | ✔ linked |
| Approve a leave request | ✘ | ✘ | ✔ | ✘ | ✔ own class | ✘ | ✘ | ✘ |
| Enter scores, submit gradebook | ✘ | ✘ | ✘ | ✘ | ✘ | ✔ own subject × class | ✘ | ✘ |
| Enter carried results of an arriving student | ✘ | ✘ | ✘ | ✘ | ✔ own class | ✘ | ✘ | ✘ |
| Approve or return a gradebook | ✘ | ✘ | ✔ | ✔ own group | ✘ | ✘ | ✘ | ✘ |
| Reopen a locked gradebook (reason required, logged) | ✘ | ✘ | ✔ named by School | ✘ | ✘ | ✘ | ✘ | ✘ |
| Lock a semester for a class | ✘ | ✘ | ✔ | ✘ | ✘ | ✘ | ✘ | ✘ |
| Unlock a locked semester (reason required, logged) | ✘ | ✘ | ✔ named by School | ✘ | ✘ | ✘ | ✘ | ✘ |
| See scores | ✘ | ✘ | 👁 all | 👁 all | 👁 all | 👁 all | 👁 self, once released | 👁 linked, once released |
| Rate conduct (end of term) | ✘ | ✘ | 👁 | ✘ | ✔ own class | ✘ | 👁 self, once released | 👁 linked, once released |
| Rate qualities and competencies | ✘ | ✘ | 👁 | ✘ | ✔ own class | ✘ | ✘ | 👁 linked, once released |
| See internal scheme results | ✘ | ✘ | 👁 | ✘ | 👁 own class | ✘ | ✘ | ✘ |
| Enter a conduct exception after summer training (reason required, logged) | ✘ | ✘ | ✔ | ✘ | ✘ | ✘ | ✘ | ✘ |
| Author and publish lessons | ✘ | ✘ | 👁 | 👁 group's | ✘ | ✔ own subject | 👁 published to own class | ✘ |
| Write questions for the bank | ✘ | ✘ | ✘ | ✘ | ✘ | ✔ own subject, any class | ✘ | ✘ |
| See the question bank | ✘ | ✘ | 👁 | 👁 own group | ✘ | 👁 own groups' subjects | ✘ | ✘ |
| Author a test; publish a regular test (incl. 15 and 30-minute quizzes) | ✘ | ✘ | 👁 | 👁 | ✘ | ✔ own subject × class | ✘ | ✘ |
| Approve a periodic test (mid-term, end of term) before publishing | ✘ | ✘ | ✔ | ✔ own group | ✘ | ✘ | ✘ | ✘ |
| Take a published test | ✘ | ✘ | ✘ | ✘ | ✘ | ✘ | ✔ own class, in its window | ✘ |
| Grade, release results, push to a gradebook column | ✘ | ✘ | ✘ | ✘ | ✘ | ✔ own tests | ✘ | ✘ |
| Send notices | ✘ | ✔ whole School | ✔ whole School | ✔ own group | ✔ own class's Guardians | ✔ own classes | ✘ | ✘ |
| Set up paid channels, see what they cost | ✘ | 👁 | ✔ | ✘ | ✘ | ✘ | ✘ | ✘ |
| Send a notice on a paid channel | ✘ | ✘ | ✔ whole School | ✘ | ✔ own class's Guardians | ✘ | ✘ | ✘ |
| Agree to messages on a paid channel | ✘ | ✘ | ✘ | ✘ | ✘ | ✘ | ✘ | ✔ linked |
| Make and run activities | ✘ | ✘ | ✔ | ✘ | ✔ own class | ✘ | ✘ | ✘ |
| Take an activity's attendance | ✘ | ✘ | ✔ | ✘ | ✔ own class | ✘ | ✘ | ✘ |
| See an activity's participants | ✘ | ✘ | 👁 all | ✘ | 👁 own class | ✘ | ✘ | ✘ |
| Register for an activity | ✘ | ✘ | ✘ | ✘ | ✘ | ✘ | ✔ self | ✔ linked |
| Agree to a registration | ✘ | ✘ | ✘ | ✘ | ✘ | ✘ | ✘ | ✔ linked |
| Sign the digital report card: own subject's results | ✘ | ✘ | ✘ | ✘ | ✘ | ✔ own subject × class | ✘ | ✘ |
| Sign the digital report card: the class | ✘ | ✘ | ✘ | ✘ | ✔ own class | ✘ | ✘ | ✘ |
| Sign as principal and apply the School's organisational signature | ✘ | ✘ | ✔ principal or delegate | ✘ | ✘ | ✘ | ✘ | ✘ |
| Make, revoke and re-issue report cards | ✘ | ✘ | ✔ | ✘ | ✘ | ✘ | ✘ | ✘ |
| Build report card files | ✘ | ✔ | ✔ | ✘ | ✘ | ✘ | ✘ | ✘ |
| See report cards | ✘ | ✘ | 👁 all | ✘ | 👁 own class | ✘ | ✘ | ✘ |
| Download an issued report card | ✘ | ✘ | ✘ | ✘ | ✘ | ✘ | 👁 self, once released | 👁 linked, once released |
| Consent to a report card transfer | ✘ | ✘ | ✘ | ✘ | ✘ | ✘ | ✔ own, from 18 | ✔ linked |
| Issue a report card transfer package | ✘ | ✘ | ✔ | ✘ | ✘ | ✘ | ✘ | ✘ |
| Export Ministry reports (Excel) | ✘ | ✔ | ✔ | ✘ | ✘ | ✘ | ✘ | ✘ |
| Grant time-limited support access to the operator | ✘ | ✔ | ✔ | ✘ | ✘ | ✘ | ✘ | ✘ |
| Read the audit log | ✘ | 👁 | 👁 | ✘ | ✘ | ✘ | ✘ | ✘ |

## Rules behind the matrix

- **Gradebook**: subject teacher enters and submits; the group leader (or the principal board) approves or returns with a comment; approval locks it; only the principal board member the School names may reopen, with a reason; every edit after a reopen is logged. The homeroom teacher sees all subjects of the class but edits none, except an arriving student's carried results (the scores brought from the previous School, with the source School and the transfer document; phase 1a slice 6).
- **Semester lock**: the principal board closes one term for one class once no subject of it is left unapproved; while it holds, no gradebook of that class and term is opened or changed. Only the principal board member the School names to reopen may unlock, with a reason (phase 1b slice 2).
- **Conduct**: the homeroom teacher rates each student of the class for a term; a lock of the term closes it. The year's rating is derived, never stored; when it is Chưa đạt the principal board may enter the re-rating after summer training. A student and their Guardians see it, with its comment, only while the semester is locked (phase 1b slice 10).
- **Qualities and competencies**: the homeroom teacher of a Primary class rates each student at the middle and the end of each term; a lock of the term closes it. The student's Guardians see them, with their comments, only while the semester is locked; a student in Primary has no account, and no later account of theirs shows them (phase 2 slice 5).
- **Primary award**: after the year's last term is locked for the class, the homeroom teacher may give or take back "Học sinh Tiêu biểu" for a student rated Hoàn thành tốt; the principal board only reads it (phase 2 slice 3), and the student's Guardians once every term of the year is locked (phase 2 slice 5).
- **Question bank** (Lower and Upper Secondary): a question belongs to a subject and is read, with its answer, by the teachers of that subject's group (of the subject alone when it has no group), its group leader and the principal board. "Own subject" and "own groups" come from the subjects a person teaches in a secondary class today; a Primary teacher has no bank. Only the author saves a new version or archives, while they still teach the subject; whoever reads a question copies it into a subject they teach. No answer or worked solution leaves these readers (phase 3 slice 1).
- **Online tests**: regular tests, including 15 and 30-minute quizzes, are published by the subject teacher alone; periodic tests need the group leader's approval first. Every test has a time window and a duration, a limit on attempts, and shuffled questions and answers; no proctoring or browser lock in the MVP. Results reach students and Guardians only when the teacher releases them; answers and worked solutions only if the teacher chooses. A result enters the gradebook only when the teacher pushes it into a chosen column; from there the gradebook workflow applies. A test is written by a teacher of its subject and published only to classes they teach it in that day. It is read by its author, the principal board, the leader of its subject's group and whoever teaches the subject in a class it is given to, with its answers by those of them who may read the subject's questions: an author who no longer teaches the subject still reads the test, without its answers. The author never approves their own test, though they lead the group: then the principal board does. Publishing and withdrawing are the author's; once the author no longer teaches the subject, the principal board may withdraw it and nobody edits it (phase 3 slice 2). A student starts a test only in the class they are in that day and in its window; one who changes class goes on with the attempt they started. Until the teacher releases them, a student gets no answer, worked solution or mark, and a Guardian nothing. Whoever may read the test sees which students have not started, sit it or have handed it in. Once a student has started, a test is no longer withdrawn: whoever might have withdrawn it ends a class's window early (phase 3 slice 3). A class's attempts are marked, released and pushed by whoever teaches the subject in that class that day, the author or a colleague; an author who does not teach it there does none of it. The principal board and the group leader see who sat the test, not the results. The key of a question is corrected by the test's author alone, while they teach the subject. A push also needs the right to enter scores in that gradebook (phase 3 slice 4).
- **Lessons** (Lower and Upper Secondary): written by a teacher of the subject, as questions are, and given only to classes of its Grade they teach the subject in that day. A lesson, its drafts included, is read by its author, the principal board and the leader of its subject's group; a colleague does not see it. Only the author edits, archives and publishes; once they no longer teach the subject nobody does, and the principal board may withdraw it. A student reads the published version, from its day on, of the class they are in that day, or between two school years of the last one; nothing of a class they have left. A Guardian sees no lesson (phase 4 slice 1).
- **Leave request**: a Guardian sends it; the homeroom teacher approves or declines; it is a ticket with a lifecycle (waiting, approved, declined).
- **Day attendance** (Preschool): any homeroom teacher of the class takes the whole class for one day, on the day itself or up to 7 days after it; who reads it is the row "See attendance". A Preschool class has no attendance per period (phase 6 slice 1).
- **Daily log** (Preschool): any homeroom teacher of the class writes it and sends the class's day, on the day itself or up to 7 days after it; the principal board reads it. The linked Guardians see a day once it is sent, and a later change as a correction (phase 6 slice 2).
- **Child health** (Preschool): health notes and medicine requests are read by the homeroom teachers of the child's class today, the principal board and the linked Guardians, a health note at once; every staff read is logged, without the child or a word of it. The School admin, any other teacher, and a Guardian whose link has ended or whose child has left read none. The homeroom teachers and the board write health notes and record medicine given; there is no nurse role. Only a Guardian asks for a medicine, any linked Guardian withdraws it, and it is not given once the link of who asked has ended (phase 6 slice 2).
- **Pick-up** (Preschool): the homeroom teachers of the child's class record to whom a child is handed, on the day itself, and only to a Guardian linked today, to a Collector on the child's list or by a Guardian's permission for that day; the principal board reads it. The linked Guardians keep the list and give the permissions; a homeroom teacher lists somebody on a Guardian's word, from the next day on. The principal board bars somebody, and the School admin says on a Guardian's link whether they may collect: such a Guardian neither collects, also when somebody else names them by their phone, nor names who does, nor reads the list, and is told to ask the School. Phones and photos are seen by the homeroom teachers of the child's class today, the principal board (every reading of the class is logged) and the child's Guardians; the School admin sees none (phase 6 slice 5).
- **Notice recipients** (owner decision D1, 2026-11-16; the matrix row "Send notices" names the senders and leaves the audiences open): a whole-School notice reaches the Guardians and students of every student with an Enrollment in force; a group leader's notice reaches the teachers of the group's subjects (holders of a subject-teacher Role Assignment in force for a subject of the group); a homeroom teacher's notice reaches the Guardians of the class; a subject teacher's notice reaches the Guardians and students of a class they teach. "In force" is on the School's day; the sender and an inactive Membership never receive it, and staff are not recipients of a whole-School notice. The recipients are fixed when the notice is sent. The database holds the rule (`notice_reaches`, slice 7).
- **Paid channels** (Zalo, SMS): the principal board turns a channel on and sets its monthly limit; the School admin reads the settings and the ledger, which names no Guardian or student, only who asked for a send. The platform operator enters the price, the template and the sender's name. The principal board sends a notice to the whole School on a paid channel, whoever wrote it, and a homeroom teacher one to the own class's Guardians; they see its price and what is left of the limit. No other notice goes there. Only Guardians get it who are linked that day, have a phone number and agreed to that channel themselves; staff never agree for them, and anyone takes their own agreement back at any time (phase 5 slice 3).
- **Activities**: the principal board makes and runs those of the whole School and of any class, a homeroom teacher those of the own class; both see who takes part, a homeroom teacher of a whole-School activity only the own class's students. The person in charge of an activity (`lead`, any staff member with a Role Assignment in force) sees all of it and its participants, takes its attendance, and changes nothing else; whoever makes an activity chooses that person from the names of the staff in force. A student or a linked Guardian registers and withdraws; only a Guardian agrees, never staff for them. A family sees the open activities the child may join and those the child asked for, with the reason of a cancellation or of the child's removal, never another participant. The School admin sees none (phase 5 slice 1). Whoever runs an activity takes its attendance too, and may adjust a student's points with a reason. A student's points are read by the principal board and the homeroom teacher of the class that rates their conduct for the term, and by the student and their Guardians for the own activities; they rate nothing by themselves (phase 5 slice 2).
- **Teachers read across classes**: any member with a teaching role in force (subject teacher, homeroom teacher, group leader) may see the profiles and scores of every student of the School (the matrix's "all"), read only; everything they write stays within their own scope (own class, own subject × class, own group). Sensitive details (national ID, Ministry IDs, Guardian contact details) are a separate action, visible only to the student's own homeroom teacher, the principal board and the School admin; health data is another, which the School admin does not have. Cross-class reads are audited from slice 7.
- **While the student is at the School** (in a class on the date, or a continuing student between two school years, until the next enrollment starts; the student and their Guardians, read only): the student's own profile, attendance, conduct, scores and report cards of **all years** (scores once released, conduct once its semester is locked, a report card once issued; to the Guardians alone, qualities and competencies once their semester is locked), and the class-level information of **every class the student has been in, past and current**: the class's extracurricular activities, classmates' basic profile (name, class; never contact details, date of birth, IDs or scores), the homeroom teacher and the subject teachers who taught the class, and the class's own records. A continuing student is one whose last enrollment ended with the school year (`year_end`) and who has not left.
- **After leaving the School** (transfer out, drop-out or graduation; until the end of the school year of the leaving enrollment; the student and their Guardians, read only but for the consent to a transfer):
  - still visible: the student's own score history, conduct ratings, issued report cards and profile at this School, and to the Guardians alone the qualities and competencies; the class left: its extracurricular activities, classmates' basic profile, the homeroom teacher and the subject teachers who taught it;
  - no longer visible: the class's own records and everything else, including the classes of earlier years.
  After the school year ends, access to this School closes unless another link (a sibling, a new enrollment) keeps it open.
- **Class-level reads** (`class_activities.view`, `classmates.view_basic`, `class_teachers.view`, `class_records.view`) have no matrix row of their own. Staff reach them through their class scopes: the principal board in every class, a group leader in the classes where the group's subjects are taught, a homeroom teacher in the own class, a subject teacher in the classes they teach; the School admin and the operator in none. `class_records.view` is class-level content only (notices, discussions, class-level summaries); anything about one student (scores, attendance, conduct, qualities and competencies) always goes through the per-student actions (`scores.view`, `attendance.view`, `conduct.rate`, `traits.rate`) on a student, a subject × class or a class.
- **School setup is read-only for the principal board**: the board sees years, classes, subjects and role assignments (the 👁 of the first two rows) but changes none of them; only the School admin edits.
- **Named duties** (reopening gradebooks and unlocking semesters, signing for the principal) belong to principal-board rows: `can_reopen_gradebooks`, `signs_for_principal` and `title` (principal or vice principal; set once, then fixed; one principal in force at a time). They are sensitive: nobody turns one on for their own row (the School admin included), another School admin or principal-board member does; and while a self-granted principal-board row waits for its second person's confirmation, its duties cannot change.
- **Least data**: the School admin configures but sees no scores or student records unless another assignment grants it (the sensitive details of the setup's student list are the exception: the School admin enters and checks them). Operator staff see no School data; a School admin or the principal board grants support access for a fixed window (1 to 72 hours), the operator reads through a server command only, read only, and every command is logged and visible to the School.
- **Digital report card** (Circular 70/2026): signatures in order (subject teachers, homeroom teacher, principal or delegate), then the School's organisational signature, applied by the principal board while the clerical role is deferred. An issued record is locked; a correction is revoke and re-issue. The principal board makes a class's cards once the year's last term is locked for it, and revokes one with a reason; the class's homeroom teacher reads them. Every read is an entry of the card's log, which only the principal board reads (phase 1b slice 6). Whoever signs is in force on the day of signing and signs with their own account at the School's signing provider; the School's organisational account is entered and used only by the principal or delegate, for the last step. A subject teacher sees only the part of a card they sign. Without a provider nothing is signed. The School admin or the principal board starts the build of a class's XML and PDF files and is told how many cards have them, with no card, name or file; the PDF is downloaded by those who see the card, the XML, which carries the signers' certificates, only by who makes and revokes cards, and every download is an entry of its log (phase 1b slice 7). The student and their Guardians download the PDF of an issued card, not of a revoked one (phase 1b slice 10).
- **Transfer of a report card**: a linked Guardian, or the student from the day they turn 18, consents that the School hands the student's issued report cards to one named School; staff never consent for them. Any of them withdraws it, also one another Guardian gave. While it is in force, that is not withdrawn and its giver could still give it today, the principal board packs a card's XML and PDF into one file and downloads it; the School hands it over itself. Issuing and each download are entries of the card's log. The receiving School has the file only: its homeroom teacher attaches it as the transfer document (phase 1b slice 8).
- **Sign-in**: staff by email or phone number; Guardians by phone number and password, activated once with an invite code from the homeroom teacher (no SMS cost in the MVP); students by an account the School creates.
