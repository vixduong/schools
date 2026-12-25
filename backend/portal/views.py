"""The Guardian and student views (slice 8): a member's children, a child's day and their released
scores. Read only, but for the consent to a transfer. A child is a student in
`own_student_ids | linked_student_ids` that the engine still opens for `scores.view` through the
SELF or LINKED cell (so a child who left stays one for scores until the leaving year ends); anyone
else's student is a 404, never a 403."""

from django.db import connection, models
from django.db.models import Exists, OuterRef, Subquery
from django.db.models.functions import Now
from django.shortcuts import get_object_or_404
from django.utils import timezone
from drf_spectacular.utils import OpenApiParameter, PolymorphicProxySerializer, extend_schema
from rest_framework import status
from rest_framework.exceptions import NotFound, PermissionDenied, ValidationError
from rest_framework.fields import IntegerField
from rest_framework.generics import GenericAPIView
from rest_framework.response import Response

from accounts.permissions import HasMembership
from grades.average_data import at_the_end
from grades.conduct_views import current_ratings, current_term
from grades.models import (
    COLUMN_ORDER,
    Gradebook,
    GradebookColumn,
    GradebookComment,
    ScoreEntry,
    SemesterSubjectState,
    semester_is_locked,
)
from grades.primary_results import primary_results
from grades.results_data import class_results
from grades.results_views import is_primary
from grades.views import SECONDARY, latest_per_cell
from permissions.actor import Actor
from permissions.engine import can
from permissions.matrix import Scope
from preschool.models import DayAttendance
from report_cards.file_views import BINARY, CONTENT_TYPES, attachment, downloaded
from report_cards.models import CardEvent, CardFile, FileKind, ReportCard, TransferConsent
from report_cards.transfer_views import in_force as consent_in_force
from schools.models import Enrollment, Level, Student, Term
from schools.views import database_rules
from timetable.models import AttendanceMark, TimetableEntry
from timetable.views import MORNING_FIRST, ON, date_param, in_force

from . import serializers

TERM = OpenApiParameter("term", int, description="A term of this school year; default today's")
RESULTS_TERM = OpenApiParameter(
    "term",
    int,
    description="A term of the child's latest school year; default the latest locked one, else the"
    " current one",
)


def own_or_linked(actor: Actor):
    return Student.objects.filter(pk__in=actor.own_student_ids | actor.linked_student_ids)


def may_read(actor: Actor, action: str, student: Student, *, released: bool) -> bool:
    """As themself or as their Guardian: only the SELF and LINKED cells, so that a teacher who is
    also a Guardian does not reach their class's students through their teaching cell."""
    return any(
        can(actor, action, student, released=released, read=True, scope=scope)
        for scope in (Scope.SELF, Scope.LINKED)
    )


def is_child(actor: Actor, student: Student) -> bool:
    """May the member read the student's released scores (a post-leave read)?"""
    return may_read(actor, "scores.view", student, released=True)


def get_child(request, pk) -> Student:
    actor = Actor.of(request)
    child = own_or_linked(actor).filter(pk=pk).first()
    if child is None or not is_child(actor, child):
        raise NotFound
    return child


def latest_enrollments(students):
    """The last Enrollment of each that has started: today's, or for a child who has left or is
    between two school years the one before."""
    return (
        Enrollment.objects.filter(student__in=students, valid_from__lte=timezone.localdate())
        .select_related("school_class__grade__level")
        .order_by("student", "-valid_from")
        .distinct("student")
    )


def form_of(enrollment) -> str:
    """The form in which a family sees a child of that class."""
    kind = enrollment.school_class.grade.level.kind
    return "secondary" if kind in SECONDARY else kind


class ChildrenView(GenericAPIView):
    """The member's children by name, each with their class today (null when not enrolled), the form
    of that class or else of the last one, and whether they left the School. Empty for anyone with
    none."""

    permission_classes = [HasMembership]
    serializer_class = serializers.ChildSerializer

    @extend_schema(responses=serializers.ChildSerializer(many=True))
    def get(self, request):
        actor = Actor.of(request)
        children = [
            student
            for student in own_or_linked(actor).order_by("full_name", "id")
            if is_child(actor, student)
        ]
        latest = {row.student_id: row for row in latest_enrollments(children)}
        body = []
        for child in children:
            enrollment, access = latest[child.pk], actor.student_access[child.pk]
            enrolled = access.enrolled_class is not None
            body.append(
                {
                    "id": child.pk,
                    "name": child.full_name,
                    "form": form_of(enrollment),
                    "class_name": enrollment.school_class.name if enrolled else None,
                    "left": not access.at_school,
                }
            )
        return Response(serializers.ChildSerializer(body, many=True).data)


