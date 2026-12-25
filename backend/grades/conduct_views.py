"""Conduct rating (docs/slices/1b-slice-3.md): the homeroom teacher rates the class's students for a
term, the principal board enters the exception after summer training. The database holds the write
rules (grades migrations 0009 and 0010); the year's rating is calculated (`conduct.py`), and with
it two rules live here: an exception needs a year the table fails, and one older than the current
rating no longer applies."""

from django.utils import timezone
from drf_spectacular.utils import OpenApiParameter, extend_schema
from rest_framework import status
from rest_framework.exceptions import MethodNotAllowed, ValidationError
from rest_framework.generics import GenericAPIView
from rest_framework.permissions import SAFE_METHODS
from rest_framework.response import Response

from accounts.permissions import HasMembership
from permissions.actor import Actor
from permissions.drf import Can
from permissions.engine import can
from schools.locks import hold_students, hold_year
from schools.models import AssessmentProfileVersion, Enrollment, SchoolClass, Student, Term
from schools.views import database_rules

from . import conduct, serializers
from .average_data import during
from .models import ConductException, ConductRating, semester_is_locked
from .views import SECONDARY


def check_term(klass, term):
    if term is not None and term.school_year_id != klass.school_year_id:
        raise ValidationError({"term": ["not_in_class_year"]})


def check_class(klass, term=None):
    if klass.grade.level.kind not in SECONDARY:
        raise ValidationError({"school_class": ["not_secondary"]})
    check_term(klass, term)


def year_terms(school_year_id):
    return list(Term.objects.filter(school_year_id=school_year_id).order_by("starts_on", "id"))


def rateable_enrollments(term, today):
    """The enrollments that make a student rateable for the term: in force on its last day, or
    today while it runs; none before it starts (trigger `conductrating_rules`)."""
    if today < term.starts_on:
        return Enrollment.objects.none()
    return Enrollment.objects.in_force(min(today, term.ends_on))


def current_term(terms, today):
    """The latest started term, else the first."""
    return next((t for t in reversed(terms) if t.starts_on <= today), terms[0])


def term_students(klass, term, today, student=None):
    """The students enrolled in the class during the term, by name, as the head of a sheet's rows,
    in three queries: `rateable` is in the class on the term's day, `left_on` the day one who is
    not left before it. With `student`, an id, that one only."""
    asked = {"school_class": klass} | ({} if student is None else {"student": student})
    periods = {}
    for pk, left_on in during(term).filter(**asked).values_list("student_id", "valid_to"):
        periods.setdefault(pk, []).append(left_on)
    rateable = set(
        rateable_enrollments(term, today).filter(**asked).values_list("student_id", flat=True)
    )
    found = []
    for pk, name in (
        Student.objects.filter(pk__in=periods)
        .order_by("full_name", "id")
        .values_list("id", "full_name")
    ):
        ends, left = periods[pk], None
        if pk not in rateable and None not in ends and max(ends) < min(today, term.ends_on):
            left = max(ends)
        found.append({"id": pk, "name": name, "left_on": left, "rateable": pk in rateable})
    return found


def visible(row, rateable, klass):
    """A student not rateable in the class shows only what the class itself wrote."""
    return row if row and (rateable or row.school_class_id == klass.pk) else None


def stale(current, expected):
    """The row the client last saw (`expected`, its id or None) is not the current one."""
    return (current.pk if current else None) != expected


