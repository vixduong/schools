"""The class results (docs/slices/1b-slice-4.md, 2-slice-3.md): each student's learning rating,
conduct, absences, promotion and award, or at Primary the annual rating, completion and award, read
by the class's homeroom teacher and the principal board."""

from drf_spectacular.utils import PolymorphicProxySerializer, extend_schema
from rest_framework.exceptions import ValidationError
from rest_framework.generics import GenericAPIView
from rest_framework.response import Response

from accounts.permissions import HasMembership
from permissions.drf import Can
from schools.locks import hold_students, hold_year
from schools.models import Level, SchoolClass
from schools.views import database_rules

from . import serializers
from .conduct_views import (
    TERM_AND_CLASS,
    AskedMixin,
    asked_class,
    check_class,
    check_term,
    year_terms,
)
from .models import PrimaryAward, semester_is_locked
from .primary_results import primary_results
from .results_data import class_results
from .views import with_gradebooks


def is_primary(klass):
    """A Primary class under a Primary profile version, as the gradebooks and the locks have it."""
    return (
        klass.grade.level.kind == Level.Kind.PRIMARY
        and SchoolClass.objects.filter(with_gradebooks(), pk=klass.pk).exists()
    )


class ClassResultsView(AskedMixin, GenericAPIView):
    """Read as the conduct sheet is (`conduct.rate`), because it shows conduct; the qualities and
    competencies of a Primary class are read by the same members (`traits.rate`)."""

    permission_classes = [HasMembership, Can("conduct.rate", asked_class, read=True)]
    serializer_class = serializers.ClassResultsSerializer
    query = serializers.LockSemesterSerializer

    @extend_schema(
        parameters=TERM_AND_CLASS,
        responses=PolymorphicProxySerializer(
            component_name="AnyClassResults",
            serializers=[
                serializers.ClassResultsSerializer,
                serializers.PrimaryClassResultsSerializer,
            ],
            resource_type_field_name=None,
        ),
    )
    def get(self, request):
        term, klass = self.asked(request)["term"], self.asked(request)["school_class"]
        if is_primary(klass):
            check_term(klass, term)
            data = primary_results(request, term, klass)
            return Response(serializers.PrimaryClassResultsSerializer(data).data)
        check_class(klass, term)
        data = class_results(request, term, klass)
        return Response(serializers.ClassResultsSerializer(data).data)


class PrimaryAwardView(AskedMixin, GenericAPIView):
    """The award that needs the class's recognition (Circular 27/2020 Art. 13), given or taken back
    by the class's homeroom teacher. Returns the student's year."""

    permission_classes = [HasMembership, Can("traits.rate", asked_class)]
    serializer_class = serializers.PrimaryYearSerializer
    body = serializers.PrimaryAwardInputSerializer

    @extend_schema(
        request=serializers.PrimaryAwardInputSerializer,
        responses={
            200: serializers.PrimaryYearSerializer,
            400: serializers.PrimaryAwardRefusedSerializer,
        },
    )
    def put(self, request):
        given = self.asked(request)
        klass, student = given["school_class"], given["student"]
        if not is_primary(klass):
            raise ValidationError({"school_class": ["not_primary"]})

        def year():
            """The student's, or None for one who is not in the class at its end."""
            rows = primary_results(request, terms[-1], klass)["students"]
            return next((row["year"] for row in rows if row["id"] == student), None)

        with database_rules():
            hold_year(klass.school_year_id)
            # as `ConductView.put`: what is read next is what a lock step or another entry committed
            SchoolClass.objects.select_for_update(no_key=True).get(pk=klass.pk)
            hold_students([student])
            terms = year_terms(klass.school_year_id)
            if not terms or not semester_is_locked(klass.school_id, klass.pk, terms[-1].pk):
                raise ValidationError({"status": ["semester_open"]})
            now = year()
            if now is None:
                raise ValidationError({"student": ["not_in_class"]})
            if not now["can_award"]:  # the member may: only the rating is left to refuse
                raise ValidationError({"student": ["not_well_done"]})
            if now["award_id"] != given["expected"]:
                raise ValidationError({"student": ["changed_meanwhile"]})
            if given["given"] != (now["award"] is not None):
                PrimaryAward.objects.create(
                    school=request.school,
                    school_year_id=klass.school_year_id,
                    school_class=klass,
                    student_id=student,
                    given=given["given"],
                    entered_by=request.membership,
                )
                now = year()
        return Response(serializers.PrimaryYearSerializer(now).data)
