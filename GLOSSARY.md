# School Platform

A multi-tenant school management product for Vietnamese schools, from preschool to upper secondary, served from one codebase.

## Language

### Organization

**School**:
One school organization that subscribes to the platform; the unit of tenancy and data isolation.
_Avoid_: Tenant (in user-facing or domain text), customer, campus

**School Chain**:
A group that owns several Schools. Each member is a separate School; the chain itself is not modeled.
_Avoid_: Organization, system

**Level**:
One stage of schooling a School teaches: Preschool, Primary, Lower Secondary, or Upper Secondary. A multi-level School teaches several.
_Avoid_: Grade (that is a year within a Level), cấp (in English text)

**Grade**:
A year of study within a Level, e.g. Grade 7.
_Avoid_: Khối (in English text), year

**Age group** (nhóm tuổi):
What a Preschool class has in place of a Grade: nhà trẻ 3-12, 12-24 and 24-36 months, mẫu giáo 3-4, 4-5 and 5-6 years. Always shown by name.
_Avoid_: Grade (on a Preschool screen), nursery level

### People

**Account**:
One person's login on the platform, shared across every School they belong to.
_Avoid_: User (when the School-specific membership is meant), profile

**Membership**:
An Account's presence in one School; everything a person can do in a School hangs off their Membership there.
_Avoid_: Tenant user, school account

**Role Assignment**:
A Membership's duty in one scope for one school year, such as homeroom teacher of 7A or subject teacher of Maths in 7A and 7B. Permissions come from the assignments in force, never from an account type.
_Avoid_: Account type, user type, role (alone, when the scoped assignment is meant)

**Invitation**:
A School's statement that a person is expected, and as what (staff with their Role Assignments, Guardian of a student, or the student themself), carried by a one-time code. The person activates it on the School's host, creating their Account or proving they own one; a School never creates an Account itself.
_Avoid_: Invite code (for the whole record; the code is one part of it), account creation

