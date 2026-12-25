import os
from decimal import Decimal, DecimalException
from uuid import uuid4

from django.db import connection, models
from django.http import FileResponse
from django.utils import timezone
from drf_spectacular.types import OpenApiTypes
from drf_spectacular.utils import OpenApiParameter, extend_schema, extend_schema_view
from rest_framework import status
from rest_framework.exceptions import NotFound, ValidationError
from rest_framework.fields import IntegerField
from rest_framework.generics import GenericAPIView
from rest_framework.permissions import SAFE_METHODS
from rest_framework.response import Response

from accounts.permissions import HasMembership
from audit import log as audit
from config.uploads import BoundedUploadMixin
from permissions.actor import Actor, TeachingPair
from permissions.drf import Can, CanPermission
from permissions.engine import can, visible_pairs
from schools.locks import hold_students, hold_year
from schools.models import (
    AssessmentProfileVersion,
    Enrollment,
    Level,
    SchoolClass,
    Student,
    Subject,
    SubjectLoad,
    Term,
)
from schools.views import database_rules

from . import serializers
from .average_data import roster_averages, term_position
from .models import (
    COLUMN_ORDER,
    CarriedResult,
    Gradebook,
    GradebookColumn,
    GradebookComment,
    GradebookStep,
    ScoreEntry,
    TransferIn,
    semester_hold,
    semester_is_locked,
)
from .serializers import MAX_DOCUMENT_BYTES

SECONDARY = (Level.Kind.LOWER_SECONDARY, Level.Kind.UPPER_SECONDARY)
SCALE_MAX = Decimal(10)
# Primary: what a level column takes, and the lowest test score (a whole one, Circular 27/2020).
LEVEL_KINDS = (GradebookColumn.Kind.MID_LEVEL, GradebookColumn.Kind.END_LEVEL)
TEST_KINDS = (GradebookColumn.Kind.MID_TEST, GradebookColumn.Kind.END_TEST)
ACHIEVEMENT_LEVELS = (
    ScoreEntry.Result.WELL_DONE,
    ScoreEntry.Result.DONE,
    ScoreEntry.Result.NOT_DONE,
)
TEST_MIN = 1


def with_gradebooks():
    """The classes that have gradebooks: Lower and Upper Secondary, and Primary once a Primary
    profile is in force on the school year's first day (no book opens without one)."""
    starts_on = models.OuterRef("school_year__starts_on")
    profiles = AssessmentProfileVersion.objects.filter(
        models.Q(effective_to__isnull=True) | models.Q(effective_to__gte=starts_on),
        level_kind=Level.Kind.PRIMARY,
        effective_from__lte=starts_on,
    )
    return models.Q(grade__level__kind__in=SECONDARY) | models.Q(
        models.Exists(profiles), grade__level__kind=Level.Kind.PRIMARY
    )


ONE_DECIMAL = Decimal("0.1")

# The five steps: (matrix action on the gradebook's subject x class, the status it starts from).
STEPS = {
    GradebookStep.Action.SUBMIT: ("scores.enter", Gradebook.Status.DRAFT),
    GradebookStep.Action.WITHDRAW: ("scores.enter", Gradebook.Status.SUBMITTED),
    GradebookStep.Action.RETURN: ("gradebook.review", Gradebook.Status.SUBMITTED),
    GradebookStep.Action.APPROVE: ("gradebook.review", Gradebook.Status.SUBMITTED),
    GradebookStep.Action.REOPEN: ("gradebook.reopen", Gradebook.Status.APPROVED),
}
# A reviewer never reviews the gradebook they submitted (`gradebook_own_submission`).
REVIEWS = (GradebookStep.Action.RETURN, GradebookStep.Action.APPROVE)


def pair_of(gradebook):
    return TeachingPair(gradebook.subject, gradebook.school_class)


def gradebook_pair(request, view):
    return pair_of(view.get_gradebook())


def open_pair(request, view):
    body = view.open_body(request)
    return TeachingPair(body["subject"], body["school_class"])


class CanUseGradebook(CanPermission):
    """A gradebook by the subject x class it belongs to: `scores.view` to read it (every teacher
    and the board), `scores.enter` to write (the subject teacher of the pair)."""

    def has_permission(self, request, view):
        action = "scores.view" if request.method in SAFE_METHODS else "scores.enter"
        return Can(action, gradebook_pair)().has_permission(request, view)


class CanTakeStep(CanPermission):
    """A step by the matrix action it needs, on the gradebook's subject x class."""

    def has_permission(self, request, view):
        return Can(STEPS[view.step][0], gradebook_pair)().has_permission(request, view)


class CanListOrOpen(CanPermission):
    """Listing needs `scores.view`; opening one needs `scores.enter` on the pair in the body."""

    def has_permission(self, request, view):
        permission = (
            Can("scores.view") if request.method in SAFE_METHODS else Can("scores.enter", open_pair)
        )
        return permission().has_permission(request, view)


def latest_per_cell(entries):
    """The latest of `entries` in every cell (column x student). Narrow `entries` by gradebook,
    column or student only, never by value: a WHERE runs before DISTINCT ON."""
    return entries.order_by("column_id", "student_id", "-entered_at", "-id").distinct(
        "column_id", "student_id"
    )


def current_entries(gradebook):
    """The latest entry of every cell of the gradebook that has one. Narrow it by column or
    student, never by value: a WHERE runs before DISTINCT ON."""
    return latest_per_cell(ScoreEntry.objects.filter(column__gradebook=gradebook))