class ChildDayView(GenericAPIView):
    """The periods of the class the child is enrolled in on `?on=` (the School's day, default
    today), with the teacher's name and the child's mark. Empty when the member may not read that
    class's records (a child who left) or the class has no periods that day. A Preschool class has
    none: `day_attendance` is the child's one mark of the day."""

    permission_classes = [HasMembership]
    serializer_class = serializers.ChildDaySerializer

    @extend_schema(parameters=[ON], responses=serializers.ChildDaySerializer)
    def get(self, request, pk):
        child = get_child(request, pk)
        on = date_param(request)
        actor = Actor.of(request)
        enrollment = (
            Enrollment.objects.in_force(on)
            .filter(student=child)
            .select_related("school_class__grade__level")
        ).first()
        periods, day_attendance = [], None
        if enrollment and can(actor, "class_records.view", enrollment.school_class):
            klass = enrollment.school_class
            entries = in_force(
                TimetableEntry.objects.filter(school_class=klass, weekday=on.isoweekday()), on
            ).order_by(*MORNING_FIRST)
            rows = entries.values_list(
                "pk",
                "bell_period__session",
                "bell_period__number",
                "bell_period__starts_at",
                "bell_period__ends_at",
                "subject__name",
                "teacher__account__display_name",  # the name only, never the contact details
                "room__name",
            )
            # Cannot be false today when class_records.view holds; kept as defence.
            names = can(actor, "class_teachers.view", klass)
            marks, readable = {}, can(actor, "attendance.view", child)
            if klass.grade.level.kind == Level.Kind.PRESCHOOL:
                marked = DayAttendance.objects.filter(student=child, on=on)
                mark = marked.first() if readable else None
                day_attendance = {
                    "status": mark and mark.status,
                    "arrived_at": mark and mark.arrived_at,
                }
            if readable:
                marks = dict(
                    AttendanceMark.objects.filter(
                        entry__in=entries.values("pk"), on=on, student=child
                    ).values_list("entry_id", "status")
                )
            periods = [
                {
                    "session": session,
                    "number": number,
                    "starts_at": starts_at,
                    "ends_at": ends_at,
                    "subject_name": subject,
                    "teacher_name": teacher if names else None,
                    "room_name": room,
                    "status": marks.get(entry),
                }
                for entry, session, number, starts_at, ends_at, subject, teacher, room in rows
            ]
        body = {"on": on, "periods": periods, "day_attendance": day_attendance}
        return Response(serializers.ChildDaySerializer(body).data)


def asked_of(request, name, rows):
    """`?<name>=`: the id of one of `rows` (400 `unknown` otherwise), None when it is not given."""
    raw = request.query_params.get(name)
    if raw is None:
        return None
    try:
        pk = IntegerField().run_validation(raw)
    except ValidationError:
        pk = None
    row = next((row for row in rows if row.pk == pk), None)
    if row is None:
        raise ValidationError({name: ["unknown"]})
    return row


def term_param(request):
    """`?term=`: a term of the school year in force today; default the term in force today, None
    when there is none."""
    today = timezone.localdate()
    terms = Term.objects.filter(school_year__starts_on__lte=today, school_year__ends_on__gte=today)
    return (
        asked_of(request, "term", terms)
        or terms.filter(starts_on__lte=today, ends_on__gte=today).first()
    )


