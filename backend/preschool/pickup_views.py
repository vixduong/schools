"""Children going home (docs/slices/6-slice-5.md), for the teachers of a Preschool class and the
principal board: who may collect each child, the hand-over, the list on a Guardian's word, and the
bars. Whether somebody may is the database's to say (migration 0004): a view asks it before it
writes, so that no refused statement carries a name into the database's log."""

from uuid import uuid4

from django.core.files.base import ContentFile
from django.db import connection
from django.db.models import BooleanField, Exists, Func, OuterRef, Q
from django.http import FileResponse
from django.shortcuts import get_object_or_404
from django.utils import timezone
from drf_spectacular.types import OpenApiTypes
from drf_spectacular.utils import extend_schema
from rest_framework import status
from rest_framework.exceptions import NotFound, PermissionDenied, ValidationError
from rest_framework.generics import GenericAPIView
from rest_framework.response import Response

from accounts.permissions import HasMembership
from audit import log as audit
from config.uploads import BoundedUploadMixin
from content.images import EXTENSIONS, MAX_IMAGE_BYTES, RefusedImage, re_encode
from grades.serializers import MAX_DOCUMENT_BYTES
from grades.views import document_type
from online_tests.bank import folded
from permissions.actor import Actor
from permissions.drf import Can
from permissions.engine import can
from permissions.matrix import Scope
from schools.models import Enrollment, GuardianLink, Student
from schools.views import database_rules

from . import pickup_serializers as serializers
from .models import Collector, DayAttendance, DayPermission, HandOver, PickupBar
from .views import ClassDayView, ask_first, class_in_url

# What a stored file is sent as, by the extension we gave it.
CONTENT_TYPES = {ext: kind for kind, ext in EXTENSIONS.items()} | {"pdf": "application/pdf"}


def ask(function, *args):
    with connection.cursor() as cursor:
        cursor.execute(f"SELECT {function}({', '.join(['%s'] * len(args))})", args)
        return cursor.fetchone()[0]


def says(function, member):
    """A function of migration 0004 about each row's child and the `member` it names."""
    return Func("school_id", member, "student_id", function=function, output_field=BooleanField())


def links_today():
    today = timezone.localdate()
    return GuardianLink.objects.filter(
        Q(valid_to__isnull=True) | Q(valid_to__gte=today), valid_from__lte=today
    )


def on_the_list():
    """Those on the lists, with what the serializers show of them."""
    of_adder = {"student": OuterRef("student"), "membership": OuterRef("added_by")}
    return (
        Collector.objects.filter(ended_on=None)
        .annotate(
            ask_the_school=Q(says("pickup_is_barred", "added_by_id"))
            | Q(says("pickup_names_barred", "phone")),
            by_a_guardian=Exists(links_today().filter(**of_adder)),
            was_linked=Exists(GuardianLink.objects.filter(**of_adder)),
        )
        .select_related("added_by__account")
        .order_by("name", "id")
    )


def permissions_given():
    """The permissions nobody withdrew, with what the serializers show of them."""
    return (
        DayPermission.objects.filter(withdrawn_at=None)
        .annotate(
            ask_the_school=~Q(says("pickup_guardian_may", "given_by_id"))
            | Q(says("pickup_names_barred", "phone")),
            used=Func(
                "school_id", "id", function="pickup_permission_used", output_field=BooleanField()
            ),
        )
        .select_related("given_by__account")
        .order_by("on", "id")
    )


def hand_overs():
    return HandOver.objects.select_related(
        "guardian__account", "collector", "permission", "by__account"
    )


def private_file(file, name):
    """A stored file for this request alone, never by an address of its own."""
    extension = file.name.rsplit(".", 1)[-1]
    response = FileResponse(
        file.open("rb"), filename=f"{name}.{extension}", content_type=CONTENT_TYPES[extension]
    )
    response["X-Content-Type-Options"] = "nosniff"
    response["Content-Security-Policy"] = "sandbox"
    response["Cache-Control"] = "no-store"
    return response