def roster(gradebook, today):
    """([(id, name)] by name, ids still in the class today): the students enrolled in the class at
    any time during the term, and those among them a new score may still be entered for (the rule
    of `scoreentry_student_in_class`)."""
    term = gradebook.term
    during_term = Enrollment.objects.filter(
        models.Q(valid_to__isnull=True) | models.Q(valid_to__gte=term.starts_on),
        school_class=gradebook.school_class,
        valid_from__lte=term.ends_on,
    )
    students = (
        Student.objects.filter(pk__in=during_term.values("student_id"))
        .order_by("full_name", "id")
        .values_list("id", "full_name")
    )
    in_class = set(during_term.in_force(today).values_list("student_id", flat=True))
    return list(students), in_class


def int_param(request, name):
    raw = request.query_params.get(name)
    if raw is None:
        raise ValidationError({name: ["required"]})
    return IntegerField().run_validation(raw)


class GradebookMixin:
    """The gradebook in the URL (404 for one of another School: RLS shows none)."""

    def get_gradebook(self):
        if not hasattr(self, "gradebook"):
            self.gradebook = (
                Gradebook.objects.select_related(
                    "term", "subject", "school_class", "profile_version"
                )
                .filter(pk=self.kwargs["pk"])
                .first()
            )
        if self.gradebook is None:
            raise NotFound
        return self.gradebook

    @staticmethod
    def lock(gradebook, states=(Gradebook.Status.DRAFT,), refusal=None):
        """Saves, releases and the workflow's steps of one gradebook take turns; a score entry in
        flight holds it FOR SHARE (a trigger) and so conflicts with a lock taken this way.
        Refuses `semester_locked` under a semester lock, then (`refusal`, by default 400
        `not_draft`; its key names both) unless its status, read under the lock, is one of
        `states`. Returns (today, clock) read once, after the lock: the School's day, the
        value `scoreentry_student_in_class` uses (the transaction's `now()`), and the database
        clock, the one source of every entry and release time, so those follow the order of the
        locks."""
        Gradebook.objects.select_for_update(no_key=True).get(pk=gradebook.pk)
        refusal = refusal or {"gradebook": ["not_draft"]}
        if semester_hold(gradebook.school_id, gradebook.school_class_id, gradebook.term_id):
            raise ValidationError({field: ["semester_locked"] for field in refusal})
        gradebook.refresh_from_db(fields=["status"])
        if gradebook.status not in states:
            raise ValidationError(refusal)
        with connection.cursor() as cursor:
            cursor.execute(
                "SELECT (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date, clock_timestamp()"
            )
            return cursor.fetchone()


def release_time(gradebook, clock):
    """When a column is released: the database clock, never earlier than an entry of the
    gradebook, so only a later entry is "after the release" (`changed_after_release`)."""
    latest = ScoreEntry.objects.filter(column__gradebook=gradebook).aggregate(
        latest=models.Max("entered_at")
    )["latest"]
    return max(clock, latest) if latest else clock


def regular_columns(rules, subject, periods_per_year):
    """How many regular columns the profile gives the subject (ADR 0006 `rules`)."""
    regular = rules["regular_assessments"]
    if subject.assessment == Subject.Assessment.COMMENT_ONLY:
        return regular["comment_only"]
    for band in regular["scored_by_periods_per_year"]:
        if band["up_to"] is None or periods_per_year <= band["up_to"]:
            return band["count"]
    raise AssertionError("the last band has no limit")


def column_counts(version, subject, load, grade):
    """{kind: how many columns} the profile gives the subject in the Grade."""
    rules, kinds = version.rules, GradebookColumn.Kind
    if version.form == "primary":

        def tests(checkpoint):
            return int(grade.number in rules["tests"][checkpoint].get(subject.primary_code, []))

        return {
            kinds.MID_LEVEL: 1,
            kinds.MID_TEST: tests("mid_term"),
            kinds.END_LEVEL: 1,
            kinds.END_TEST: tests("end_term"),
        }
    return {
        kinds.REGULAR: regular_columns(rules, subject, load.periods_per_year),
        kinds.MID_TERM: rules["periodic"]["mid_term"],
        kinds.END_TERM: rules["periodic"]["end_term"],
    }