def arrivals(klass, first, terms):
    """The students whose rating of `first` the class writes as the previous School's: they arrived
    by transfer after it ended, into any class, had no class here during it, and are in this class
    on the last day of the arrival's term, or today (trigger `conductrating_rules`)."""
    later = [t for t in terms if t.starts_on > first.ends_on]
    if not later:
        return set()
    arrived = {}  # student id -> the term of their latest arrival
    for student, on in (
        Enrollment.objects.filter(
            student_id__in=Enrollment.objects.filter(school_class=klass).values("student_id"),
            reason_started=Enrollment.ReasonStarted.TRANSFER_IN,
            valid_from__gt=first.ends_on,
            valid_from__lte=later[-1].ends_on,
        )
        .order_by("valid_from", "id")
        .values_list("student_id", "valid_from")
    ):
        arrived[student] = next(t for t in later if on <= t.ends_on)
    today, found = timezone.localdate(), set()
    for term in later:
        found |= set(
            Enrollment.objects.in_force(min(today, term.ends_on))
            .filter(school_class=klass, student_id__in=[s for s, t in arrived.items() if t == term])
            .values_list("student_id", flat=True)
        )
    had = during(first).filter(student_id__in=found).values_list("student_id", flat=True)
    return found - set(had)


def current_ratings(terms, student_ids):
    """{(student id, term id): the latest rating}, whatever class gave it."""
    rows = (
        ConductRating.objects.filter(term__in=terms, student_id__in=student_ids)
        .select_related("rated_by__account")
        .order_by("student_id", "term_id", "-id")
        .distinct("student_id", "term_id")
    )
    return {(row.student_id, row.term_id): row for row in rows}


def rating_data(rating):
    return {
        "id": rating.pk,
        "level": rating.level,
        "comment": rating.comment,
        "carried": rating.carried,
        "rated_by_name": rating.rated_by.account.display_name,
        "rated_at": rating.rated_at,
    }


def exception_data(exception):
    return {
        "level": exception.level,
        "reason": exception.reason,
        "by_name": exception.entered_by.account.display_name,
        "at": exception.entered_at,
    }


def sheet(request, term, klass, student=None):
    """The class's students of the term with their ratings, in a fixed number of queries. Without
    `term`: of the latest started one, else the first. With `student`, an id, that one's only."""
    today = timezone.localdate()
    terms = year_terms(klass.school_year_id)
    actor = Actor.of(request)
    can_rate = can(actor, "conduct.rate", klass)
    head = {
        "class_name": klass.name,
        "terms": [{"id": t.pk, "name": t.name} for t in terms],
        "can_rate": can_rate,
        "can_except": can(actor, "conduct.exception", klass),
    }
    if not terms:
        empty = {"term": None, "locked": False, "last_term": False, "students": []}
        return serializers.ConductSheetSerializer({**head, **empty}).data
    if term is None:
        term = current_term(terms, today)
    last = terms[-1].pk == term.pk
    first = terms[0] if last and len(terms) == 2 else None
    students = term_students(klass, term, today, student)
    ids = [s["id"] for s in students]
    ratings = current_ratings(terms, ids)
    exceptions, arrived, rules = {}, set(), None
    if last:
        rows = (
            ConductException.objects.filter(school_year=klass.school_year_id, student_id__in=ids)
            .select_related("entered_by__account")
            .order_by("student_id", "-id")
            .distinct("student_id")
        )
        exceptions = {row.student_id: row for row in rows}
        version = AssessmentProfileVersion.in_force_for(klass)
        rules = version.rules if version else None
    if first and can_rate:
        arrived = arrivals(klass, first, terms)
    for entry in students:
        pk, rateable = entry["id"], entry["rateable"]
        rating = visible(ratings.get((pk, term.pk)), rateable, klass)
        entry.update(rating=rating_data(rating) if rating else None, first_semester=None, year=None)
        before = visible(ratings.get((pk, first.pk)), rateable, klass) if first else None
        if first:
            entry["first_semester"] = {
                "id": before.pk if before else None,
                "level": before.level if before else None,
                "carried": bool(before and before.carried),
                "can_carry": pk in arrived,
            }
        if last and rateable:  # the year is of the class the student ends it in
            exception = exceptions.get(pk)
            # one entered before the current rating no longer applies
            if exception and rating and exception.entered_at <= rating.rated_at:
                exception = None
            level, state, reason, excepted = conduct.year(
                rules,
                len(terms),
                before.level if before else None,
                rating.level if rating else None,
                exception.level if exception else None,
            )
            entry["year"] = {
                "level": level,
                "state": state,
                "reason": reason,
                "exception": exception_data(exception) if excepted else None,
            }
    return serializers.ConductSheetSerializer(
        {
            **head,
            "term": term.pk,
            "locked": semester_is_locked(klass.school_id, klass.pk, term.pk),
            "last_term": last,
            "students": students,
        }
    ).data