class ChildScoresView(GenericAPIView):
    """The child's released scores in `?term=`: one gradebook per class they were enrolled in
    during the term (a class change or a leave included) that has a released column, with the
    child's current entry of each released column. Unreleased columns are absent."""

    permission_classes = [HasMembership]
    serializer_class = serializers.ChildScoresSerializer

    @extend_schema(parameters=[TERM], responses=serializers.ChildScoresSerializer)
    def get(self, request, pk):
        child = get_child(request, pk)
        term = term_param(request)
        if term is None:
            body = {"term": None, "term_name": None, "gradebooks": []}
            return Response(serializers.ChildScoresSerializer(body).data)
        # The gradebook `roster` rule from the student's side: a class whose Enrollment overlaps
        # the term.
        classes = Enrollment.objects.filter(
            models.Q(valid_to__isnull=True) | models.Q(valid_to__gte=term.starts_on),
            student=child,
            valid_from__lte=term.ends_on,
        ).values("school_class_id")
        books = Gradebook.objects.filter(term=term, school_class_id__in=classes)
        columns = (
            GradebookColumn.objects.filter(gradebook__in=books, released_at__isnull=False)
            .select_related("gradebook__subject", "gradebook__school_class__grade__level")
            .order_by("gradebook__school_class__name", "gradebook__subject__name", *COLUMN_ORDER)
        )
        # Narrowed by column and student only (never by value), so a cleared cell stays blank.
        entries = {
            entry.column_id: entry
            for entry in latest_per_cell(
                ScoreEntry.objects.filter(
                    column__gradebook__in=books, column__released_at__isnull=False, student=child
                )
            )
        }
        gradebooks: dict[int, dict] = {}
        for column in columns:
            book = column.gradebook
            entry = entries.get(column.pk)
            gradebooks.setdefault(
                book.pk,
                {
                    "form": "primary"
                    if book.school_class.grade.level.kind == Level.Kind.PRIMARY
                    else "secondary",
                    "subject_name": book.subject.name,
                    "class_name": book.school_class.name,
                    "columns": [],
                },
            )["columns"].append(
                {
                    "kind": column.kind,
                    "index": column.index,
                    "value": entry.value if entry else None,
                    "result": entry.result if entry else None,
                    # Same rule as the teacher's grid: an entry after the release is a change.
                    "changed_after_release": bool(entry and entry.entered_at > column.released_at),
                }
            )
        body = {"term": term.pk, "term_name": term.name, "gradebooks": list(gradebooks.values())}
        return Response(serializers.ChildScoresSerializer(body).data)


def finals(subjects, averages, part):
    """The `part` averages that are final, by subject name. The others are left out: an empty one
    would name a subject the School is still completing."""
    names = {subject["subject"]: subject["subject_name"] for subject in subjects}
    return [
        {
            "subject_name": names[row["subject"]],
            "value": found["value"],
            "result": found["result"],
        }
        for row in averages
        if (found := row[part]) and found["state"] == "final"
    ]


def latest_terms(child):
    """The terms, in order, of the child's latest school year here: that of their last enrollment
    that has started, so also after the year is over."""
    started = Enrollment.objects.filter(student=child, valid_from__lte=timezone.localdate())
    year = started.order_by("-valid_from", "-id").values("school_year")[:1]
    return list(Term.objects.filter(school_year__in=year).order_by("starts_on", "id"))


def year_is_locked(child, school_year_id):
    """Is every term of the year locked in the class the child was in during it, which may be
    another one? The rule of a report card; an arrival has no class in semester 1 to wait for."""
    with connection.cursor() as cursor:
        cursor.execute(
            "SELECT bool_and(semester_is_locked(%s, s.class_id, s.term_id))"
            " FROM reportcard_sources(%s, %s, %s) s",
            [child.school_id, child.school_id, school_year_id, child.pk],
        )
        return cursor.fetchone()[0]


def semester_and_year(request, term, klass, child):
    """What the family sees of the class results of a locked term; `year` is null outside the
    year's last term, and while a term of it is open. Nothing is named that is not listed here."""
    # shortcut: some queries per subject, as `class_results` (153 in all for 13 subjects); one pass
    # over all the books there when this page is slow
    results = class_results(request, term, klass, child.pk)
    [row] = results["students"]
    rating = current_ratings([term], [child.pk]).get((child.pk, term.pk))
    semester = {
        "learning": row["semester"]["learning"]["level"],
        "conduct": row["semester"]["conduct"],
        "conduct_comment": rating.comment if rating else "",
        "averages": finals(results["subjects"], row["averages"], "semester"),
    }
    year = None
    if row["year"] and year_is_locked(child, term.school_year_id):
        year = {
            "learning": row["year"]["learning"]["level"],
            "conduct": row["year"]["conduct"]["level"],
            "absent_sessions": row["year"]["absent_sessions"],
            "promotion": row["year"]["promotion"]["result"],
            "award": row["year"]["award"],
            "averages": finals(results["subjects"], row["averages"], "year"),
        }
    return semester, year