class GradebooksView(GradebookMixin, GenericAPIView):
    """GET: the gradebooks the member may see (`scores.view`), by `?term=&school_class=&subject=`.
    POST: open one, or return the existing one (200); the subject teacher of the pair only."""

    permission_classes = [HasMembership, CanListOrOpen]
    serializer_class = serializers.GradebookSerializer

    def open_body(self, request):
        if not hasattr(self, "opened"):
            body = serializers.OpenGradebookSerializer(data=request.data)
            body.is_valid(raise_exception=True)
            self.opened = body.validated_data
        return self.opened

    @extend_schema(
        parameters=[
            *(
                OpenApiParameter(name, int, description=f"Only this {name}")
                for name in ("term", "school_class", "subject")
            ),
            OpenApiParameter(
                "to_review",
                int,
                description="1: only the submitted gradebooks this member may review (not the "
                "ones they submitted), newest submit first",
            ),
        ],
        responses=serializers.ReviewItemSerializer(many=True),  # the plain list omits the extras
    )
    def get(self, request):
        if request.query_params.get("to_review") == "1":
            return Response(
                serializers.ReviewItemSerializer(self.to_review(request), many=True).data
            )
        books = Gradebook.objects.filter(visible_pairs(Actor.of(request), "scores.view"))
        for name in ("term", "school_class", "subject"):
            if name in request.query_params:
                books = books.filter(**{f"{name}_id": int_param(request, name)})
        books = books.select_related("term", "subject", "school_class").order_by("-id")
        return Response(serializers.GradebookSerializer(books, many=True).data)

    @staticmethod
    def to_review(request):
        submits = GradebookStep.objects.filter(
            gradebook=models.OuterRef("pk"), action=GradebookStep.Action.SUBMIT
        ).order_by("-id")
        return (
            Gradebook.objects.filter(
                visible_pairs(Actor.of(request), "gradebook.review"),
                status=Gradebook.Status.SUBMITTED,
            )
            .annotate(
                submitted_by=models.Subquery(submits.values("by_id")[:1]),
                submitted_by_name=models.Subquery(submits.values("by__account__display_name")[:1]),
                submitted_at=models.Subquery(submits.values("at")[:1]),
            )
            .exclude(submitted_by=request.membership.pk)
            .select_related("term", "subject", "school_class")
            .order_by("-submitted_at", "-id")
        )

    @extend_schema(
        request=serializers.OpenGradebookSerializer,
        responses={
            200: serializers.GradebookDetailSerializer,
            201: serializers.GradebookDetailSerializer,
            400: serializers.OpenRefusedSerializer,
        },
    )
    def post(self, request):
        body = self.open_body(request)
        term, subject, klass = body["term"], body["subject"], body["school_class"]
        if term.school_year_id != klass.school_year_id:
            raise ValidationError({"term": ["not_in_class_year"]})
        existing = Gradebook.objects.filter(term=term, subject=subject, school_class=klass).first()
        if existing is not None:
            return Response(detail(request, existing))
        created = self.open(request, term, subject, klass)
        if created is None:  # opened by someone else while this request waited
            return Response(detail(request, self.existing(term, subject, klass)))
        return Response(detail(request, created), status=status.HTTP_201_CREATED)

    @staticmethod
    def existing(term, subject, klass):
        return Gradebook.objects.get(term=term, subject=subject, school_class=klass)

    def open(self, request, term, subject, klass):
        """The gradebook with its columns, in one transaction; None when it already exists. The
        profile version is the class's Level kind's in force on the school year's first day."""
        if klass.grade.level.kind == Level.Kind.PRESCHOOL:
            raise ValidationError({"school_class": ["not_secondary"]})
        year = klass.school_year
        with database_rules():
            # The load and the subject's form (at Primary its code) decide the columns and are
            # frozen once a gradebook exists: holding them FOR NO KEY UPDATE makes two openings, and
            # an edit of either, take turns. The subject is read again under the lock.
            load = (
                SubjectLoad.objects.select_for_update(no_key=True)
                .filter(school_year=year, grade=klass.grade, subject=subject)
                .first()
            )
            if load is None:
                raise ValidationError({"gradebook": ["no_subject_load"]})
            subject = Subject.objects.select_for_update(no_key=True).get(pk=subject.pk)
            version = AssessmentProfileVersion.in_force_for(klass)
            if version is None:
                raise ValidationError({"gradebook": ["no_profile_version"]})
            if version.form == "primary" and subject.primary_code is None:
                raise ValidationError({"gradebook": ["no_primary_code"]})
            if Gradebook.objects.filter(term=term, subject=subject, school_class=klass).exists():
                return None
            if semester_is_locked(request.school.pk, klass.pk, term.pk):
                raise ValidationError({"gradebook": ["semester_locked"]})
            gradebook = Gradebook.objects.create(
                school=request.school,
                school_year=year,
                term=term,
                subject=subject,
                school_class=klass,
                profile_version=version,
                opened_by=request.membership,
            )
            counts = column_counts(version, subject, load, klass.grade)
            GradebookColumn.objects.bulk_create(
                GradebookColumn(school=request.school, gradebook=gradebook, kind=kind, index=index)
                for kind, count in counts.items()
                for index in range(1, count + 1)
            )
        return gradebook


def can_take(request, gradebook, steps):
    """The steps this member may take now: the checks of the endpoints (matrix action, status, no
    review of one's own submission, none under a semester lock), not the completeness
    `submit` meets when taken. `gradebook.semester_locked` is set."""
    submitter = next(
        (s.by_id for s in reversed(steps) if s.action == GradebookStep.Action.SUBMIT), None
    )
    actor = Actor.of(request)
    return [
        action
        for action, (matrix, status_) in STEPS.items()
        if not gradebook.semester_locked
        and gradebook.status == status_
        and can(actor, matrix, pair_of(gradebook))
        and not (action in REVIEWS and submitter == request.membership.pk)
    ]


def detail(request, gradebook):
    """The grid: header, columns, and a row per student enrolled in the class during the term with
    each cell's current entry; the steps so far and the ones this member may take."""
    today = timezone.localdate()
    students, in_class = roster(gradebook, today)
    released = {
        (column, student): count
        for column, student, count in ScoreEntry.objects.filter(
            column__gradebook=gradebook, entered_at__gt=models.F("column__released_at")
        )
        .values_list("column_id", "student_id")
        .annotate(count=models.Count("id"))
    }
    cells: dict[int, list] = {}
    for entry in current_entries(gradebook):
        cells.setdefault(entry.student_id, []).append(
            {
                "column": entry.column_id,
                "entry": entry.pk,
                "value": entry.value,
                "result": entry.result,
                # Any entry after the release is a change; entry and release times are ordered by
                # the database clock (`GradebookMixin.lock`), so this is exact.
                "changed_after_release": (entry.column_id, entry.student_id) in released,
            }
        )
    steps = list(gradebook.gradebookstep_set.select_related("by__account").order_by("id"))
    gradebook.steps = [
        {
            "action": step.action,
            "by_name": step.by.account.display_name,
            "at": step.at,
            "comment": step.comment,
        }
        for step in steps
    ]
    gradebook.return_comment = (
        steps[-1].comment if steps and steps[-1].action == GradebookStep.Action.RETURN else None
    )
    gradebook.semester_locked = semester_is_locked(
        gradebook.school_id, gradebook.school_class_id, gradebook.term_id
    )
    gradebook.can = can_take(request, gradebook, steps)
    gradebook.profile_source = gradebook.profile_version.source
    gradebook.can_enter = can(Actor.of(request), "scores.enter", pair_of(gradebook))
    gradebook.columns = gradebook.gradebookcolumn_set.order_by(*COLUMN_ORDER)
    transfers = transfer_view(request, gradebook, [pk for pk, _ in students], in_class)
    left = {
        pk
        for pk, row in transfers.items()
        if row["left_on"] is not None and row["left_on"] < gradebook.term.ends_on
    }
    averages, comments = {}, {}  # no comment in a secondary book, no average in a Primary one
    if gradebook.profile_version.form == "primary":
        comments = {
            student: {
                "id": comment.pk,
                "text": comment.text,
                "by_name": comment.by.account.display_name,
                "at": comment.at,
            }
            for student, comment in current_comments(gradebook).items()
        }
    else:
        averages = roster_averages(gradebook, [pk for pk, _ in students], left)
    gradebook.students = [
        {
            "id": pk,
            "name": name,
            "in_class": pk in in_class,
            "cells": cells.get(pk, []),
            "averages": averages.get(pk),
            "comment": comments.get(pk),
            **transfers[pk],
        }
        for pk, name in students
    ]
    return serializers.GradebookDetailSerializer(gradebook).data