def add_collector(request, child, given):
    """A new row of the child's list by the member; the serializers' `on_the_list` row of it."""
    photo = given.pop("photo", None)
    row = Collector(school=request.school, student=child, added_by=request.membership, **given)
    if photo is not None:
        if photo.size > MAX_IMAGE_BYTES:
            raise ValidationError({"photo": ["too_large"]})
        try:
            picture = re_encode(photo)
        except RefusedImage as error:
            raise ValidationError({"photo": [error.code]}) from error
        extension = EXTENSIONS[picture.content_type]
        name = f"{request.school.pk}/collectors/{uuid4().hex}.{extension}"
        row.photo.save(name, ContentFile(picture.content), save=False)
    try:
        with database_rules():
            adder = request.membership.pk
            ask_first("collector_refusal", child.school_id, child.pk, adder, row.from_on)
            if on_the_list().filter(student=child, phone=row.phone).exists():
                raise ValidationError({"constraint": ["collector_once_on_the_list"]})
            row.save()
    except Exception:
        if row.photo:
            row.photo.delete(save=False)  # no row points at the file
        raise
    return on_the_list().get(pk=row.pk)


def end_collector(request, rows, pk):
    """Takes somebody off the list, at once. Whoever is off it already stays so."""
    with database_rules():
        row = get_object_or_404(rows.select_for_update(no_key=True), pk=pk)
        if row.ended_on is None:
            Collector.objects.filter(pk=pk).update(
                ended_on=timezone.localdate(), ended_by=request.membership
            )
    return Response(status=status.HTTP_204_NO_CONTENT)


