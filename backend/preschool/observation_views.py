"""What the teachers observe of a Preschool child (docs/slices/6-slice-4.md): notes, stages, their
assessments and the release of a stage to the Guardians. No score, level or average anywhere."""

from hashlib import sha256

from django.db.models import Exists, OuterRef, Q
from django.shortcuts import get_object_or_404
from django.utils import timezone
from drf_spectacular.utils import OpenApiParameter, extend_schema
from rest_framework import status
from rest_framework.exceptions import PermissionDenied, ValidationError
from rest_framework.fields import DateField
from rest_framework.generics import GenericAPIView
from rest_framework.permissions import SAFE_METHODS
from rest_framework.response import Response

from accounts.permissions import HasMembership
from audit import log as audit
from permissions.actor import Actor
from permissions.drf import Can
from permissions.engine import can, visible_students
from permissions.matrix import Scope
from schools.models import AssessmentProfileVersion, Enrollment, Level, Student
from schools.views import database_rules

from . import observation_serializers as serializers
from .health_views import reaches
from .observation_models import (
    Domain,
    Observation,
    PreschoolSetting,
    Stage,
    StageAssessment,
    StageRelease,
)
from .views import ClassDayView, ask_first, class_in_url, is_open, lock_child, lock_day


def uses_marks():
    return PreschoolSetting.objects.filter(uses_marks=True).exists()


def as_seen(assessments):
    """One value for the texts and marks of a stage, another once any is written or changed."""
    rows = sorted((row.pk, row.at.isoformat()) for row in assessments)
    return sha256(repr(rows).encode()).hexdigest()


def in_domain_order(assessments):
    return sorted(assessments, key=lambda row: Domain.values.index(row.domain))


class PreschoolSettingView(GenericAPIView):
    """Whether the School's stage assessments have marks. Turned off, those given stay, unseen."""

    permission_classes = [HasMembership, Can("observation.set_marks")]
    serializer_class = serializers.PreschoolSettingSerializer

    def get(self, request):
        return Response({"uses_marks": uses_marks()})

    def put(self, request):
        body = self.get_serializer(data=request.data)
        body.is_valid(raise_exception=True)
        with database_rules():
            PreschoolSetting.objects.update_or_create(
                school=request.school, defaults=body.validated_data
            )
        return Response(body.data)


# --- notes ---------------------------------------------------------------------------------------


def period(request, required=False):
    """A filter of the days of `?from=&to=`."""
    days, errors = {}, {}
    for name, lookup in (("from", "on__gte"), ("to", "on__lte")):
        raw = request.query_params.get(name)
        if raw is None:
            if required:
                errors[name] = ["required"]
            continue
        try:
            days[lookup] = DateField().run_validation(raw)
        except ValidationError as error:
            errors[name] = error.detail
    if errors:
        raise ValidationError(errors)
    return days


def period_parameters(required=False):
    return [
        OpenApiParameter("from", str, required=required, description="First day (YYYY-MM-DD)"),
        OpenApiParameter("to", str, required=required, description="Last day"),
    ]


class NotesMixin:
    """Notes as the member reads them, the latest first."""

    def notes(self, request, found):
        found = list(found.select_related("student", "by__account").order_by("-on", "-id"))
        writes = visible_students(Actor.of(request), "observation.write")
        writable = set(writes.filter(observation__in=found).values_list("pk", flat=True))
        for note in found:
            note.can_edit = (
                note.by_id == request.membership.pk
                and is_open(note.on)
                and note.student_id in writable
            )
        return found


class StudentObservationsView(NotesMixin, GenericAPIView):
    """The notes of a child, and a new one, of today or one of the 7 days before. As the health
    record, those of a child who moved up are not for the teachers of another Level."""

    permission_classes = [HasMembership]
    serializer_class = serializers.ObservationSerializer

    def get_student(self):
        child = get_object_or_404(Student, pk=self.kwargs["pk"])
        reading = self.request.method in SAFE_METHODS
        if not reaches(self.request, "observation.write", child, read=reading):
            raise PermissionDenied
        return child

    @extend_schema(
        parameters=period_parameters(),
        responses={
            200: serializers.ObservationSerializer(many=True),
            400: serializers.ObservationQueryRefusedSerializer,
        },
    )
    def get(self, request, pk):
        found = Observation.objects.filter(student=self.get_student(), **period(request))
        return Response(self.get_serializer(self.notes(request, found), many=True).data)

    @extend_schema(
        responses={
            201: serializers.ObservationSerializer,
            400: serializers.ObservationRefusedSerializer,
        }
    )
    def post(self, request, pk):
        child = self.get_student()
        body = self.get_serializer(data=request.data)
        body.is_valid(raise_exception=True)
        note = body.validated_data
        with database_rules():
            lock_child(child, note["on"])
            ask_first("observation_refusal", child.school_id, pk, note["on"], note["domains"])
            created = Observation.objects.create(
                school=request.school, student=child, by=request.membership, **note
            )
        [shown] = self.notes(request, Observation.objects.filter(pk=created.pk))
        return Response(self.get_serializer(shown).data, status=status.HTTP_201_CREATED)