def current_comments(gradebook):
    """{student id: the latest comment, a blank one too (its id is what a save expects)}."""
    rows = (
        GradebookComment.objects.filter(gradebook=gradebook)
        .select_related("by__account")
        .order_by("student_id", "-id")
        .distinct("student_id")
    )
    return {row.student_id: row for row in rows}


def arrival_enrollments(gradebook, student_ids=None):
    """{student id: the Enrollment that started as a transfer_in inside the gradebook's term}."""
    term = gradebook.term
    found = Enrollment.objects.filter(
        reason_started=Enrollment.ReasonStarted.TRANSFER_IN,
        valid_from__gte=term.starts_on,
        valid_from__lte=term.ends_on,
    ).order_by("valid_from", "id")
    if student_ids is not None:
        found = found.filter(student_id__in=student_ids)
    return {enrollment.student_id: enrollment for enrollment in found}


def current_transfers(enrollments):
    """{enrollment id: its latest TransferIn}: a new row corrects the one before."""
    rows = (
        TransferIn.objects.filter(enrollment__in=enrollments)
        .order_by("enrollment_id", "-id")
        .distinct("enrollment_id")
    )
    return {row.enrollment_id: row for row in rows}


def current_carried(gradebook, student_ids=None):
    """The latest row of every carried cell of the gradebook's term and subject that is not
    cleared, by student."""
    rows = CarriedResult.objects.filter(term=gradebook.term, subject=gradebook.subject)
    if student_ids is not None:
        rows = rows.filter(student_id__in=student_ids)
    rows = rows.order_by("student_id", "kind", "index", "-id").distinct(
        "student_id", "kind", "index"
    )
    carried: dict[int, list] = {}
    for row in rows:
        if row.value is not None or row.result is not None:
            carried.setdefault(row.student_id, []).append(row)
    return carried


def transfer_view(request, gradebook, student_ids, in_class):
    """Per student the grid's extras: when they left the class, the arrival with its transfer
    record, their carried results, and whether this member may enter them."""
    arrivals = arrival_enrollments(gradebook, student_ids)
    records = current_transfers(arrivals.values())
    carried = current_carried(gradebook, student_ids)
    left = {}
    for enrollment in Enrollment.objects.filter(
        school_class=gradebook.school_class, student_id__in=set(student_ids) - in_class
    ).order_by("valid_from"):
        left[enrollment.student_id] = enrollment.valid_to
    actor = Actor.of(request)
    students = {s.pk: s for s in Student.objects.filter(pk__in=arrivals)}
    out = {}
    for pk in student_ids:
        enrollment = arrivals.get(pk)
        record = records.get(enrollment.pk) if enrollment else None
        out[pk] = {
            "left_on": left.get(pk),
            "can_carry": enrollment is not None
            and can(actor, "carried_results.enter", students[pk]),
            "arrival": None
            if enrollment is None
            else {
                "arrived_on": enrollment.valid_from,
                "source_school": record.source_school if record else None,
                "document_name": record.document_name if record else None,
                "recorded_at": record.recorded_at if record else None,
            },
            "carried": [
                {"kind": r.kind, "index": r.index, "value": r.value, "result": r.result}
                for r in carried.get(pk, [])
            ],
        }
    return out


class GradebookView(GradebookMixin, GenericAPIView):
    permission_classes = [HasMembership, CanUseGradebook]
    serializer_class = serializers.GradebookDetailSerializer

    @extend_schema(responses=serializers.GradebookDetailSerializer)
    def get(self, request, pk):
        return Response(detail(request, self.get_gradebook()))


def empty_cells(gradebook, today):
    """Every cell of a student still in the class that has no score (nothing, or a cleared cell)
    and no carried result of the same kind and index, column by column: what
    `gradebook_incomplete` would refuse a submit for."""
    students, in_class = roster(gradebook, today)
    scored = {
        (entry.column_id, entry.student_id)
        for entry in current_entries(gradebook)
        if entry.value is not None or entry.result is not None
    }
    carried = {
        (student, row.kind, row.index)
        for student, rows in current_carried(gradebook).items()
        for row in rows
    }
    return [
        {"column": column.pk, "student": student, "code": "incomplete"}
        for column in gradebook.gradebookcolumn_set.order_by(*COLUMN_ORDER)
        for student, _ in students
        if student in in_class
        and (column.pk, student) not in scored
        and (student, column.kind, column.index) not in carried
    ]


STEP_RESPONSES = {
    200: serializers.GradebookDetailSerializer,
    400: serializers.StepRefusedSerializer,
}