**Audit log**:
The School's append-only record of who changed or saw what: role, membership, invitation, student, enrollment and Guardian-link changes, full views of sensitive details, and every support grant and operator command. Read by the School admin and the principal board; no one edits or deletes an entry.
_Avoid_: History (for the log; a row's own history is its periods and events), activity feed

**Support grant**:
A School's time-limited permission (1 to 72 hours) for the platform operator to read its data, for a stated reason. The operator uses it only through a logged, read-only server command.
_Avoid_: Impersonation, admin access

**Import batch**:
One uploaded Excel file of staff, students or Guardians: its rows as checked at the preview, applied all together or not at all at the commit. Imports create students, Enrollments and Invitations, never Accounts.
_Avoid_: Upload (for the record), sync

**Guardian**:
An adult who answers for a student to the School: a parent, grandparent or other carer, linked to one or more students.
_Avoid_: Parent (in English text, as a type), phụ huynh (in English text)

**Enrollment**:
A student's place in one School for one school year, in one class. A transfer ends one Enrollment and starts another in the new School; records stay with the School that made them.
_Avoid_: Registration, admission

### Preschool

**Day attendance**:
One mark per Preschool child per day, taken by a homeroom teacher of the class: present (with the time of arrival, or without), absent with leave, absent without. In place of the attendance of each period.
_Avoid_: Period attendance (that of the other Levels)

**Daily log**:
What the homeroom teachers write of one Preschool child's day: meal, sleep, toilet, mood and a word to the Guardians. Written for the whole class, and seen by the Guardians once the class's day is sent; a change after that is a correction, which they are told of.
_Avoid_: Diary, report, sổ bé ngoan (in English text)

**Sending** (of a day):
What shows a class's daily logs of one day to the Guardians, once and for good. No Notice goes out.
_Avoid_: Releasing (of scores or results), publishing (that is an Online test's)

**Health note**:
What happened to a Preschool child's health on a day, at a time, seen by the Guardians at once. Never edited or deleted: a correction is another one, naming the one it corrects.
_Avoid_: Incident, medical record

**Health condition**:
An allergy, a condition or a diet of a Preschool child, in force until a homeroom teacher or the principal board ends it. Its words never change: a correction is another one, which takes its place. One a Guardian says is **proposed** until staff accept it, and shown to the class all the same.
_Avoid_: Diagnosis, medical history, Health note (that is what happened on one day)

**Growth**:
A Preschool child's height and weight on a day, as measured. No index, no judgement and no comparison with other children. Never edited: a correction is another one, of the same child and day; one without figures takes the measurement back.
_Avoid_: BMI, growth chart, development (that is what a teacher observes)

**Medicine request**:
A Guardian's request that the School give a child one medicine once a day, over at most 14 days, in the Guardian's words. Its words never change: a mistake is withdrawn and sent again. Each giving is recorded with who gave it and when; one recorded by mistake is corrected by a new one.
_Avoid_: Prescription, medicine order

**Observation**:
A teacher's note of what a Preschool child did on a day, in one or more of the five domains of the curriculum: `physical` thể chất, `cognition` nhận thức, `language` ngôn ngữ, `social` tình cảm và kỹ năng xã hội, `aesthetic` thẩm mĩ. The Guardians read it only when it is marked for the family. Changed by its writer alone, for 7 days.
_Avoid_: Comment (that is of a score), Health note, assessment

**Stage** (giai đoạn):
A theme, a month or the end of the year of one Preschool class, for which each child is assessed.
_Avoid_: Term, Checkpoint (that is Primary's)

**Stage assessment**:
What the teachers say of a child in each domain at the end of a Stage, in words; with a mark (Đã đạt, Đang phát triển, Cần hỗ trợ) only where the School uses marks. Never a score, a level or an average, and nothing is worked out from a mark. The Guardians read it while the Stage is released; it changes only after a withdrawal, with a reason.
_Avoid_: Achievement Level, rating, evaluation

**Collector**:
An adult beside the Guardians who may collect a Preschool child, with a phone and perhaps a photo, listed by a Guardian or by a homeroom teacher on a Guardian's word. Off the list, they collect no more from that moment.
_Avoid_: Authorised person, contact, Guardian (one is never both for a child)

**Day permission**:
A Guardian's word that somebody not on the list collects a child on one day, once. Withdrawn until it is used.
_Avoid_: Consent (that is an Activity's), one-time code

**Pick-up bar**:
The School's decision that somebody does not collect a child, entered by the principal board. The app records it and does not judge custody; a barred Guardian is told only to ask the School.
_Avoid_: Block, ban, custody order (that is the document behind it)

**Hand-over**:
The record that a child who was present was given to a Guardian, a Collector or the holder of a Day permission: when, to whom and by whom. Never edited; a correction is another one, naming the one it corrects, and may say that no hand-over took place.
_Avoid_: Check-out, departure, pick-up (that is the whole of it)

**Menu**:
What the School cooks for breakfast, lunch and the snack of a day, in the principal board's words; the same for every Preschool child. Never compared with a child's Health conditions: whoever reads it must look themselves.
_Avoid_: Meal (that is how much a child ate, in the Daily log), meal plan, nutrition

### Assessment

**Carried results**:
The scores a student who arrives during a term brings from the previous School, entered by the homeroom teacher with the source School and the transfer document. They sit beside this School's own scores in the gradebook and never replace one; they are never read from another School's data.
_Avoid_: Imported scores, transferred grades

**Semester average**:
A student's average in one scored subject for one term (ĐTBmhk), from the regular, mid-term and end-term scores with the weights of the Assessment Profile Version, one decimal. Calculated on read, never stored; final once the gradebook is approved, provisional before. A comment-only subject has a result (Đạt / Chưa đạt) instead.
_Avoid_: GPA, mean, term grade

**Year average**:
A student's average in one scored subject for the school year (ĐTBmcn), from the two semester averages (semester 2 weighted double), shown only in the second semester's gradebook of a two-term year.
_Avoid_: Final grade, annual score

**Previous semester average**:
The first-semester average of a student who arrived in semester 2, brought from the previous School as one Carried result per scored subject; the year average uses it when the student has no semester 1 gradebook here.
_Avoid_: Imported average, transferred average

**Semester lock**:
The principal board's closing of one term for one class. While it holds, no gradebook of that class and term is opened or changed and no conduct rating or rating of qualities and competencies changes. It also closes the earlier terms of the same year for that class. Unlocking needs the duty that reopens gradebooks, and a reason.
_Avoid_: Freeze, closing the term (a term itself is not closed), khóa sổ (in English text)

**Conduct rating** (kết quả rèn luyện):
One of four levels per student per term, set by the homeroom teacher; not a score. Codes and labels: `good` Tốt, `fair` Khá, `pass` Đạt, `fail` Chưa đạt. The year's rating (year conduct) is derived from the two semesters by the table in the Assessment Profile Version, never stored.
_Avoid_: Behaviour score, hạnh kiểm (in English text), discipline mark

**Conduct exception**:
The principal board's re-rating of a student after summer training (Circular 22/2021 Art. 13), with a reason. It replaces the year conduct only while that is Chưa đạt, and for Promotion only: that year earns no Official award.
_Avoid_: Override, appeal

**Learning rating** (kết quả học tập):
A student's level for a term or the school year, worked out from the averages of all their subjects by the thresholds of the Assessment Profile Version (Circular 22/2021 Art. 9.2), with the codes and labels of the Conduct rating. It is raised one step when a single subject alone made it fall two or more (Art. 9.3). Calculated on read; none while an average is not final, a subject with a teacher has no subject load, or the class has too few scored subjects for the thresholds.
_Avoid_: Academic rank, GPA, học lực (in English text)

**Promotion** (được lên lớp):
The year's outcome under Circular 22/2021 Art. 12, from the year's learning rating, the year conduct and the Absence sessions: promoted, programme completed (Grades 9 and 12), or pending ("chờ xét lại") with the failing conditions. Never "held back": re-assessment is not recorded.
_Avoid_: Passing, held back, ở lại lớp

**Official award** (danh hiệu):
The title a year's results earn under Circular 22/2021 Art. 15, by the Assessment Profile Version: Học sinh Xuất sắc or Học sinh Giỏi; at Primary (Circular 27/2020 Art. 13) Học sinh Xuất sắc, or Học sinh Tiêu biểu hoàn thành tốt trong học tập và rèn luyện, which the homeroom teacher enters. A School's own scheme gives an internal rating, never an Official award.
_Avoid_: Prize, honour, internal rating

**Internal rating scheme**:
A School's own named set of levels (for awards or scholarships), worked out from the same averages and conduct as the official rating and shown beside it. Never on the report card or in a Ministry report. Its content never changes: a School stops using it and creates a new one.
_Avoid_: Custom award, Official award, grading scheme

**Absence session** (buổi nghỉ học):
A morning or an afternoon in which every held period is marked absent for the student, excused or not; a late mark is no absence. Promotion allows at most 45 in a school year. The Assessment Profile Version says whether a session is half a day or a whole day.
_Avoid_: Absence (one period's mark), day off

**Report card** (học bạ số):
One student's record for one school year at this School: a frozen Snapshot, its signatures and its history. Made once the year's last term is locked for the class; while it is not revoked, the semesters it was made from cannot be unlocked and the student takes no new Conduct exception and no new entered award. A Primary class's card has a form of its own. A correction is a new card; an old one is revoked, never edited.
_Avoid_: Transcript, học bạ (in English text), report file (the PDF or XML made from it)

**Card file**:
The XML or the PDF of an issued Report card, built once from its Snapshot and signatures and kept when the card is revoked. The XML follows our unverified reading of the Ministry's format; the PDF is a printable view. Neither is the signed record.
_Avoid_: Export, attachment, report file

**Transfer consent**:
A Guardian's agreement, or the student's own from 18, that the School hands the student's Report cards to one named School. It can be withdrawn. Without that, it counts on each day its giver might give it: not while a Guardian's link has ended, and again if they are linked again.
_Avoid_: Transfer request, authorization, a bare "consent"

**Transfer package**:
The XML and the PDF of one issued Report card in one ZIP, made by the principal board under a Transfer consent in force. At the receiving School it is the arriving student's transfer document, never imported.
_Avoid_: Export, bundle, transferred record

**Snapshot**:
What a Report card says, copied once when the card is made. The only stored copy of an average or rating. Never an internal rating.
_Avoid_: Export, draft

**Signature step**:
One of the four stages of signing a Report card, in order: subject teachers, homeroom teacher, principal or delegate, the School's organisational signature.
_Avoid_: Approval, workflow step (that is a gradebook's)

**Signing provider**:
The School's remote signing service. The app never records a signature the provider did not return.
_Avoid_: Certificate, USB token

**Signing request**:
One person's request to sign one Signature step of many Report cards of a class, confirmed once at the Signing provider. It waits at most ten minutes and ends signed, refused, expired or failed; all its cards are signed, or none.
_Avoid_: Approval request, signing session

**Signer credential**:
The account name at the Signing provider of a person who signs, entered by that person, or of the School's organisational signature. One account belongs to one signer. Never a password, PIN or key.
_Avoid_: Certificate, login

**Assessment Profile**:
The rules for how students in one Level are assessed: numeric scores with weights, achievement levels with comments, or developmental observation. Attached to a Level, never to a School as a whole.
_Avoid_: Grading scheme, grading config

**Achievement Level**:
The rating a Primary subject receives at each Checkpoint: Hoàn thành tốt (T), Hoàn thành (H) or Chưa hoàn thành (C). The periodic tests of some subjects also have a whole score from 1 to 10; the two sit side by side and are never averaged. The year's rating is a separate four-step level.
_Avoid_: Mark, rank, grade

**Checkpoint**:
One of the four times a Primary student is assessed: the middle and the end of each term.
_Avoid_: Exam, period (a lesson slot), milestone

**Quality** (phẩm chất), **Competency** (năng lực):
What a Primary student is rated on beside the subjects: five qualities, three general and seven specific competencies, each Tốt, Đạt or Cần cố gắng at a Checkpoint, with one comment for the qualities and one for the competencies. Codes of the levels: `good`, `met`, `needs_effort`. The list is in the Assessment Profile Version. Set by the homeroom teacher.
_Avoid_: Trait (in UI and prose; `trait` is the code's one word for either), skill, conduct (that is Secondary)

**Annual rating** (Primary):
One of four levels for the school year, worked out from the Achievement Levels, qualities, competencies and test scores of the year's last Checkpoint by the Assessment Profile Version (Circular 27/2020 Art. 9.2.a). Codes and labels: `excellent` Hoàn thành xuất sắc, `well_done` Hoàn thành tốt, `done` Hoàn thành, `not_done` Chưa hoàn thành. Calculated on read; none while a gradebook is not approved or a rating is missing.
_Avoid_: Learning rating (that is Secondary), year average, final grade

**Completion** (Primary):
A student whose Annual rating is at least Hoàn thành has completed the class programme, and in Grade 5 Primary; any other is pending ("chờ xét lại"). Never "held back". Absences do not enter.
_Avoid_: Promotion (that is Secondary), passing

**Assessment Profile Version**:
One dated edition of an Assessment Profile, tied to the regulation in force from its effective date; a school year is assessed under the version in force for it.
_Avoid_: Ruleset, config version

### Communication

**Notice**:
A title and a plain-text body from one sender to an audience; its recipients are fixed at sending, and a sent Notice is never edited or deleted. Each recipient reads it in the app, and is emailed when their Account has an email.
_Avoid_: Announcement, message, thông báo (in English text)

**Audience**:
Who a Notice reaches, one of four, each tied to one scope of the "Send notices" row: the whole School (Guardians and students), a group's subject teachers, a class's Guardians, or a class's Guardians and students. The sender is never a recipient.
_Avoid_: Recipient list, distribution list, target

**Read mark**:
The first time a recipient opens a Notice; set once, and the sender sees only the count of them, never who read.
_Avoid_: Seen, read receipt

**Paid channel**:
Zalo or SMS, through a provider the School has registered with, beside the app and email. The School pays per Message, up to a monthly limit its principal board sets.
_Avoid_: Integration, gateway, a bare "channel" (in UI and prose)

**Message**:
One Notice to one Guardian on one Paid channel, with its cost and what became of it. It says that there is a Notice and where to read it, never what the Notice says.
_Avoid_: Notice (that is what it points to), text, tin nhắn (in English text)

**Channel consent**:
A Guardian's own agreement to Messages on one Paid channel; the latest word counts, and without one there is none. Never given by staff.
_Avoid_: Opt-out, subscription, a bare "consent"

### Online tests

**Question**:
One item of the bank, of one subject and one Grade (6 to 12), with a history of Question versions. Its author alone changes it, by a new version or by archiving it; a colleague copies it. Its subject and Grade never change.
_Avoid_: Exercise, item, câu hỏi (in English text)

**Question version**:
What a Question says at one saving: its content, options, answer and worked solution. Never changes; the latest one is shown.
_Avoid_: Revision, edit, draft

**Subject group's bank**:
The Questions the teachers of a subject group share, read also by its group leader and the principal board. A subject in no group has a bank of its own teachers only. There is none at Primary.
_Avoid_: Library, question pool, ngân hàng câu hỏi (in English text)

**Online test**:
A set of Question versions with points, given to one or more classes, each in a time window of its own. Regular (thường xuyên), published by its author alone, or periodic (định kỳ: mid-term or end of term), approved by another person first.
_Avoid_: Exam, quiz, a bare "test", bài kiểm tra (in English text)

**Publishing**:
What gives an Online test to its classes: from then on it does not change, only the end of a window may move later, or be now when the author closes it. A mistake is withdrawn with a reason, until a student has started, and copied to be put right.
_Avoid_: Releasing (of scores or results), sending, assigning

**Attempt**:
One sitting of an Online test by one student: its start, its deadline, the order they saw, their answers. It ends once, handed in by the student or by its time.
_Avoid_: Submission, session, try, bài làm (in English text)

**Result** (of an Online test):
What a student's best Attempt comes to on a scale of 10, with one decimal. Worked out from the marks whenever it is read, never stored; there is none while a written answer that could change it has no mark. It is not a score: that is what the gradebook holds.
_Avoid_: Score, grade, điểm (in English text)

**Release of results**:
What shows a class its Results, with the answers or without, once its window is over and everything is marked; it can be withdrawn. A Guardian sees the Result only.
_Avoid_: Publishing (of the test), release of scores (that is a gradebook's)

**Key correction**:
Another right answer for a question of a published Online test, given by its author with a reason. Every Attempt is marked again by it, but not where a person gave the mark.
_Avoid_: Edit, new version (that is a Question's)

**Score push**:
A teacher's writing of a class's released Results into one column of its gradebook, as their own save of it. Later changes of a Result do not follow by themselves.
_Avoid_: Sync, export, import

### Lessons

**Lesson**:
Written teaching content of one subject and one Grade (6 to 12), by one teacher, with a history of Lesson versions. Its author alone changes it, by a new version or by archiving it.
_Avoid_: Period (a slot of the timetable is never a Lesson), document, bài giảng (in English text)

**Lesson version**:
What a Lesson says at one saving: its title, chapter and content. Never changes; the latest one is the author's draft until it is published.
_Avoid_: Revision, edit

**Publication**:
One Lesson version given to one class from a day on, by the Lesson's author. The newest one of a Lesson and class counts alone; once it is withdrawn the class sees nothing of the Lesson.
_Avoid_: Publishing (that is an Online test's), sharing, assigning

**Sharing** (of a Lesson):
One Lesson version shown to colleagues in the group library, by the Lesson's author, until they end it or share another. No class sees anything by it.
_Avoid_: Publication (that is to a class), publishing

**Group library**:
The Lessons shared with the readers of a subject group's bank. A colleague copies one into a Lesson of their own; the copy and the original change apart.
_Avoid_: Subject group's bank (that holds Questions), lesson bank

**Subject block**:
A figure of a subject in a Lesson or a Question: a board (geometry, graphs), a chemical structure, a 3D molecule, an image with labels. It keeps its source, a description in words and its Block snapshot; it is only shown, never an answer.
_Avoid_: Widget, embed, applet

**Block snapshot**:
The still picture of a Subject block made when it is saved: shown first, printed, and shown when its library cannot be.
_Avoid_: Snapshot (alone: that is a Report card's), preview, thumbnail

### Exports

**Export**:
A PDF or a Word file of one Lesson version or one Online test, made for the staff member who asked and downloaded by them alone, for seven days and only while they may still read what it is of.
_Avoid_: Download, print, Report card file, transfer document

**Test paper** (Đề):
An Export of an Online test without its answers and solutions. With them (Đề kèm đáp án) it is another Export, built apart.
_Avoid_: Exam, answer sheet

### Activities

**Activity**:
An extracurricular event or club of the whole School (or some of its Grades) or of one class, with one or more sessions. Made as a draft, opened for registration, then closed or cancelled. Its lead, a staff member, is in charge on the day: takes attendance and edits nothing else.
_Avoid_: Event, club (alone), Lesson, hoạt động (in English text)

**Registration**:
One student's request to take part in an Activity, and what became of it: awaiting consent, waiting in the queue, accepted, withdrawn or removed. There is one per student and Activity; asking again after a withdrawal goes to the back of the queue.
_Avoid_: Enrollment (that is a class), sign-up, booking

**Consent**:
A Guardian's agreement to one Registration, kept with the text agreed to; the latest one counts, and it can be taken back. Never given by staff or by the student.
_Avoid_: Approval, permission (that is the matrix), signature

**Activity mark**:
Whether a student who had a place in one session of an Activity was there: present, absent or excused. A correction is a new mark; the latest one counts.
_Avoid_: Attendance (alone: that is of lessons, or of a Preschool day), check-in

**Activity points** (điểm hoạt động):
What a student has of the Activities they took part in, in the term each one ends in: whole numbers, worked out from the Activity marks and never stored. A teacher reads them when rating conduct; they rate nothing by themselves, and are not on the Report card.
_Avoid_: Conduct points, điểm rèn luyện, score

**Points adjustment**:
Points added to or taken from what one student has of one Activity, with a reason, by whoever runs it. Never to below 0.
_Avoid_: Bonus, penalty, correction (that is a new Activity mark)