class ObservationView(NotesMixin, GenericAPIView):
    """Changes a note: its writer alone, until 7 days after its day."""

    permission_classes = [HasMembership]
    serializer_class = serializers.ObservationWordsSerializer

    def get_note(self):
        return get_object_or_404(
            Observation.objects.select_related("student"), pk=self.kwargs["pk"]
        )

    @extend_schema(
        responses={
            200: serializers.ObservationSerializer,
            400: serializers.ObservationRefusedSerializer,
        }
    )
    def put(self, request, pk):
        note = self.get_note()
        writer = note.by_id == request.membership.pk
        if not (writer and reaches(request, "observation.write", note.student)):
            raise PermissionDenied
        body = self.get_serializer(data=request.data)
        body.is_valid(raise_exception=True)
        words, found = body.validated_data, Observation.objects.filter(pk=pk)
        with database_rules():
            lock_child(note.student, note.on)
            ask_first(
                "observation_refusal", note.school_id, note.student_id, note.on, words["domains"]
            )
            found.update(**words, at=timezone.now())
        [shown] = self.notes(request, found)
        return Response(serializers.ObservationSerializer(shown).data)


class ClassView(ClassDayView):
    """Base of the views of a Preschool class's observations."""

    def preschool_class(self):
        klass = self.get_class()
        if klass.grade.level.kind != Level.Kind.PRESCHOOL:
            raise ValidationError({"school_class": ["not_preschool"]})
        return klass


class ClassObservationsView(NotesMixin, ClassView):
    """What was noted in the class in a period, of the children who are still the member's to
    read: one who has left the class since is another's, or nobody's but the board's."""

    permission_classes = [HasMembership, Can("observation.write", class_in_url, read=True)]
    serializer_class = serializers.ObservationSerializer

    @extend_schema(
        parameters=period_parameters(required=True),
        responses={
            200: serializers.ObservationSerializer(many=True),
            400: serializers.ObservationQueryRefusedSerializer,
        },
    )
    def get(self, request, pk):
        klass = self.preschool_class()
        in_class = Enrollment.objects.filter(
            Q(valid_to__isnull=True) | Q(valid_to__gte=OuterRef("on")),
            school_class=klass,
            student=OuterRef("student"),
            valid_from__lte=OuterRef("on"),
        )
        actor = Actor.of(request)
        reached = visible_students(actor, "observation.write", read=True)
        if not can(actor, "observation.write", klass, read=True, scope=Scope.SCHOOL):
            in_preschool = Enrollment.objects.in_force().filter(
                school_class__grade__level__kind=Level.Kind.PRESCHOOL
            )
            reached = reached.filter(pk__in=in_preschool.values("student"))
        found = Observation.objects.filter(
            Exists(in_class), student__in=reached, **period(request, required=True)
        )
        return Response(self.get_serializer(self.notes(request, found), many=True).data)


# --- stages --------------------------------------------------------------------------------------


def with_last_release(stages):
    stages = list(stages)
    rows = (
        StageRelease.objects.filter(stage__in=stages)
        .order_by("stage_id", "-id")
        .distinct("stage_id")
        .select_related("by__account")
    )
    last = {row.stage_id: row for row in rows}
    for stage in stages:
        stage.last_release = last.get(stage.pk)
    return stages


def is_released(stage):
    """With `with_last_release`."""
    last = stage.last_release
    return last is not None and last.action == StageRelease.Action.RELEASE


class ClassStagesView(ClassView):
    """The stages of a class, the latest first, and a new one."""

    permission_classes = [HasMembership, Can("observation.write", class_in_url, read=True)]
    serializer_class = serializers.StageSerializer

    @extend_schema(
        responses={
            200: serializers.StageSerializer(many=True),
            400: serializers.StageRefusedSerializer,
        }
    )
    def get(self, request, pk):
        stages = Stage.objects.filter(school_class=self.preschool_class())
        shown = with_last_release(stages.order_by("-from_on", "-id"))
        return Response(self.get_serializer(shown, many=True).data)

    @extend_schema(
        responses={201: serializers.StageSerializer, 400: serializers.StageRefusedSerializer}
    )
    def post(self, request, pk):
        klass = self.preschool_class()
        body = self.get_serializer(data=request.data)
        body.is_valid(raise_exception=True)
        with database_rules():
            lock_day(klass, [])  # two at once would wait for each other's days
            stage = Stage.objects.create(
                school=request.school, school_class=klass, **body.validated_data
            )
        stage.last_release = None
        return Response(self.get_serializer(stage).data, status=status.HTTP_201_CREATED)