class GradebookStepView(GradebookMixin, GenericAPIView):
    """One step of the workflow (the five subclasses below): the member's matrix action first
    (403), the comment or reason (400 `required`), then, with the gradebook locked, no semester
    lock (`semester_locked`), the status it starts from (`wrong_state`), no review of one's own
    submission (`own_submission`) and, for a submit, a score in every cell (`cells`).
    The step is inserted and the database moves the status (`gradebookstep_applies`); the API
    never writes `status`. Returns the detail."""

    permission_classes = [HasMembership, CanTakeStep]
    serializer_class = serializers.GradebookDetailSerializer
    step: str
    text_serializer: type | None = None  # the body: a return's comment, a reopen's reason

    @extend_schema(request=None, responses=STEP_RESPONSES)
    def post(self, request, pk):
        gradebook = self.get_gradebook()
        comment = ""
        if self.text_serializer:
            body = self.text_serializer(data=request.data)
            body.is_valid(raise_exception=True)
            (comment,) = body.validated_data.values()
        with database_rules():
            today, clock = self.lock(
                gradebook,
                states=(STEPS[self.step][1],),
                refusal={"status": ["wrong_state"]},
            )
            steps = gradebook.gradebookstep_set.order_by("id")
            if self.step in REVIEWS:
                submit = steps.filter(action=GradebookStep.Action.SUBMIT).last()
                if submit and submit.by_id == request.membership.pk:
                    raise ValidationError({"status": ["own_submission"]})
            # An approve too: a student may have joined since the submit, and the reviewer then
            # returns the book rather than releasing a column that cannot be released.
            if self.step in (GradebookStep.Action.SUBMIT, GradebookStep.Action.APPROVE) and (
                missing := empty_cells(gradebook, today)
            ):
                return Response({"cells": missing}, status=status.HTTP_400_BAD_REQUEST)
            if self.step == GradebookStep.Action.APPROVE:  # approval releases the rest
                GradebookColumn.objects.filter(
                    gradebook=gradebook, released_at__isnull=True
                ).update(released_at=release_time(gradebook, clock), released_by=request.membership)
            GradebookStep.objects.create(
                school=request.school,
                gradebook=gradebook,
                action=self.step,
                by=request.membership,
                comment=comment,
            )
        gradebook.refresh_from_db(fields=["status"])
        return Response(detail(request, gradebook))


class SubmitView(GradebookStepView):
    step = GradebookStep.Action.SUBMIT


class WithdrawView(GradebookStepView):
    step = GradebookStep.Action.WITHDRAW


@extend_schema_view(
    post=extend_schema(request=serializers.ReturnSerializer, responses=STEP_RESPONSES)
)
class ReturnView(GradebookStepView):
    step = GradebookStep.Action.RETURN
    text_serializer = serializers.ReturnSerializer


class ApproveView(GradebookStepView):
    step = GradebookStep.Action.APPROVE


@extend_schema_view(
    post=extend_schema(request=serializers.ReopenSerializer, responses=STEP_RESPONSES)
)
class ReopenView(GradebookStepView):
    step = GradebookStep.Action.REOPEN
    text_serializer = serializers.ReopenSerializer


def judge(cell, kind, assessment):
    """(code, value): what is wrong with a cell's form or value for its column's kind (None when
    nothing), and the value as a one-decimal Decimal (None for a cleared cell or a result). The
    rules of `scoreentry_fits_kind`, by column kind first. The API never rounds."""
    value, result = cell["value"], cell["result"]
    if kind in LEVEL_KINDS:
        fits = value is None and (result is None or result in ACHIEVEMENT_LEVELS)
        return (None if fits else "not_a_level"), None
    if kind in TEST_KINDS:
        code, number = judge_score(value, result)
        if code or (number is not None and (number < TEST_MIN or number % 1)):
            return "not_a_test_score", None
        return None, number
    if assessment == Subject.Assessment.COMMENT_ONLY:
        fits = value is None and result not in ACHIEVEMENT_LEVELS
        return (None if fits else "wrong_form"), None
    return judge_score(value, result)


def judge_score(value, result):
    """`judge` for a cell that takes a score from 0 to 10 with one decimal."""
    if result is not None:
        return "wrong_form", None
    if value is None:
        return None, None
    if isinstance(value, bool) or not isinstance(value, int | float | str):
        return "wrong_form", None
    try:  # any DecimalException: "1e9999999" overflows `normalize`, not the parse
        number = Decimal(str(value).strip())
        if not number.is_finite():
            return "wrong_form", None
        if number.normalize().as_tuple().exponent < -1:
            return "too_many_decimals", None
    except DecimalException:
        return "wrong_form", None
    if not 0 <= number <= SCALE_MAX:
        return "out_of_range", None
    return None, number.quantize(ONE_DECIMAL)


def describe(entry):
    """A cell's current entry as the screen shows it beside a conflicting save."""
    return {
        "entry": entry.pk,
        "value": entry.value,
        "result": entry.result,
        "entered_by_name": entry.entered_by.account.display_name,
        "entered_at": entry.entered_at,
    }


def check_cell(cell, kind, assessment, in_class, now):
    """(code, value) for one cell against its `now` (current entry): the code of what is wrong
    (None when nothing) and the value to save. A student who left, then a bad form or value,
    then a stale `expected` (someone else saved the cell meanwhile)."""
    if cell["student"] not in in_class:
        return "not_enrolled", None
    code, value = judge(cell, kind, assessment)
    if code is None and (now.pk if now else None) != cell["expected"]:
        return "conflict", None
    return code, value


