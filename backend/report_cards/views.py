"""Report cards (docs/slices/1b-slice-6.md, Part A; 2-slice-4.md): the principal board makes a
class's cards once the year is locked and revokes a wrong one; the class's homeroom teacher reads
them. The database holds every rule (migrations 0001 to 0008); no view writes `status`. Signing:
`signing_views.py`."""

from django.contrib.postgres.expressions import ArraySubquery
from django.db.models import OuterRef
from django.shortcuts import get_object_or_404
from django.utils import timezone
from drf_spectacular.utils import OpenApiParameter, PolymorphicProxySerializer, extend_schema
from rest_framework.exceptions import ValidationError
from rest_framework.generics import GenericAPIView
from rest_framework.response import Response

from accounts.permissions import HasMembership
from grades.conduct_views import AskedMixin, asked_class, check_class, year_terms
from grades.models import semester_is_locked
from grades.results_views import is_primary
from permissions.actor import Actor
from permissions.drf import Can
from permissions.engine import can
from schools.locks import hold_students
from schools.models import Enrollment, SchoolClass, SchoolYear, Term
from schools.views import database_rules

from . import serializers
from .models import CardEvent, CardSignature, ReportCard
from .snapshot import class_snapshots, primary_snapshots, sha256


def check_form(klass):
    """Whether the class's cards have the Primary form; a class of neither form is refused."""
    primary = is_primary(klass)
    if not primary:
        check_class(klass)
    return primary


def year_is_locked(klass, terms):
    return bool(terms) and semester_is_locked(klass.school_id, klass.pk, terms[-1].pk)


def term_over(terms):
    """The last day of the year's last term has come (the School's day)."""
    return bool(terms) and timezone.localdate() >= terms[-1].ends_on


def cards_shown():
    """The cards as `CardSerializer` shows them, with the ids of the subjects signed."""
    signed = CardSignature.objects.filter(card=OuterRef("pk"), subject__isnull=False)
    return ReportCard.objects.select_related("student", "school_class").annotate(
        signed_subjects=ArraySubquery(signed.values("subject_id"))
    )


def class_cards(request, klass, terms):
    """What `ClassCardsSerializer` shows, in a fixed number of queries."""
    manages = can(Actor.of(request), "report_card.manage", klass)
    locked = year_is_locked(klass, terms)
    return {
        "class_name": klass.name,
        "locked": locked,
        "can": [*(["make"] if locked and term_over(terms) else []), "revoke", "download_xml"]
        if manages
        else [],
        "cards": cards_shown()
        .filter(school_class=klass)
        .order_by("student__full_name", "student_id", "id"),
    }


class ReportCardsView(AskedMixin, GenericAPIView):
    """The cards of a class."""

    permission_classes = [HasMembership, Can("report_card.view", asked_class)]
    serializer_class = serializers.ClassCardsSerializer
    query = serializers.AskedClassSerializer

    @extend_schema(
        operation_id="setup_report_cards_list",
        parameters=[OpenApiParameter("school_class", int, required=True)],
        responses=serializers.ClassCardsSerializer,
    )
    def get(self, request):
        klass = self.asked(request)["school_class"]
        check_form(klass)
        data = class_cards(request, klass, year_terms(klass.school_year_id))
        return Response(serializers.ClassCardsSerializer(data).data)