def subject_comments(subjects, child):
    """The child's current comment in the approved gradebook of each of `subjects`, but the blank
    ones: an empty one is a cleared one, or one its teacher has not written. A later term's lock
    closes this one over a draft without scores: its comment is a teacher's unfinished work."""
    approved = [s["gradebook"] for s in subjects if s["state"] == SemesterSubjectState.APPROVED]
    current = (  # narrowed by gradebook and student only, so a cleared comment stays cleared
        GradebookComment.objects.filter(gradebook__in=approved, student=child)
        .order_by("gradebook_id", "-id")
        .distinct("gradebook_id")
    )
    texts = dict(current.values_list("gradebook_id", "text"))
    return [
        {"subject_name": s["subject_name"], "comment": texts[s["gradebook"]]}
        for s in subjects
        if texts.get(s["gradebook"])
    ]


def primary_semester_and_year(request, term, klass, child):
    """As `semester_and_year`, of a Primary class: what is missing and why is not said."""
    results = primary_results(request, term, klass, child.pk)
    [row] = results["students"]
    traits = {}
    for checkpoint, rating in row["ratings"].items():
        shown = rating and {
            "levels": [
                {**trait, "level": rating.levels[trait["code"]]}
                for trait in results["traits"]
                if trait["code"] in rating.levels
            ],
            "qualities_comment": rating.qualities_comment,
            "competencies_comment": rating.competencies_comment,
        }
        # a cleared rating is one not given
        traits[checkpoint] = shown if shown and any(shown.values()) else None
    semester = {"comments": subject_comments(results["subjects"], child), "traits": traits}
    year = row["year"] if row["year"] and year_is_locked(child, term.school_year_id) else None
    return semester, year


class ChildResultsView(GenericAPIView):
    """The child's results of `?term=`, a term of their latest school year here, in the class they
    ended it in (today's while it runs) and in that class's form: nothing until its semester is
    locked, read each time."""

    permission_classes = [HasMembership]
    serializer_class = serializers.ChildResultsSerializer

    @extend_schema(
        parameters=[RESULTS_TERM],
        responses=PolymorphicProxySerializer(
            component_name="AnyChildResults",
            serializers=[
                serializers.ChildResultsSerializer,
                serializers.PrimaryChildResultsSerializer,
            ],
            resource_type_field_name=None,
        ),
    )
    def get(self, request, pk):
        child = get_child(request, pk)
        terms = latest_terms(child)
        classes, locked = {}, {}
        for term in terms:
            enrollments = at_the_end(term).filter(student=child)
            enrollment = enrollments.select_related("school_class__grade__level").first()
            klass = classes[term.pk] = enrollment and enrollment.school_class
            locked[term.pk] = bool(klass and semester_is_locked(klass.school_id, klass.pk, term.pk))
        term = asked_of(request, "term", terms) or next(
            (term for term in reversed(terms) if locked[term.pk]), None
        )
        if term is None and terms:
            term = current_term(terms, timezone.localdate())
        body = {
            "term": term and term.pk,
            "term_name": term and term.name,
            "terms": [{"id": t.pk, "name": t.name, "locked": locked[t.pk]} for t in terms],
            "locked": bool(term and locked[term.pk]),
            "semester": None,
            "year": None,
        }
        klass = term and classes[term.pk]
        # Released is locked: the engine refuses else.
        actor, released = Actor.of(request), body["locked"]
        if klass and is_primary(klass):
            body["form"] = "primary"
            if may_read(actor, "traits.rate", child, released=released):
                body["semester"], body["year"] = primary_semester_and_year(
                    request, term, klass, child
                )
            return Response(serializers.PrimaryChildResultsSerializer(body).data)
        if (
            klass
            and klass.grade.level.kind in SECONDARY
            and may_read(actor, "conduct.rate", child, released=released)
        ):
            body["semester"], body["year"] = semester_and_year(request, term, klass, child)
        return Response(serializers.ChildResultsSerializer(body).data)