class PickupView(ClassDayView):
    """A Preschool class going home: GET each child in the class that day with their hand-over and,
    today, everyone who may collect them; POST a hand-over, today, of a child who is present, or
    takes back one recorded by mistake."""

    permission_classes = [HasMembership, Can("pickup.record", class_in_url, read=True)]
    serializer_class = serializers.HandOverInputSerializer

    @extend_schema(
        responses={
            200: serializers.PickupSheetSerializer,
            400: serializers.HandOverRefusedSerializer,
        }
    )
    def get(self, request, pk, on):
        klass, on = self.day()
        is_today = on == timezone.localdate()
        in_class = Enrollment.objects.in_force(on).filter(school_class=klass).values("student")
        students = Student.objects.filter(pk__in=in_class).order_by("full_name", "id")
        children = {
            pk: {
                "id": pk,
                "name": name,
                "status": None,
                "hand_over": None,
                "taken_back": None,
                "bars": [],
                "guardians": [],
                "collectors": [],
                "permissions": [],
            }
            for pk, name in students.values_list("id", "full_name")
        }
        of_them = {"student__in": list(children)}
        for mark in DayAttendance.objects.filter(on=on, **of_them):
            children[mark.student_id]["status"] = mark.status
        for row in hand_overs().filter(on=on, **of_them).order_by("id"):
            # The last corrects the others.
            last = (row, None) if row.was_handed_over else (None, row)
            children[row.student_id]["hand_over"], children[row.student_id]["taken_back"] = last
        if is_today:
            lists = {
                "bars": PickupBar.objects.filter(ended_on=None).order_by("from_on", "id"),
                "guardians": links_today()
                .annotate(allowed=says("pickup_guardian_may", "membership_id"))
                .select_related("membership__account")
                .order_by("membership__account__display_name", "id"),
                "collectors": on_the_list(),
                "permissions": permissions_given().filter(on=on, used=False, ask_the_school=False),
            }
            for key, rows in lists.items():
                for row in rows.filter(**of_them):
                    children[row.student_id][key].append(row)
            self.warn_of_names(children, of_them)
            audit.record("pickup.view", klass, {"on": on})
        body = {
            "school_class": klass.pk,
            "class_name": klass.name,
            "on": on,
            "is_today": is_today,
            "can_record": is_today and can(Actor.of(request), "pickup.record", klass),
            "children": children.values(),
        }
        return Response(serializers.PickupSheetSerializer(body).data)

    def warn_of_names(self, children, of_them):
        """Marks who is named like somebody the School bars from collecting that child. A barred
        Guardian without a link today is put with the others: they may come all the same."""
        barred = {pk: [folded(bar.who) for bar in child["bars"]] for pk, child in children.items()}
        links = (
            GuardianLink.objects.annotate(barred=says("pickup_is_barred", "membership_id"))
            .filter(barred=True, **of_them)
            .select_related("membership__account")
            .order_by("student_id", "membership_id", "-valid_from")
            .distinct("student_id", "membership_id")
        )
        for link in links:
            barred[link.student_id].append(folded(link.membership.account.display_name))
            guardians = children[link.student_id]["guardians"]
            if link.membership_id not in {one.membership_id for one in guardians}:
                link.allowed = False
                guardians.append(link)
        for pk, child in children.items():

            def is_barreds(name, words=barred[pk]):
                return any(folded(name) in who for who in words)

            for person in child["collectors"] + child["permissions"]:
                person.same_name_as_barred = is_barreds(person.name)
            for link in child["guardians"]:
                name = link.membership.account.display_name
                link.same_name_as_barred = link.allowed and is_barreds(name)

    @extend_schema(
        responses={
            201: serializers.HandOverSerializer,
            400: serializers.HandOverRefusedSerializer,
        }
    )
    def post(self, request, pk, on):
        klass, on = self.day()
        body = self.get_serializer(data=request.data)
        body.is_valid(raise_exception=True)
        given = body.validated_data
        student = given["student"]
        in_class = Enrollment.objects.in_force().filter(school_class=klass, student=student)
        if not in_class.exists():
            raise ValidationError({"student": ["not_in_class"]})
        handed_over = given.pop("was_handed_over")
        named = [given[key] for key in ("guardian", "collector", "permission", "corrects")]
        with database_rules():
            ask_first("handover_refusal", request.school.pk, student, on, *named, handed_over)
            row = HandOver.objects.create(
                school=request.school,
                on=on,
                time=timezone.localtime().time(),  # the trigger's clock takes its place
                by=request.membership,
                was_handed_over=handed_over,
                **{f"{key}_id": value for key, value in given.items()},
            )
        created = hand_overs().get(pk=row.pk)
        return Response(
            serializers.HandOverSerializer(created).data, status=status.HTTP_201_CREATED
        )


class StudentMixin:
    def get_student(self):
        if not hasattr(self, "student"):
            self.student = get_object_or_404(Student, pk=self.kwargs["pk"])
        return self.student


def may_manage_by_class(request, child):
    """As a homeroom teacher of the child's class. A Guardian does it in the portal."""
    if not can(Actor.of(request), "pickup.manage", child, scope=Scope.HOMEROOM_CLASS):
        raise PermissionDenied


class StaffCollectorsView(BoundedUploadMixin, StudentMixin, GenericAPIView):
    """A homeroom teacher puts somebody on a child's list on a Guardian's word, from tomorrow on."""

    permission_classes = [HasMembership]
    serializer_class = serializers.CollectorInputSerializer
    upload_field = "photo"
    max_upload_bytes = MAX_IMAGE_BYTES

    @extend_schema(
        request={"multipart/form-data": serializers.CollectorInputSerializer},
        responses={201: serializers.CollectorSerializer, 400: serializers.PickupRefusedSerializer},
    )
    def post(self, request, pk):
        child = self.get_student()
        may_manage_by_class(request, child)
        body = self.get_serializer(data=request.data)
        body.is_valid(raise_exception=True)
        row = add_collector(request, child, body.validated_data)
        return Response(serializers.CollectorSerializer(row).data, status=status.HTTP_201_CREATED)