class StageView(GenericAPIView):
    """Base of the views of one stage; each answers its sheet."""

    permission_classes = [
        HasMembership,
        Can("observation.write", lambda request, view: view.get_stage().school_class, read=True),
    ]

    def get_stage(self):
        stages = Stage.objects.select_related(
            "school_class__school_year", "school_class__grade__level"
        )
        return get_object_or_404(stages, pk=self.kwargs["pk"])

    def locked_stage(self, students=()):
        """The stage once it is the only one of its class being written: its days may have changed,
        or it is gone."""
        lock_day(self.get_stage().school_class, list(students))
        return self.get_stage()

    def sheet(self, request):
        [stage] = with_last_release([self.get_stage()])
        klass, today = stage.school_class, timezone.localdate()
        written = StageAssessment.objects.filter(stage=stage)
        in_stage = Enrollment.objects.filter(
            Q(valid_to__isnull=True) | Q(valid_to__gte=stage.from_on),
            school_class=klass,
            valid_from__lte=min(stage.to_on, today),
        )
        if stage.from_on > today:
            in_stage = in_stage.none()
        at_end = Enrollment.objects.in_force(stage.to_on).filter(
            school_class=klass, student=OuterRef("pk")
        )
        children = Student.objects.filter(
            Q(pk__in=in_stage.values("student")) | Q(pk__in=written.values("student"))
        )
        marks, by_child = uses_marks(), {}
        rows = in_domain_order(written.select_related("by__account"))
        stage.texts = as_seen(rows)
        for row in rows:
            row.mark = row.mark if marks else None
            by_child.setdefault(row.student_id, []).append(row)
        may = can(Actor.of(request), "observation.write", klass)
        stage.can_write = may and not is_released(stage)
        stage.uses_marks = marks
        stage.domains = AssessmentProfileVersion.observation_for(klass).rules["domains"]
        stage.children = [
            {
                "id": child.pk,
                "name": child.full_name,
                "in_class_at_end": child.in_class_at_end,
                "assessments": by_child.get(child.pk, []),
            }
            for child in children.annotate(in_class_at_end=Exists(at_end)).order_by(
                "full_name", "id"
            )
        ]
        return Response(serializers.StageSheetSerializer(stage).data)


class ChangeStageView(StageView):
    """Changes the name and the days of a stage, or removes it, while nobody has written in it and
    it was never released."""

    serializer_class = serializers.ChangeStageSerializer

    @extend_schema(
        responses={200: serializers.StageSheetSerializer, 400: serializers.StageRefusedSerializer}
    )
    def put(self, request, pk):
        body = self.get_serializer(data=request.data)
        body.is_valid(raise_exception=True)
        with database_rules():
            stage = self.locked_stage()
            ask_first("stage_change_refusal", stage.school_id, pk)
            Stage.objects.filter(pk=pk).update(**body.validated_data)
            if stage.name != body.validated_data["name"]:  # which the row's own log hides
                audit.record("stage.rename", stage)
        return self.sheet(request)

    @extend_schema(responses={204: None, 400: serializers.StageRefusedSerializer})
    def delete(self, request, pk):
        with database_rules():
            stage = self.locked_stage()
            ask_first("stage_change_refusal", stage.school_id, pk)
            stage.delete()
        return Response(status=status.HTTP_204_NO_CONTENT)


class StageAssessmentsView(StageView):
    """GET the sheet of a stage; PUT some domains of one child, all or nothing, while the stage is
    not released. Nothing a colleague wrote meanwhile is written over."""

    serializer_class = serializers.SaveAssessmentsSerializer

    @extend_schema(responses=serializers.StageSheetSerializer)
    def get(self, request, pk):
        return self.sheet(request)

    @extend_schema(
        responses={
            200: serializers.StageSheetSerializer,
            400: serializers.AssessmentsRefusedSerializer,
        }
    )
    def put(self, request, pk):
        body = self.get_serializer(data=request.data)
        body.is_valid(raise_exception=True)
        student, given = body.validated_data["student"], body.validated_data["assessments"]
        with database_rules():
            stage = self.locked_stage([student])
            # Before anything is compared: the answer would tell a mark that is not shown.
            if not uses_marks() and any("mark" in entry for entry in given):
                raise ValidationError({"constraint": ["stageassessment_marks_are_used"]})
            of_child = StageAssessment.objects.filter(stage=stage, student=student)
            rows = {row.domain: row for row in of_child}
            changed, stale = [], []
            for entry in given:
                domain = entry["domain"]
                row = rows.get(domain) or StageAssessment(
                    school=request.school, stage=stage, student_id=student, domain=domain, at=None
                )
                text, mark = entry.get("text", row.text), entry.get("mark", row.mark)
                if (row.text, row.mark) == (text, mark):
                    continue
                ask_first(
                    "stage_assessment_refusal",
                    stage.school_id,
                    stage.pk,
                    student,
                    domain,
                    row.mark != mark,
                )
                if row.at != entry["expected"]:
                    stale.append({"domain": domain, "code": "changed_meanwhile"})
                row.text, row.mark = text, mark
                changed.append(row)
            if stale:  # not a ValidationError, which would make lists of the texts
                return Response({"assessments": stale}, status=status.HTTP_400_BAD_REQUEST)
            for row in changed:
                row.by, row.at = request.membership, timezone.now()
                row.save(update_fields=["text", "mark", "by", "at"] if row.pk else None)
        return self.sheet(request)