def asked_class(request, view):
    return view.asked(request)["school_class"]


class AskedMixin:
    """The validated query or body, read once: the permission needs its class."""

    query = body = None  # the serializers of the methods a view has

    def asked(self, request):
        if not hasattr(self, "given"):
            reading = request.method in SAFE_METHODS
            serializer = self.query if reading else self.body
            if serializer is None:  # the permission runs before DRF's own 405
                raise MethodNotAllowed(request.method)
            data = serializer(data=request.query_params if reading else request.data)
            data.is_valid(raise_exception=True)
            self.given = data.validated_data
        return self.given


TERM_AND_CLASS = [OpenApiParameter(name, int, required=True) for name in ("term", "school_class")]


class ConductView(AskedMixin, GenericAPIView):
    """GET: a class's sheet for a term (`conduct.rate`, the principal board reads). PUT: save
    ratings, all or nothing (the class's homeroom teacher)."""

    permission_classes = [HasMembership, Can("conduct.rate", asked_class, read=True)]
    serializer_class = serializers.ConductSheetSerializer
    query = serializers.ConductSheetQuerySerializer
    body = serializers.SaveConductSerializer

    @extend_schema(
        parameters=[
            OpenApiParameter("school_class", int, required=True),
            OpenApiParameter("term", int),
        ],
        responses=serializers.ConductSheetSerializer,
    )
    def get(self, request):
        given = self.asked(request)
        term, klass = given.get("term"), given["school_class"]
        check_class(klass, term)
        return Response(sheet(request, term, klass))

    @extend_schema(
        request=serializers.SaveConductSerializer,
        responses={
            200: serializers.ConductSheetSerializer,
            400: serializers.ConductRefusedSerializer,
        },
    )
    def put(self, request):
        given = self.asked(request)
        term, klass = given["term"], given["school_class"]
        check_class(klass, term)
        with database_rules():
            hold_year(klass.school_year_id)
            # Saves of a class take turns with each other and with a lock step: what is read
            # next is what the other committed.
            SchoolClass.objects.select_for_update(no_key=True).get(pk=klass.pk)
            hold_students(rating["student"] for rating in given["ratings"])
            if semester_is_locked(klass.school_id, klass.pk, term.pk):
                raise ValidationError({"status": ["semester_locked"]})
            errors, rows = self.check(request, term, klass, given["ratings"])
            if errors:
                return Response({"ratings": errors}, status=status.HTTP_400_BAD_REQUEST)
            ConductRating.objects.bulk_create(rows)
        return Response(sheet(request, term, klass))

    @staticmethod
    def check(request, term, klass, ratings):
        """(errors, rows to write): a row is written when it differs from the current one, or
        another class wrote that one."""
        today = timezone.localdate()
        terms = year_terms(klass.school_year_id)
        rateable = set(
            rateable_enrollments(term, today)
            .filter(school_class=klass)
            .values_list("student_id", flat=True)
        )
        earlier = {t.pk: t for t in terms if t.ends_on < term.starts_on}
        carried_terms = {r["carried_term"] for r in ratings if "carried_term" in r}
        arrived = {pk: arrivals(klass, earlier[pk], terms) for pk in carried_terms if pk in earlier}
        current = current_ratings(terms, [r["student"] for r in ratings])
        errors, rows = [], []
        for given in ratings:
            student, carried = given["student"], "carried_term" in given
            term_id = given.get("carried_term", term.pk)
            now = current.get((student, term_id))
            code = None
            if carried and student not in arrived.get(term_id, ()):
                code = "not_arrived"
            elif not carried and student not in rateable:
                code = "not_in_class"
            elif stale(now, given["expected"]):
                code = "conflict"
            if code:
                errors.append({"student": student, "code": code})
            elif now is None or (now.level, now.comment, now.school_class_id) != (
                given["level"],
                given["comment"],
                klass.pk,
            ):
                rows.append(
                    ConductRating(
                        school=request.school,
                        school_year_id=klass.school_year_id,
                        term_id=term_id,
                        school_class=klass,
                        student_id=student,
                        level=given["level"],
                        comment=given["comment"],
                        carried=carried,
                        rated_by=request.membership,
                    )
                )
        return errors, rows