class GradebookCellsView(GradebookMixin, GenericAPIView):
    """Save cells of the grid, all or nothing. In one transaction, with the gradebook locked: a
    cell whose current entry is not the one the client last saw (`expected`) is a conflict, an
    invalid one an error; any of either and nothing is saved (400 with each failing cell's code),
    otherwise an entry is appended for every cell whose value differs from its current one."""

    permission_classes = [HasMembership, CanUseGradebook]
    serializer_class = serializers.SaveCellsSerializer

    @extend_schema(
        request=serializers.SaveCellsSerializer,
        responses={200: serializers.SavedCellsSerializer, 400: serializers.SaveRefusedSerializer},
    )
    def put(self, request, pk):
        gradebook = self.get_gradebook()
        body = self.get_serializer(data=request.data)
        body.is_valid(raise_exception=True)
        errors, saved = self.save(request, gradebook, body.validated_data["cells"])
        if errors:
            return Response({"cells": errors}, status=status.HTTP_400_BAD_REQUEST)
        return Response({"cells": saved})

    @classmethod
    def save(cls, request, gradebook, given):
        """The one way a score is written, as the signed-in teacher: also by the push of an online
        test's results. (what is wrong with a cell, the saved cells): one of them is empty. Who may
        (`scores.enter`) is the caller's to check."""
        # A gradebook never gains or loses a column, so they are read before the lock.
        columns = dict(gradebook.gradebookcolumn_set.values_list("pk", "kind"))
        if any(cell["column"] not in columns for cell in given):
            raise ValidationError({"request": ["unknown_column"]})
        with database_rules():
            # The year and the students before the enrollments, as closing the year and an import
            # take them. Saves share both locks: no teacher waits for another.
            hold_year(gradebook.school_year_id)
            # everything below reads what the last saver committed
            today, clock = cls.lock(gradebook)
            hold_students(cell["student"] for cell in given)
            _, in_class = roster(gradebook, today)
            current = {
                (entry.column_id, entry.student_id): entry
                for entry in current_entries(gradebook).select_related("entered_by__account")
            }
            checked, errors = [], []
            for cell in given:
                now = current.get((cell["column"], cell["student"]))
                code, value = check_cell(
                    cell, columns[cell["column"]], gradebook.subject.assessment, in_class, now
                )
                if code is None:
                    checked.append((cell, value, now))
                else:
                    errors.append(
                        {
                            "column": cell["column"],
                            "student": cell["student"],
                            "code": code,
                            "current": describe(now) if code == "conflict" and now else None,
                        }
                    )
            return errors, [] if errors else cls.append(request, checked, clock)

    @staticmethod
    def append(request, checked, clock):
        """An entry for every checked cell whose value or result differs from its current one;
        the cells with the id of their current entry afterwards."""
        # The database clock after the lock, never earlier than the current entry of a cell: the
        # latest entry (by time, then id) is the cell's score (trigger `scoreentry_in_order`).
        at = max([clock, *(now.entered_at for _, _, now in checked if now)])
        written = {}
        for cell, value, now in checked:
            if (value, cell["result"]) != ((now.value, now.result) if now else (None, None)):
                written[cell["column"], cell["student"]] = ScoreEntry(
                    school=request.school,
                    column_id=cell["column"],
                    student_id=cell["student"],
                    value=value,
                    result=cell["result"],
                    entered_by=request.membership,
                    entered_at=at,
                )
        ScoreEntry.objects.bulk_create(written.values())
        return [
            {
                "column": cell["column"],
                "student": cell["student"],
                "entry": written[key].pk if key in written else (now.pk if now else None),
            }
            for cell, _, now in checked
            for key in [(cell["column"], cell["student"])]
        ]


class GradebookCommentsView(GradebookMixin, GenericAPIView):
    """Save the comments of a Primary gradebook's students, all or nothing: a row is appended for
    every text that differs from the current one, and a blank one clears it."""

    permission_classes = [HasMembership, CanUseGradebook]
    serializer_class = serializers.SaveCommentsSerializer

    @extend_schema(
        request=serializers.SaveCommentsSerializer,
        responses={
            200: serializers.GradebookDetailSerializer,
            400: serializers.CommentsRefusedSerializer,
        },
    )
    def put(self, request, pk):
        gradebook = self.get_gradebook()
        body = self.get_serializer(data=request.data)
        body.is_valid(raise_exception=True)
        if gradebook.profile_version.form != "primary":
            raise ValidationError({"gradebook": ["not_primary"]})
        with database_rules():
            hold_year(gradebook.school_year_id)
            today, _ = self.lock(gradebook)
            hold_students(given["student"] for given in body.validated_data["comments"])
            _, in_class = roster(gradebook, today)
            current = current_comments(gradebook)
            errors, rows = [], []
            for given in body.validated_data["comments"]:
                student, now = given["student"], current.get(given["student"])
                if student not in in_class:
                    errors.append({"student": student, "code": "not_enrolled"})
                elif (now.pk if now else None) != given["expected"]:
                    errors.append({"student": student, "code": "changed_meanwhile"})
                elif given["text"] != (now.text if now else ""):
                    rows.append(
                        GradebookComment(
                            school=request.school,
                            gradebook=gradebook,
                            student_id=student,
                            text=given["text"],
                            by=request.membership,
                        )
                    )
            if errors:
                return Response({"comments": errors}, status=status.HTTP_400_BAD_REQUEST)
            GradebookComment.objects.bulk_create(rows)
        return Response(detail(request, gradebook))