def gaps(stage):
    """Who was in the class on the stage's last day and lacks a text, and in which domains."""
    profile = AssessmentProfileVersion.observation_for(stage.school_class)
    domains = [domain["code"] for domain in profile.rules["domains"]]
    children = Student.objects.filter(
        pk__in=Enrollment.objects.in_force(stage.to_on)
        .filter(school_class=stage.school_class)
        .values("student")
    ).order_by("full_name", "id")
    written = set(
        StageAssessment.objects.filter(stage=stage)
        .exclude(text="")
        .values_list("student_id", "domain")
    )
    found = [
        {"student": child.pk, "domains": [d for d in domains if (child.pk, d) not in written]}
        for child in children
    ]
    return [child for child in found if child["domains"]]


def each_gap(found):
    return {(child["student"], domain) for child in found for domain in child["domains"]}


class ReleaseStageView(StageView):
    """Shows the stage to the Guardians, from its last day, as the teacher saw it: not when it was
    released, withdrawn, written in or given marks since, nor when others lack a text now. When a
    child of that day lacks one, only `with_gaps`. A stage already released is returned as it is."""

    serializer_class = serializers.ReleaseStageSerializer

    @extend_schema(
        responses={
            200: serializers.StageSheetSerializer,
            400: serializers.StageReleaseRefusedSerializer,
        }
    )
    def post(self, request, pk):
        body = self.get_serializer(data=request.data)
        body.is_valid(raise_exception=True)
        seen = body.validated_data
        with database_rules():
            stage = self.locked_stage()  # what is being written is in, or is refused
            with_last_release([stage])
            if seen["last_release"] != (stage.last_release and stage.last_release.pk):
                raise ValidationError({"last_release": ["changed_meanwhile"]})
            if seen["uses_marks"] != uses_marks():
                raise ValidationError({"uses_marks": ["changed_meanwhile"]})
            if seen["texts"] != as_seen(StageAssessment.objects.filter(stage=stage)):
                raise ValidationError({"texts": ["changed_meanwhile"]})
            if not is_released(stage):
                if stage.to_on > timezone.localdate():
                    raise ValidationError({"constraint": ["stagerelease_from_its_last_day"]})
                lacking = gaps(stage)
                if each_gap(seen["seen_gaps"]) != each_gap(lacking):
                    raise ValidationError({"seen_gaps": ["changed_meanwhile"]})
                if lacking and not seen["with_gaps"]:
                    return Response({"gaps": lacking}, status=status.HTTP_400_BAD_REQUEST)
                release = StageRelease.objects.create(
                    school=request.school,
                    stage=stage,
                    action=StageRelease.Action.RELEASE,
                    by=request.membership,
                )
                release.refresh_from_db(fields=["with_marks"])  # the trigger's, under its lock
                if release.with_marks != seen["uses_marks"]:
                    raise ValidationError({"uses_marks": ["changed_meanwhile"]})
        return self.sheet(request)


class WithdrawStageView(StageView):
    """Takes a released stage back from the Guardians, with a reason they do not read, so that it
    can be changed: the release the teacher saw, not a later one. A stage that is not released is
    returned as it is."""

    serializer_class = serializers.WithdrawStageSerializer

    @extend_schema(
        responses={
            200: serializers.StageSheetSerializer,
            400: serializers.WithdrawRefusedSerializer,
        }
    )
    def post(self, request, pk):
        body = self.get_serializer(data=request.data)
        body.is_valid(raise_exception=True)
        with database_rules():
            stage = self.locked_stage()
            with_last_release([stage])
            if is_released(stage):
                if body.validated_data["last_release"] != stage.last_release.pk:
                    raise ValidationError({"last_release": ["changed_meanwhile"]})
                StageRelease.objects.create(
                    school=request.school,
                    stage=stage,
                    action=StageRelease.Action.WITHDRAW,
                    by=request.membership,
                    reason=body.validated_data["reason"],
                )
        return self.sheet(request)