class ConductHistoryView(AskedMixin, GenericAPIView):
    """A student's ratings of a term, oldest first: all of them for a student rateable in the
    class, otherwise only this class's own."""

    permission_classes = [HasMembership, Can("conduct.rate", asked_class, read=True)]
    serializer_class = serializers.ConductHistorySerializer
    query = serializers.ConductHistoryQuerySerializer

    @extend_schema(
        parameters=[*TERM_AND_CLASS, OpenApiParameter("student", int, required=True)],
        responses=serializers.ConductHistorySerializer(many=True),
    )
    def get(self, request):
        given = self.asked(request)
        term, klass, student = given["term"], given["school_class"], given["student"]
        check_class(klass, term)
        rows = (
            ConductRating.objects.filter(term=term, student_id=student)
            .select_related("rated_by__account")
            .order_by("id")
        )
        rateable = rateable_enrollments(term, timezone.localdate())
        if not rateable.filter(school_class=klass, student_id=student).exists():
            rows = rows.filter(school_class=klass)
        data = [rating_data(row) for row in rows]
        return Response(serializers.ConductHistorySerializer(data, many=True).data)


class ConductExceptionView(AskedMixin, GenericAPIView):
    """The principal board's re-rating of a Chưa đạt year after summer training."""

    permission_classes = [HasMembership, Can("conduct.exception", asked_class)]
    serializer_class = serializers.ConductExceptionSerializer
    body = serializers.ConductExceptionInputSerializer

    @extend_schema(
        request=serializers.ConductExceptionInputSerializer,
        responses={
            201: serializers.ConductExceptionSerializer,
            400: serializers.ConductExceptionRefusedSerializer,
        },
    )
    def post(self, request):
        given = self.asked(request)
        klass, student = given["school_class"], given["student"]
        check_class(klass)
        with database_rules():
            hold_year(klass.school_year_id)
            SchoolClass.objects.select_for_update(no_key=True).get(pk=klass.pk)
            hold_students([student])
            terms = year_terms(klass.school_year_id)
            if not terms or not semester_is_locked(klass.school_id, klass.pk, terms[-1].pk):
                raise ValidationError({"status": ["semester_open"]})
            current = current_ratings(terms, [student])
            first, second = (
                getattr(current.get((student, term.pk)), "level", None)
                for term in (terms[0], terms[-1])
            )
            version = AssessmentProfileVersion.in_force_for(klass)
            rules = version.rules if version else None
            rateable = rateable_enrollments(terms[-1], timezone.localdate())
            # The database checks semester 2 only: the table is the profile's rules.
            if (
                conduct.year(rules, len(terms), first, second, None)[0] != conduct.FAILED
                or not rateable.filter(school_class=klass, student_id=student).exists()
            ):
                raise ValidationError({"student": ["year_not_failed"]})
            exception = ConductException.objects.create(
                school=request.school,
                school_year_id=klass.school_year_id,
                school_class=klass,
                student_id=student,
                level=given["level"],
                reason=given["reason"],
                entered_by=request.membership,
            )
        data = serializers.ConductExceptionSerializer(exception_data(exception)).data
        return Response(data, status=status.HTTP_201_CREATED)
