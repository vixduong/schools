"""Qualities and competencies (docs/slices/2-slice-2.md): the homeroom teacher rates each student
of a Primary class at a checkpoint of a term. The database holds the write rules (grades migration
0015). Who is in the class, and what a stale save is, are conduct's rules."""

from django.utils import timezone
from drf_spectacular.utils import OpenApiParameter, extend_schema
from rest_framework import status
from rest_framework.exceptions import ValidationError
from rest_framework.generics import GenericAPIView
from rest_framework.response import Response

from accounts.permissions import HasMembership
from permissions.actor import Actor
from permissions.drf import Can
from permissions.engine import can
from schools.locks import hold_students, hold_year
from schools.models import AssessmentProfileVersion, Level, SchoolClass
from schools.views import database_rules

from . import serializers
from .conduct_views import (
    TERM_AND_CLASS,
    AskedMixin,
    asked_class,
    check_term,
    current_term,
    rateable_enrollments,
    stale,
    term_students,
    visible,
    year_terms,
)
from .models import TraitRating, semester_is_locked

CHECKPOINT = OpenApiParameter("checkpoint", str, required=True, enum=TraitRating.Checkpoint.values)
ENTERED = ("levels", "qualities_comment", "competencies_comment")


def check_class(klass, term=None):
    if klass.grade.level.kind != Level.Kind.PRIMARY:
        raise ValidationError({"school_class": ["not_primary"]})
    check_term(klass, term)


def current_ratings(term, checkpoint, student_ids):
    """{student id: the latest rating of the checkpoint}, whatever class gave it."""
    rows = (
        TraitRating.objects.filter(term=term, checkpoint=checkpoint, student_id__in=student_ids)
        .select_related("rated_by__account")
        .order_by("student_id", "-id")
        .distinct("student_id")
    )
    return {row.student_id: row for row in rows}


def rating_data(rating):
    return {
        "id": rating.pk,
        **{name: getattr(rating, name) for name in ENTERED},
        "by_name": rating.rated_by.account.display_name,
        "at": rating.rated_at,
    }


def sheet(request, term, klass, checkpoint):
    """The class's students of the term with their ratings of the checkpoint, in a fixed number of
    queries. Without `term`: of the latest started one, else the first."""
    today = timezone.localdate()
    terms = year_terms(klass.school_year_id)
    if term is None and terms:
        term = current_term(terms, today)
    version = AssessmentProfileVersion.in_force_for(klass)
    rules = version.rules if version else {}
    students = []
    if term:
        students = term_students(klass, term, today)
        ratings = current_ratings(term, checkpoint, [s["id"] for s in students])
        for entry in students:
            rating = visible(ratings.get(entry["id"]), entry["rateable"], klass)
            entry["rating"] = rating_data(rating) if rating else None
    return serializers.TraitSheetSerializer(
        {
            "class_name": klass.name,
            "term": term.pk if term else None,
            "terms": [{"id": t.pk, "name": t.name} for t in terms],
            "checkpoint": checkpoint,
            "traits": rules.get("traits", []),
            "levels": rules.get("trait_levels", []),
            "locked": bool(term) and semester_is_locked(klass.school_id, klass.pk, term.pk),
            "can": ["rate"] if can(Actor.of(request), "traits.rate", klass) else [],
            "students": students,
        }
    ).data


class TraitsView(AskedMixin, GenericAPIView):
    """GET: a class's sheet for a checkpoint of a term (`traits.rate`, the principal board reads).
    PUT: save ratings, all or nothing (the class's homeroom teacher)."""

    permission_classes = [HasMembership, Can("traits.rate", asked_class, read=True)]
    serializer_class = serializers.TraitSheetSerializer
    query = serializers.TraitSheetQuerySerializer
    body = serializers.SaveTraitsSerializer

    @extend_schema(
        parameters=[
            OpenApiParameter("school_class", int, required=True),
            OpenApiParameter("term", int),
            CHECKPOINT,
        ],
        responses=serializers.TraitSheetSerializer,
    )
    def get(self, request):
        given = self.asked(request)
        term, klass = given.get("term"), given["school_class"]
        check_class(klass, term)
        return Response(sheet(request, term, klass, given["checkpoint"]))

    @extend_schema(
        request=serializers.SaveTraitsSerializer,
        responses={
            200: serializers.TraitSheetSerializer,
            400: serializers.TraitsRefusedSerializer,
        },
    )
    def put(self, request):
        given = self.asked(request)
        term, klass, checkpoint = given["term"], given["school_class"], given["checkpoint"]
        check_class(klass, term)
        with database_rules():
            hold_year(klass.school_year_id)
            # as `ConductView.put`: saves of a class take turns with each other and a lock step
            SchoolClass.objects.select_for_update(no_key=True).get(pk=klass.pk)
            hold_students(rating["student"] for rating in given["ratings"])
            if semester_is_locked(klass.school_id, klass.pk, term.pk):
                raise ValidationError({"status": ["semester_locked"]})
            errors, rows = self.check(request, term, klass, checkpoint, given["ratings"])
            if errors:
                return Response({"ratings": errors}, status=status.HTTP_400_BAD_REQUEST)
            TraitRating.objects.bulk_create(rows)
        return Response(sheet(request, term, klass, checkpoint))

    @staticmethod
    def check(request, term, klass, checkpoint, ratings):
        """(errors, rows to write): a row is written when it differs from the current one, or
        another class wrote that one."""
        rateable = set(
            rateable_enrollments(term, timezone.localdate())
            .filter(school_class=klass)
            .values_list("student_id", flat=True)
        )
        current = current_ratings(term, checkpoint, [r["student"] for r in ratings])
        errors, rows = [], []
        for given in ratings:
            student = given["student"]
            now = current.get(student)
            code = None
            if student not in rateable:
                code = "not_in_class"
            elif stale(now, given["expected"]):
                code = "changed_meanwhile"
            if code:
                errors.append({"student": student, "code": code})
                continue
            entered = {name: given[name] for name in ENTERED}
            if now is None or (
                now.school_class_id != klass.pk
                or any(getattr(now, name) != value for name, value in entered.items())
            ):
                rows.append(
                    TraitRating(
                        school=request.school,
                        school_year_id=klass.school_year_id,
                        term=term,
                        school_class=klass,
                        student_id=student,
                        checkpoint=checkpoint,
                        rated_by=request.membership,
                        **entered,
                    )
                )
        return errors, rows


class TraitHistoryView(AskedMixin, GenericAPIView):
    """A student's ratings of a checkpoint of a term that this class wrote, newest first."""

    permission_classes = [HasMembership, Can("traits.rate", asked_class, read=True)]
    serializer_class = serializers.TraitRatingSerializer
    query = serializers.TraitHistoryQuerySerializer

    @extend_schema(
        parameters=[*TERM_AND_CLASS, OpenApiParameter("student", int, required=True), CHECKPOINT],
        responses=serializers.TraitRatingSerializer(many=True),
    )
    def get(self, request):
        given = self.asked(request)
        term, klass = given["term"], given["school_class"]
        check_class(klass, term)
        rows = (
            TraitRating.objects.filter(
                term=term,
                school_class=klass,
                student_id=given["student"],
                checkpoint=given["checkpoint"],
            )
            .select_related("rated_by__account")
            .order_by("-id")
        )
        data = [rating_data(row) for row in rows]
        return Response(serializers.TraitRatingSerializer(data, many=True).data)
