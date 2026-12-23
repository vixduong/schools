"""The semester lock (docs/slices/1b-slice-2.md): the principal board closes a term for a class
and takes the lock off again. The database holds every rule (grades migrations 0007 and 0008)."""

from django.db import connection
from django.db.models import Count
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
from report_cards.models import holding
from schools.models import AssessmentProfileVersion, Level, SchoolClass
from schools.views import database_rules

from . import serializers
from .conduct_views import rateable_enrollments
from .models import ConductRating, SemesterLockStep, SemesterSubjectState, TraitRating
from .views import SECONDARY, with_gradebooks

LOCK, UNLOCK = SemesterLockStep.Action.LOCK, SemesterLockStep.Action.UNLOCK
# The states a lock waits for (`semesterlockstep_gradebooks_approved`).
BLOCKING = (
    SemesterSubjectState.DRAFT,
    SemesterSubjectState.SUBMITTED,
    SemesterSubjectState.NOT_OPENED,
)
# What the trigger refuses, as the API says it.
REFUSALS = {
    "semesterlockstep_in_turn": "wrong_state",
    "semesterlockstep_earlier_term_open": "earlier_term_open",
    "semesterlockstep_later_term_locked": "later_term_locked",
    "semesterlockstep_report_cards_open": "report_cards_live",
}


def subjects_of(term, classes):
    """{class id: its subjects in the term, by name} (SQL `semester_subjects`), in one query."""
    found = {klass.pk: [] for klass in classes}
    with connection.cursor() as cursor:
        cursor.execute(
            "SELECT k.id, s.subject_id, j.name, s.gradebook_id, s.state"
            " FROM unnest(%s::bigint[]) AS k(id)"
            " CROSS JOIN LATERAL semester_subjects(%s, k.id, %s) s"
            " JOIN schools_subject j ON j.id = s.subject_id"
            " ORDER BY j.name, j.id",
            [list(found), term.school_id, term.pk],
        )
        for klass, subject, name, gradebook, state in cursor.fetchall():
            found[klass].append(
                {"subject": subject, "subject_name": name, "gradebook": gradebook, "state": state}
            )
    return found


def closed_of(term, classes):
    """The classes the term is closed for (SQL `semester_is_locked`: its own lock or a later
    term's), in one query."""
    with connection.cursor() as cursor:
        cursor.execute(
            "SELECT k.id FROM unnest(%s::bigint[]) AS k(id) WHERE semester_is_locked(%s, k.id, %s)",
            [[klass.pk for klass in classes], term.school_id, term.pk],
        )
        return {klass for (klass,) in cursor.fetchall()}


def fully_traited(term, klass):
    """The students whose current end-term rating has every trait of the Primary version (that of
    `klass`, the same for every Primary class of the term's year), as a subquery."""
    version = AssessmentProfileVersion.in_force_for(klass)
    codes = [t["code"] for t in version.rules.get("traits", [])] if version else []
    current = (
        TraitRating.objects.filter(term=term, checkpoint=TraitRating.Checkpoint.END_TERM)
        .order_by("student_id", "-id")
        .distinct("student_id")
    )
    return TraitRating.objects.filter(pk__in=current.values("pk"), levels__has_keys=codes).values(
        "student_id"
    )


def unrated_of(term, classes, rated):
    """{class id: its students who can be rated for the term and are not in `rated`}, in one
    query."""
    return dict(
        rateable_enrollments(term, timezone.localdate())
        .filter(school_class__in=classes)
        .exclude(student_id__in=rated)
        .values_list("school_class_id")
        .annotate(count=Count("id"))
        .order_by()
    )


def entries(request, term, classes):
    """The list's entry of every class, in a fixed number of queries."""
    steps = {klass.pk: [] for klass in classes}
    for step in (
        SemesterLockStep.objects.filter(term=term, school_class__in=classes)
        .select_related("by__account")
        .order_by("id")
    ):
        steps[step.school_class_id].append(step)
    subjects = subjects_of(term, classes)
    primary = [k for k in classes if k.grade.level.kind == Level.Kind.PRIMARY]
    secondary = [k for k in classes if k.grade.level.kind in SECONDARY]
    unrated = unrated_of(
        term, secondary, ConductRating.objects.filter(term=term).values("student_id")
    )
    if primary:
        unrated |= unrated_of(term, primary, fully_traited(term, primary[0]))
    closed = closed_of(term, classes)
    actor = Actor.of(request)
    data = []
    for klass in classes:
        own = steps[klass.pk]
        locked = bool(own) and own[-1].action == LOCK
        next_step = UNLOCK if locked else LOCK
        offered = locked or klass.pk not in closed  # no lock of a term a later lock closed
        data.append(
            {
                "school_class": klass.pk,
                "class_name": klass.name,
                "level_kind": klass.grade.level.kind,
                "locked": locked,
                "closed": klass.pk in closed,
                "steps": [
                    {
                        "action": step.action,
                        "by_name": step.by.account.display_name,
                        "at": step.at,
                        "reason": step.reason,
                    }
                    for step in own
                ],
                "subjects": subjects[klass.pk],
                "can": [next_step]
                if offered and can(actor, f"semester.{next_step}", klass)
                else [],
                "unrated": unrated.get(klass.pk, 0),
            }
        )
    return serializers.SemesterLockSerializer(data, many=True).data