class ChildReportCardsView(GenericAPIView):
    """The child's issued report cards, of every year, newest first: a revoked card is gone, and
    its successor shows once issued."""

    permission_classes = [HasMembership]
    serializer_class = serializers.ChildReportCardSerializer

    @extend_schema(responses=serializers.ChildReportCardSerializer(many=True))
    def get(self, request, pk):
        child = get_child(request, pk)
        # released is issued: the query below lists no other card
        if not may_read(Actor.of(request), "report_card.download", child, released=True):
            raise NotFound
        issued = CardEvent.objects.filter(card=OuterRef("pk"), kind=CardEvent.Kind.ISSUED)
        pdfs = CardFile.objects.filter(card=OuterRef("pk"), kind=FileKind.PDF)
        cards = (
            ReportCard.objects.filter(student=child, status=ReportCard.Status.ISSUED)
            .annotate(issued_at=Subquery(issued.values("at")), has_file=Exists(pdfs))
            .order_by("-school_year__starts_on", "-id")
            .values("id", "school_year__name", "school_class__name", "issued_at", "has_file")
        )
        body = [
            {
                "id": card["id"],
                "school_year": card["school_year__name"],
                "class_name": card["school_class__name"],
                "issued_on": timezone.localdate(card["issued_at"]),
                "has_file": card["has_file"],
            }
            for card in cards
        ]
        return Response(serializers.ChildReportCardSerializer(body, many=True).data)


class ChildReportCardFileView(GenericAPIView):
    """The PDF of the child's issued card, an event in the card's log like a staff download."""

    permission_classes = [HasMembership]
    serializer_class = None

    @extend_schema(responses=BINARY)
    def get(self, request, pk, card):
        child = get_child(request, pk)
        record = (
            CardFile.objects.select_related("card")
            .filter(card=card, card__student=child, kind=FileKind.PDF)
            .first()
        )
        if record is None or not may_read(
            Actor.of(request),
            "report_card.download",
            child,
            released=record.card.status == ReportCard.Status.ISSUED,
        ):
            raise NotFound
        content = record.file.open("rb")
        downloaded(request, record)
        return attachment(content, f"{record.card.number}.pdf", CONTENT_TYPES[record.kind])


def consenting_child(request, pk) -> Student:
    """The child, for whom the member may consent to a transfer: a Guardian, or the student from
    18 (403 before)."""
    child = get_child(request, pk)
    if not can(Actor.of(request), "transfer_consent.give", child):
        raise PermissionDenied
    return child


def shown_consent(consent):
    consent.in_force = consent_in_force(consent)
    return consent


class ChildTransferConsentsView(GenericAPIView):
    """The consents to hand the child's report cards to another School, newest first, whoever gave
    them: every Guardian of the child may withdraw one."""

    permission_classes = [HasMembership]
    serializer_class = serializers.ChildTransferConsentSerializer

    @extend_schema(responses=serializers.ChildTransferConsentSerializer(many=True))
    def get(self, request, pk):
        child = consenting_child(request, pk)
        consents = TransferConsent.objects.filter(student=child).select_related(
            "student", "given_by"
        )
        body = [shown_consent(consent) for consent in consents.order_by("-id")]
        return Response(self.get_serializer(body, many=True).data)

    @extend_schema(
        responses={
            201: serializers.ChildTransferConsentSerializer,
            400: serializers.ConsentRefusedSerializer,
        }
    )
    def post(self, request, pk):
        child = consenting_child(request, pk)
        body = self.get_serializer(data=request.data)
        body.is_valid(raise_exception=True)
        own = child.pk in Actor.of(request).own_student_ids
        # Asked first, in the constraint's own words: the database's log would quote the refused
        # statement, the School's name beside the student.
        to_school = body.validated_data["to_school"]
        same = TransferConsent.objects.filter(student=child, to_school=to_school)
        if same.filter(withdrawn_at__isnull=True).exists():
            raise ValidationError({"constraint": ["transferconsent_one_in_force"]})
        with database_rules():
            consent = TransferConsent.objects.create(
                school=request.school,
                student=child,
                to_school=to_school,
                given_by=request.membership,
                given_as=TransferConsent.GivenAs.SELF if own else TransferConsent.GivenAs.GUARDIAN,
            )
        return Response(
            self.get_serializer(shown_consent(consent)).data, status=status.HTTP_201_CREATED
        )


class WithdrawTransferConsentView(GenericAPIView):
    """No package and no download from then on; a file already handed over is not called back. A
    consent already withdrawn is returned as it is."""

    permission_classes = [HasMembership]
    serializer_class = serializers.ChildTransferConsentSerializer

    @extend_schema(request=None, responses=serializers.ChildTransferConsentSerializer)
    def post(self, request, pk, consent):
        child = consenting_child(request, pk)
        consents = TransferConsent.objects.filter(student=child, pk=consent)
        found = get_object_or_404(consents.select_for_update(no_key=True))
        if found.withdrawn_at is None:
            consents.update(withdrawn_at=Now())
            found.refresh_from_db()
        return Response(self.get_serializer(shown_consent(found)).data)