class MakeReportCardsView(AskedMixin, GenericAPIView):
    """A card for each student in the class at the year's end whose year is final and who has none;
    the others with a year that is not final, or with a card of another class, are returned with the
    reason. A Primary class whose awards were not all looked at gets none yet
    (`undecided_awards`)."""

    permission_classes = [HasMembership, Can("report_card.manage", asked_class)]
    serializer_class = serializers.MadeCardsSerializer
    body = serializers.MakeCardsSerializer

    @extend_schema(
        request=serializers.MakeCardsSerializer,
        responses={
            200: PolymorphicProxySerializer(
                component_name="AnyMadeCards",
                serializers=[
                    serializers.MadeCardsSerializer,
                    serializers.PrimaryMadeCardsSerializer,
                ],
                resource_type_field_name=None,
            ),
            400: serializers.CardRefusedSerializer,
        },
    )
    def post(self, request):
        given = self.asked(request)
        klass = given["school_class"]
        primary = check_form(klass)
        students = Enrollment.objects.filter(school_class=klass).values_list(
            "student_id", flat=True
        )
        classes = Enrollment.objects.filter(
            school_year=klass.school_year_id, student_id__in=students
        ).values("school_class_id")
        with database_rules():
            # The locks of the trigger, in its order. The year first: closing it takes it FOR
            # UPDATE and then ends the enrollments a card holds.
            list(
                SchoolYear.objects.raw(
                    "SELECT * FROM schools_schoolyear WHERE id = %s FOR KEY SHARE",
                    [klass.school_year_id],
                )
            )
            # Every class a value may come from: makes, lock steps, conduct exceptions and
            # attendance take turns, and what is read next is what they committed.
            list(
                SchoolClass.objects.select_for_update(no_key=True)
                .filter(pk__in=classes)
                .order_by("id")
            )
            hold_students(students)  # before a card says what an import may be changing
            terms = list(
                Term.objects.raw(
                    "SELECT * FROM schools_term WHERE school_year_id = %s"
                    " ORDER BY starts_on, id FOR SHARE",
                    [klass.school_year_id],
                )
            )
            if terms and not term_over(terms):
                raise ValidationError({"status": ["term_running"]})
            if not year_is_locked(klass, terms):
                raise ValidationError({"status": ["semester_open"]})
            cards = ReportCard.objects.filter(
                school_year=klass.school_year_id, student_id__in=students
            ).order_by("id")
            revoked, done, elsewhere = {}, set(), {}
            for pk, student, status, class_id, class_name in cards.values_list(
                "id", "student_id", "status", "school_class_id", "school_class__name"
            ):
                if status == ReportCard.Status.REVOKED:
                    revoked[student] = pk  # the latest wins
                elif class_id == klass.pk:
                    done.add(student)
                else:  # a class change dated back after the card was made
                    elsewhere[student] = class_name
            undecided = []
            if primary:
                snapshots, not_made, undecided = primary_snapshots(
                    request, klass, terms, done, elsewhere
                )
                # One the request does not name (a card revoked since it was asked) asks again.
                if {row["id"] for row in undecided} <= set(given.get("awards_checked", [])):
                    undecided = []
            else:
                snapshots, not_made = class_snapshots(request, klass, terms, done, elsewhere)
            ReportCard.objects.bulk_create(
                ReportCard(
                    school=request.school,
                    student_id=student,
                    school_year_id=klass.school_year_id,
                    school_class=klass,
                    snapshot=snapshot,
                    snapshot_sha256=sha256(snapshot),
                    made_by=request.membership,
                    replaces_id=revoked.get(student),
                )
                for student, snapshot in snapshots.items()
                if not undecided
            )
        data = {**class_cards(request, klass, terms), "not_made": not_made}
        if primary:
            data["undecided_awards"] = undecided
            return Response(serializers.PrimaryMadeCardsSerializer(data).data)
        return Response(serializers.MadeCardsSerializer(data).data)


def card_class(request, view):
    return view.card().school_class


class CardMixin:
    def card(self):
        if not hasattr(self, "found"):
            self.found = get_object_or_404(cards_shown(), pk=self.kwargs["pk"])
        return self.found


class ReportCardView(CardMixin, GenericAPIView):
    """One card as it was made. Every read is an event in its log, which only the principal board
    is shown."""

    permission_classes = [HasMembership, Can("report_card.view", card_class)]
    serializer_class = serializers.CardDetailSerializer

    @extend_schema(responses=serializers.CardDetailSerializer)
    def get(self, request, pk):
        card = self.card()
        CardEvent.objects.create(
            school=request.school, card=card, kind=CardEvent.Kind.VIEWED, by=request.membership
        )
        card.signatures = (
            CardSignature.objects.filter(card=card).select_related("subject").order_by("id")
        )
        if can(Actor.of(request), "report_card.manage", card.school_class):
            card.events = (
                CardEvent.objects.filter(card=card).select_related("by__account").order_by("id")
            )
        return Response(serializers.CardDetailSerializer(card).data)


class RevokeReportCardView(CardMixin, GenericAPIView):
    """The card stays readable; the next make gives the student a new one that `replaces` it."""

    permission_classes = [HasMembership, Can("report_card.manage", card_class)]
    serializer_class = serializers.CardSerializer

    @extend_schema(
        request=serializers.RevokeCardSerializer,
        responses={200: serializers.CardSerializer, 400: serializers.CardRefusedSerializer},
    )
    def post(self, request, pk):
        body = serializers.RevokeCardSerializer(data=request.data)
        body.is_valid(raise_exception=True)
        card = self.card()
        with database_rules():
            SchoolClass.objects.select_for_update(no_key=True).get(pk=card.school_class_id)
            card.refresh_from_db(fields=["status"])
            if card.status == ReportCard.Status.REVOKED:
                raise ValidationError({"status": ["wrong_state"]})
            CardEvent.objects.create(
                school=request.school,
                card=card,
                kind=CardEvent.Kind.REVOKED,
                by=request.membership,
                reason=body.validated_data["reason"],
            )
        card.refresh_from_db(fields=["status"])
        return Response(serializers.CardSerializer(card).data)