class StaffEndCollectorView(GenericAPIView):
    permission_classes = [HasMembership]
    serializer_class = None

    @extend_schema(request=None, responses={204: None})
    def post(self, request, pk):
        found = get_object_or_404(Collector.objects.select_related("student"), pk=pk)
        may_manage_by_class(request, found.student)
        return end_collector(request, Collector.objects.all(), pk)


class StaffCollectorPhotoView(GenericAPIView):
    """The photo of somebody on the list, for the teachers of the child's class and the principal
    board."""

    permission_classes = [
        HasMembership,
        Can("pickup.record", lambda request, view: view.get_collector().student, read=True),
    ]
    serializer_class = None

    def get_collector(self):
        rows = Collector.objects.select_related("student").filter(ended_on=None).exclude(photo="")
        return get_object_or_404(rows, pk=self.kwargs["pk"])

    @extend_schema(responses={(200, "image/*"): OpenApiTypes.BINARY})
    def get(self, request, pk):
        return private_file(self.get_collector().photo, f"collector-{pk}")


class PickupBarsView(BoundedUploadMixin, StudentMixin, GenericAPIView):
    """The principal board bars somebody from collecting a child."""

    permission_classes = [
        HasMembership,
        Can("pickup.bar", lambda request, view: view.get_student()),
    ]
    serializer_class = serializers.PickupBarInputSerializer
    upload_field = "document"
    max_upload_bytes = MAX_DOCUMENT_BYTES

    @extend_schema(
        request={"multipart/form-data": serializers.PickupBarInputSerializer},
        responses={201: serializers.PickupBarSerializer, 400: serializers.PickupRefusedSerializer},
    )
    def post(self, request, pk):
        child = self.get_student()
        body = self.get_serializer(data=request.data)
        body.is_valid(raise_exception=True)
        given = body.validated_data
        document = given.pop("document", None)
        bar = PickupBar(school=request.school, student=child, **given)
        if document is not None:
            if document.size > MAX_DOCUMENT_BYTES:
                raise ValidationError({"document": ["too_large"]})
            kind = document_type(document)
            if kind is None or kind[1] not in CONTENT_TYPES:
                raise ValidationError({"document": ["unsupported_type"]})
            name = f"{request.school.pk}/pickup-bars/{uuid4().hex}.{kind[1]}"
            bar.document.save(name, document, save=False)
        try:
            with database_rules():
                ask_first("pickup_bar_refusal", child.school_id, child.pk, bar.guardian_id)
                bar.save()
        except Exception:
            if bar.document:
                bar.document.delete(save=False)  # no row points at the file
            raise
        return Response(serializers.PickupBarSerializer(bar).data, status=status.HTTP_201_CREATED)


class PickupBarMixin:
    def get_bar(self):
        return get_object_or_404(PickupBar.objects.select_related("student"), pk=self.kwargs["pk"])


class EndPickupBarView(PickupBarMixin, GenericAPIView):
    """Ends a bar, at once. One already ended stays so."""

    permission_classes = [
        HasMembership,
        Can("pickup.bar", lambda request, view: view.get_bar().student),
    ]
    serializer_class = None

    @extend_schema(request=None, responses={204: None})
    def post(self, request, pk):
        with database_rules():
            bar = PickupBar.objects.select_for_update(no_key=True).get(pk=pk)
            if bar.ended_on is None:
                PickupBar.objects.filter(pk=pk).update(ended_on=timezone.localdate())
        return Response(status=status.HTTP_204_NO_CONTENT)


class PickupBarDocumentView(PickupBarMixin, GenericAPIView):
    """The document behind a bar, for who reads the bars of the child's class; each read is
    logged."""

    permission_classes = [
        HasMembership,
        Can("pickup.bar", lambda request, view: view.get_bar().student, read=True),
    ]
    serializer_class = None

    @extend_schema(responses={(200, "application/octet-stream"): OpenApiTypes.BINARY})
    def get(self, request, pk):
        bar = self.get_bar()
        if not bar.document:
            raise NotFound
        audit.record("pickup_bar.document", bar)
        return private_file(bar.document, f"pickup-bar-{pk}")