class SemesterLocksView(GenericAPIView):
    """Every class of the term's year that has gradebooks, by name."""

    permission_classes = [HasMembership, Can("semester.lock")]
    serializer_class = serializers.SemesterLockSerializer

    @extend_schema(
        parameters=[OpenApiParameter("term", int, required=True)],
        responses=serializers.SemesterLockSerializer(many=True),
    )
    def get(self, request):
        query = serializers.SemesterTermSerializer(data=request.query_params)
        query.is_valid(raise_exception=True)
        term = query.validated_data["term"]
        classes = list(
            SchoolClass.objects.filter(with_gradebooks(), school_year=term.school_year_id)
            .select_related("grade__level")
            .order_by("name", "id")
        )
        return Response(entries(request, term, classes))


def asked_class(request, view):
    return view.asked(request)["school_class"]


def held_by_other_classes(klass, term):
    """The students whose cards keep the term locked and their cards' classes, when none of those
    cards is of this class (a moved student, or a class change dated back); else []."""
    cards = list(
        holding(klass, term)
        .order_by("student__full_name", "student_id")
        .values_list("student_id", "student__full_name", "school_class_id", "school_class__name")
    )
    if any(class_id == klass.pk for _, _, class_id, _ in cards):
        return []
    return [{"id": pk, "name": name, "card_class": other} for pk, name, _, other in cards]


class SemesterStepView(GenericAPIView):
    """A lock or an unlock: the member's matrix action on the class first (403), then the step,
    which the database accepts or refuses by name. Returns the class's entry."""

    serializer_class = serializers.SemesterLockSerializer
    step: str

    def asked(self, request):
        if not hasattr(self, "body"):
            body = serializers.LockSemesterSerializer(data=request.data)
            body.is_valid(raise_exception=True)
            self.body = body.validated_data
        return self.body

    def post(self, request):
        term, klass = self.asked(request)["term"], self.asked(request)["school_class"]
        if not SchoolClass.objects.filter(with_gradebooks(), pk=klass.pk).exists():
            raise ValidationError({"school_class": ["not_secondary"]})
        if term.school_year_id != klass.school_year_id:
            raise ValidationError({"term": ["not_in_class_year"]})
        reason = ""
        if self.step == UNLOCK:
            given = serializers.ReopenSerializer(data=request.data)
            given.is_valid(raise_exception=True)
            reason = given.validated_data["reason"]
        # The lock the trigger takes, held before the step gets its id: the steps of a class are
        # numbered in the order they commit, and a refusal reads what the trigger read.
        SchoolClass.objects.select_for_update(no_key=True).get(pk=klass.pk)
        try:
            with database_rules():
                SemesterLockStep.objects.create(
                    school=request.school,
                    school_year_id=term.school_year_id,
                    term=term,
                    school_class=klass,
                    action=self.step,
                    by=request.membership,
                    reason=reason,
                )
        except ValidationError as refused:
            name = str(refused.detail["constraint"][0])
            if name == "semesterlockstep_gradebooks_approved":
                rows = subjects_of(term, [klass])[klass.pk]
                if blocking := [s for s in rows if s["state"] in BLOCKING]:
                    return Response({"subjects": blocking}, status=status.HTTP_400_BAD_REQUEST)
                raise ValidationError({"status": ["no_gradebook"]}) from refused
            if name == "semesterlockstep_report_cards_open":
                if others := held_by_other_classes(klass, term):
                    body = {"status": ["card_in_other_class"], "students": others}
                    return Response(body, status=status.HTTP_400_BAD_REQUEST)
            if name in REFUSALS:
                raise ValidationError({"status": [REFUSALS[name]]}) from refused
            raise
        return Response(entries(request, term, [klass])[0])


STEP_RESPONSES = {
    200: serializers.SemesterLockSerializer,
    400: serializers.SemesterRefusedSerializer,
}


class LockSemesterView(SemesterStepView):
    step = LOCK
    permission_classes = [HasMembership, Can("semester.lock", asked_class)]

    @extend_schema(request=serializers.LockSemesterSerializer, responses=STEP_RESPONSES)
    def post(self, request):
        return super().post(request)


class UnlockSemesterView(SemesterStepView):
    step = UNLOCK
    permission_classes = [HasMembership, Can("semester.unlock", asked_class)]

    @extend_schema(request=serializers.UnlockSemesterSerializer, responses=STEP_RESPONSES)
    def post(self, request):
        return super().post(request)