class ColumnReleaseView(GradebookMixin, GenericAPIView):
    """The subject teacher releases a column once, when every student still enrolled has a score
    in it."""

    permission_classes = [HasMembership, CanUseGradebook]
    serializer_class = serializers.ColumnSerializer

    @extend_schema(
        request=None,
        responses={200: serializers.ColumnSerializer, 400: serializers.ReleaseRefusedSerializer},
    )
    def post(self, request, pk, column):
        gradebook = self.get_gradebook()
        with database_rules():
            # Release stays open while the gradebook is submitted: it changes no score.
            today, clock = self.lock(
                gradebook, states=(Gradebook.Status.DRAFT, Gradebook.Status.SUBMITTED)
            )
            students, in_class = roster(gradebook, today)
            released = GradebookColumn.objects.filter(gradebook=gradebook, pk=column).first()
            if released is None:
                raise NotFound
            if released.released_at is not None:
                raise ValidationError({"column": ["already_released"]})
            # Filtered here, not in SQL: a WHERE runs before DISTINCT ON and would bring back the
            # entry a clearing replaced.
            scored = {
                entry.student_id
                for entry in current_entries(gradebook).filter(column=released)
                if entry.value is not None or entry.result is not None
            }
            # A current carried result of the same kind and index fills the cell (`empty_cells`).
            scored |= {
                student
                for student, rows in current_carried(gradebook).items()
                if any((r.kind, r.index) == (released.kind, released.index) for r in rows)
            }
            missing = [
                {"id": pk, "name": name}
                for pk, name in students
                if pk in in_class and pk not in scored
            ]
            if missing:
                return Response(
                    {"column": ["incomplete"], "students": missing},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            released.released_at = release_time(gradebook, clock)
            released.released_by = request.membership
            released.save(update_fields=["released_at", "released_by"])
        return Response(serializers.ColumnSerializer(released).data)


class GradebookHistoryView(GradebookMixin, GenericAPIView):
    permission_classes = [HasMembership, CanUseGradebook]
    serializer_class = serializers.HistoryEntrySerializer

    @extend_schema(
        parameters=[
            OpenApiParameter("column", int, required=True),
            OpenApiParameter("student", int, required=True),
        ],
        responses=serializers.HistoryEntrySerializer(many=True),
    )
    def get(self, request, pk):
        gradebook = self.get_gradebook()
        column, student = int_param(request, "column"), int_param(request, "student")
        if not gradebook.gradebookcolumn_set.filter(pk=column).exists():
            raise NotFound
        entries = (
            ScoreEntry.objects.filter(column_id=column, student_id=student)
            .select_related("entered_by__account")
            .order_by("entered_at", "id")
        )
        data = [
            {
                "id": entry.pk,
                "value": entry.value,
                "result": entry.result,
                "entered_by_name": entry.entered_by.account.display_name,
                "entered_at": entry.entered_at,
            }
            for entry in entries
        ]
        return Response(serializers.HistoryEntrySerializer(data, many=True).data)


class MyGradebooksView(GenericAPIView):
    """The signed-in teacher's teaching pairs of this school year with each term's gradebook (or
    none yet): the teacher home's board and the `/gradebook` picker. Empty for anyone who teaches
    nothing in a class that has gradebooks."""

    permission_classes = [HasMembership, Can("scores.view")]
    serializer_class = serializers.MyPairSerializer

    @extend_schema(responses=serializers.MyPairSerializer(many=True))
    def get(self, request):
        pairs = Actor.of(request).teaching_pairs
        today = timezone.localdate()
        classes = SchoolClass.objects.select_related("school_year", "grade__level").filter(
            with_gradebooks(),
            pk__in={klass for _, klass in pairs},
            school_year__starts_on__lte=today,
            school_year__ends_on__gte=today,
        )
        subjects = Subject.objects.in_bulk({subject for subject, _ in pairs})
        terms = {}
        for term in Term.objects.filter(school_year__in=[k.school_year_id for k in classes]):
            terms.setdefault(term.school_year_id, []).append(term)
        latest_step = GradebookStep.objects.filter(gradebook=models.OuterRef("pk")).order_by("-id")
        books = {
            (book.subject_id, book.school_class_id, book.term_id): book
            for book in Gradebook.objects.filter(school_class__in=classes).annotate(
                latest_action=models.Subquery(latest_step.values("action")[:1])
            )
        }
        data = [
            {
                "subject": subject.pk,
                "subject_name": subject.name,
                "school_class": klass.pk,
                "class_name": klass.name,
                "terms": [
                    {
                        "term": term.pk,
                        "term_name": term.name,
                        "gradebook": book.pk if book else None,
                        "status": book.status if book else None,
                        "returned": bool(book)
                        and book.latest_action == GradebookStep.Action.RETURN,
                    }
                    for term in sorted(
                        terms.get(klass.school_year_id, []), key=lambda t: t.starts_on
                    )
                    for book in [books.get((subject.pk, klass.pk, term.pk))]
                ],
            }
            for klass in sorted(classes, key=lambda k: k.name)
            for subject in sorted(
                (subjects[s] for s, c in pairs if c == klass.pk), key=lambda s: s.name
            )
        ]
        return Response(serializers.MyPairSerializer(data, many=True).data)


DOCUMENT_TYPES = (  # (first bytes, extension, content type): a file is judged by what it holds
    (b"%PDF-", "pdf", "application/pdf"),
    (b"\xff\xd8\xff", "jpg", "image/jpeg"),
    (b"\x89PNG\r\n\x1a\n", "png", "image/png"),
    (b"PK\x03\x04", "zip", "application/zip"),  # a report card's transfer package, never opened
)


def document_type(file):
    head = file.read(8)
    file.seek(0)
    return next((t for t in DOCUMENT_TYPES if head.startswith(t[0])), None)


class TransferMixin(GradebookMixin):
    """A student of the gradebook's roster (404 otherwise) who arrived during its term."""

    def get_student(self):
        if not hasattr(self, "student"):
            students, _ = roster(self.get_gradebook(), timezone.localdate())
            if self.kwargs["student"] not in {pk for pk, _ in students}:
                raise NotFound
            self.student = Student.objects.get(pk=self.kwargs["student"])
        return self.student

    def arrival(self):
        enrollment = arrival_enrollments(self.get_gradebook(), [self.get_student().pk]).get(
            self.get_student().pk
        )
        if enrollment is None:
            raise ValidationError({"student": ["not_arrived"]})
        return enrollment


def student_target(request, view):
    return view.get_student()


class TransferView(BoundedUploadMixin, TransferMixin, GenericAPIView):
    """Record the source School and the transfer document of an arriving student (a new row
    corrects the one before)."""

    permission_classes = [HasMembership, Can("carried_results.enter", student_target)]
    serializer_class = serializers.TransferInputSerializer
    upload_field = "document"
    max_upload_bytes = MAX_DOCUMENT_BYTES

    @extend_schema(
        request={"multipart/form-data": serializers.TransferInputSerializer},
        responses={
            201: serializers.GradebookDetailSerializer,
            400: serializers.TransferRefusedSerializer,
        },
    )
    def post(self, request, pk, student):
        gradebook = self.get_gradebook()
        body = self.get_serializer(data=request.data)
        body.is_valid(raise_exception=True)
        enrollment = self.arrival()
        file = body.validated_data["document"]
        if file.size > MAX_DOCUMENT_BYTES:
            raise ValidationError({"document": ["too_large"]})
        kind = document_type(file)
        if kind is None:
            raise ValidationError({"document": ["unsupported_type"]})
        record = TransferIn(
            school=request.school,
            student=self.get_student(),
            enrollment=enrollment,
            source_school=body.validated_data["source_school"].strip(),
            document_name=os.path.basename(file.name)[:200],
            recorded_by=request.membership,
        )
        record.document.save(
            f"{request.school.pk}/transfers/{uuid4().hex}.{kind[1]}", file, save=False
        )
        try:
            with database_rules():
                hold_students([record.student_id])
                record.save()
        except ValidationError:
            record.document.delete(save=False)  # no row points at the file
            raise
        return Response(detail(request, gradebook), status=status.HTTP_201_CREATED)


class TransferDocumentView(TransferMixin, GenericAPIView):
    """The current transfer document, to the gradebook's readers; each read is logged."""

    permission_classes = [HasMembership, CanUseGradebook]
    serializer_class = None

    @extend_schema(
        responses={(200, "application/octet-stream"): OpenApiTypes.BINARY},
    )
    def get(self, request, pk, student):
        enrollment = arrival_enrollments(self.get_gradebook(), [self.get_student().pk]).get(
            self.get_student().pk
        )
        record = current_transfers([enrollment]).get(enrollment.pk) if enrollment else None
        if record is None:
            raise NotFound
        audit.record("transfer_document.view", record)
        extension = record.document.name.rsplit(".", 1)[-1]
        content_type = next(
            (t[2] for t in DOCUMENT_TYPES if t[1] == extension), "application/octet-stream"
        )
        response = FileResponse(
            record.document.open("rb"),
            as_attachment=True,
            filename=f"transfer-{record.pk}.{extension}",
            content_type=content_type,
        )
        response["X-Content-Type-Options"] = "nosniff"
        response["Content-Security-Policy"] = "sandbox"
        response["Cache-Control"] = "no-store"
        return response


class CarriedView(TransferMixin, GenericAPIView):
    """Save an arriving student's carried results for the gradebook's term and subject, all or
    nothing: a row is appended for every result that differs from the current one."""

    permission_classes = [HasMembership, Can("carried_results.enter", student_target)]
    serializer_class = serializers.SaveCarriedSerializer

    @extend_schema(
        request=serializers.SaveCarriedSerializer,
        responses={
            200: serializers.GradebookDetailSerializer,
            400: serializers.TransferRefusedSerializer,
        },
    )
    def put(self, request, pk, student):
        gradebook = self.get_gradebook()
        body = self.get_serializer(data=request.data)
        body.is_valid(raise_exception=True)
        self.arrival()
        columns = {(c.kind, c.index) for c in gradebook.gradebookcolumn_set.all()}
        term, student_ = gradebook.term, self.get_student()
        # The one carried result that is no column: a scored subject's first-semester average, in
        # a term after another of its year (`carriedresult_previous_average_fits`); none at Primary.
        if (
            gradebook.profile_version.form != "primary"
            and gradebook.subject.assessment == Subject.Assessment.SCORED
            and term_position(term)[1]
        ):
            columns.add((CarriedResult.Kind.PREVIOUS_SEMESTER_AVERAGE, 1))
        with database_rules():
            # Every gradebook of the term and subject for a class the student was in, in id order
            # (the trigger `carriedresult_gradebook_open` locks the same set): a step or a save
            # in one of them takes turns with this one, and a signed one refuses it.
            classes = Enrollment.objects.filter(
                models.Q(valid_to__isnull=True) | models.Q(valid_to__gte=term.starts_on),
                student=student_,
                valid_from__lte=term.ends_on,
            ).values("school_class_id")
            books = (
                Gradebook.objects.select_for_update(no_key=True)
                .filter(term=term, subject=gradebook.subject, school_class_id__in=classes)
                .order_by("id")
            )
            # The classes in the order of their ids, as making report cards takes them.
            by_class = sorted(books, key=lambda book: book.school_class_id)
            if any(semester_hold(b.school_id, b.school_class_id, b.term_id) for b in by_class):
                raise ValidationError({"gradebook": ["semester_locked"]})
            if any(book.status != Gradebook.Status.DRAFT for book in books):
                raise ValidationError({"gradebook": ["not_draft"]})
            hold_students([student_.pk])
            now = {
                (r.kind, r.index): r
                for r in current_carried(gradebook, [student_.pk]).get(student_.pk, [])
            }
            errors, rows = [], []
            for given in body.validated_data["results"]:
                key = (given["kind"], given["index"])
                if key not in columns:
                    code, value = "unknown_column", None
                else:
                    code, value = judge(given, key[0], gradebook.subject.assessment)
                if code is not None:
                    errors.append({"kind": key[0], "index": key[1], "code": code})
                    continue
                before = now.get(key)
                if (value, given["result"]) != (
                    (before.value, before.result) if before else (None, None)
                ):
                    rows.append(
                        CarriedResult(
                            school=request.school,
                            student=student_,
                            term=term,
                            subject=gradebook.subject,
                            kind=key[0],
                            index=key[1],
                            value=value,
                            result=given["result"],
                            entered_by=request.membership,
                        )
                    )
            if errors:
                return Response({"results": errors}, status=status.HTTP_400_BAD_REQUEST)
            CarriedResult.objects.bulk_create(rows)
        return Response(detail(request, gradebook))
