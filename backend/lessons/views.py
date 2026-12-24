"""Lessons (docs/slices/4-slice-1.md): written by a teacher of the subject, given to classes, read
by their students. One the member may not read is a 404. Writing asks the engine's `question.author`
on the subject, as the bank and the online tests do; reading asks `lessons.view`, and a version in
the group library (docs/slices/4-slice-3.md) `question.view`."""

from django.db.models import Max
from django.utils import timezone
from drf_spectacular.utils import extend_schema
from rest_framework import status
from rest_framework.exceptions import NotFound, PermissionDenied, ValidationError
from rest_framework.response import Response

from config.pagination import NewestFirst
from online_tests.bank import folded
from online_tests.serializers import ChapterQuerySerializer, ChaptersSerializer
from online_tests.views import ActorView
from permissions.actor import Actor
from permissions.engine import can, visible_subjects
from schools.views import database_rules

from . import serializers
from .library import (
    latest_versions,
    library_shares,
    newest_publications,
    readable_lessons,
    shown_publications,
    write_version,
)
from .models import Lesson, LessonPublication, LessonShare

FILTERS = {"subject": "lesson__subject", "grade": "lesson__grade_number", "chapter": "chapter"}
SAVED = {201: serializers.LessonSerializer, 400: serializers.LessonRefusedSerializer}
GIVEN = {
    200: serializers.LessonPublicationSerializer(many=True),
    400: serializers.LessonPublicationRefusedSerializer,
}


class LessonPages(NewestFirst):
    ordering = "-lesson_id"
    page_size = 50


class LibraryPages(LessonPages):
    ordering = "-id"  # of the share: the one shared last is first


class LessonBaseView(ActorView):
    serializer_class = serializers.LessonSerializer

    def found(self, pk):
        lesson = readable_lessons(self.actor).select_related("subject", "author").filter(pk=pk)
        lesson = lesson.first()
        if lesson is None:
            raise NotFound
        return lesson

    def shared(self, pk):
        """The share of a lesson in the member's library."""
        shares = library_shares(self.actor).filter(lesson=pk)
        share = shares.select_related("version", "lesson__subject", "lesson__author__account")
        share = share.first()
        if share is None:
            raise NotFound
        return share

    def may_edit(self, lesson):
        return lesson.author_id == self.actor.membership.pk and can(
            self.actor, "question.author", lesson.subject
        )

    def may_withdraw(self, lesson):
        """The author; once they no longer may, the principal board (no group leader reaches the
        School)."""
        return self.may_edit(lesson) or (
            can(self.actor, "lessons.view", self.request.school)
            and not can(Actor(lesson.author), "question.author", lesson.subject)
        )

    def own(self, pk):
        """The lesson, if the member may change it."""
        lesson = self.found(pk)
        if not self.may_edit(lesson):
            raise PermissionDenied
        return lesson

    @staticmethod
    def lock(lesson):
        """Saves, publications and withdrawals of a lesson take turns: what is read from here on is
        what the other one committed. In a `database_rules` block."""
        Lesson.objects.select_for_update(no_key=True).get(pk=lesson.pk)

    def answer(self, pk, number=None, status_code=status.HTTP_200_OK):
        """A version of the lesson, the latest one by default, with what the member may do."""
        lesson = self.found(pk)
        versions = lesson.lessonversion_set
        latest = versions.aggregate(n=Max("number"))["n"]
        version = (
            versions.select_related("lesson__subject", "lesson__author__account")
            .filter(number=latest if number is None else number)
            .first()
        )
        if version is None:
            raise NotFound
        version.latest = latest
        shares = lesson.lessonshare_set.filter(ended_at__isnull=True)
        version.shared_version = shares.values_list("version__number", flat=True).first()
        mine = lesson.author_id == self.actor.membership.pk
        copies = Lesson.objects.filter(copied_from__lesson=lesson).exclude(author=lesson.author_id)
        version.copies = copies.count() if mine else None
        version.can = {"edit": self.may_edit(lesson), "withdraw": self.may_withdraw(lesson)}
        return Response(serializers.LessonSerializer(version).data, status=status_code)

    def add(self, data, copied_from=None):
        """A new lesson of the member's, in a subject they write for."""
        if not can(self.actor, "question.author", data["subject"]):
            raise PermissionDenied
        with database_rules():
            lesson = Lesson.objects.create(
                school=self.request.school,
                subject=data["subject"],
                grade_number=data["grade_number"],
                author=self.request.membership,
                copied_from=copied_from,
            )
            write_version(self.actor, lesson, 1, data)
        return self.answer(lesson.pk, status_code=status.HTTP_201_CREATED)

    def publications(self, lesson):
        rows = newest_publications().filter(lesson=lesson).select_related("school_class", "version")
        rows = rows.defer("version__content", "version__search_text")
        rows = rows.order_by("school_class__name", "pk")
        return Response(serializers.LessonPublicationSerializer(rows, many=True).data)


class LessonsView(LessonBaseView):
    """GET: the lessons the member may read, newest first, 50 a page, without their content. POST:
    write one."""

    pagination_class = LessonPages

    @extend_schema(
        operation_id="lessons_list",
        parameters=[serializers.LessonQuerySerializer],
        responses=serializers.LessonItemSerializer(many=True),
    )
    def get(self, request):
        lessons = readable_lessons(self.actor)
        if not (
            visible_subjects(self.actor, "lessons.view").exists()
            or visible_subjects(self.actor, "question.author").exists()
            or lessons.exists()
        ):
            raise PermissionDenied
        given = self.given(serializers.LessonQuerySerializer, request.query_params)
        versions = latest_versions(lessons).filter(
            lesson__archived_at__isnull=not given.get("archived", False),
            **{column: given[name] for name, column in FILTERS.items() if name in given},
        )
        if "q" in given:
            versions = versions.filter(search_text__contains=folded(given["q"]))
        versions = versions.select_related("lesson__subject", "lesson__author__account")
        page = self.paginate_queryset(versions.defer("content", "search_text"))
        data = serializers.LessonItemSerializer(page, many=True).data
        return self.get_paginated_response(data)

    @extend_schema(
        operation_id="lessons_create", request=serializers.NewLessonSerializer, responses=SAVED
    )
    def post(self, request):
        self.check_reach("question.author")
        return self.add(self.given(serializers.NewLessonSerializer, request.data))


class LessonView(LessonBaseView):
    """A lesson: the latest version, or `?version=`."""

    @extend_schema(
        operation_id="lessons_retrieve",
        parameters=[serializers.LessonVersionQuerySerializer],
        responses=serializers.LessonSerializer,
    )
    def get(self, request, pk):
        given = self.given(serializers.LessonVersionQuerySerializer, request.query_params)
        return self.answer(pk, given.get("version"))


class LessonVersionsView(LessonBaseView):
    """The author saves a new version; no class reads it until it is published."""

    @extend_schema(request=serializers.NewLessonVersionSerializer, responses=SAVED)
    def post(self, request, pk):
        lesson = self.own(pk)
        data = self.given(serializers.NewLessonVersionSerializer, request.data)
        with database_rules():
            self.lock(lesson)
            latest = lesson.lessonversion_set.aggregate(n=Max("number"))["n"]
            if data["expected"] != latest:
                raise ValidationError({"expected": ["changed_meanwhile"]})
            write_version(self.actor, lesson, latest + 1, data)
        return self.answer(pk, status_code=status.HTTP_201_CREATED)


class ArchiveLessonView(LessonBaseView):
    """The author takes a lesson out of the staff's list; the classes it is given to keep it until
    it is withdrawn."""

    @extend_schema(request=None, responses=serializers.LessonSerializer)
    def post(self, request, pk):
        Lesson.objects.filter(pk=self.own(pk).pk, archived_at__isnull=True).update(
            archived_at=timezone.now()
        )
        return self.answer(pk)


class RestoreLessonView(LessonBaseView):
    @extend_schema(request=None, responses=serializers.LessonSerializer)
    def post(self, request, pk):
        Lesson.objects.filter(pk=self.own(pk).pk).update(archived_at=None)
        return self.answer(pk)


class LessonPublicationsView(LessonBaseView):
    """What each class was given last."""

    @extend_schema(responses=serializers.LessonPublicationSerializer(many=True))
    def get(self, request, pk):
        return self.publications(self.found(pk))


class PublishLessonView(LessonBaseView):
    """The author gives a version to classes, all or none, from a day on. That they fit and that the
    author teaches there is the database's to say (`lessonpublication_rules`)."""

    @extend_schema(request=serializers.PublishLessonSerializer, responses=GIVEN)
    def post(self, request, pk):
        lesson = self.own(pk)
        data = self.given(serializers.PublishLessonSerializer, request.data)
        version = lesson.lessonversion_set.filter(number=data["version"]).values_list("pk").first()
        if version is None:
            raise ValidationError({"version": ["not_found"]})
        with database_rules():
            self.lock(lesson)  # before a row is numbered: the newest is the one that came last
            for klass in sorted(set(data["classes"])):
                LessonPublication.objects.create(
                    school=request.school,
                    lesson=lesson,
                    version_id=version[0],
                    school_class_id=klass,
                    visible_from=data.get("visible_from", self.actor.on),
                    by=request.membership,
                )
        return self.publications(lesson)


class WithdrawLessonView(LessonBaseView):
    """Take a lesson back from classes that have it, all or none."""

    @extend_schema(request=serializers.LessonClassesSerializer, responses=GIVEN)
    def post(self, request, pk):
        lesson = self.found(pk)
        if not self.may_withdraw(lesson):
            raise PermissionDenied
        classes = set(self.given(serializers.LessonClassesSerializer, request.data)["classes"])
        with database_rules():
            self.lock(lesson)
            rows = newest_publications().filter(
                lesson=lesson, school_class__in=classes, withdrawn_at__isnull=True
            )
            in_force = list(rows.values_list("pk", flat=True))
            if len(in_force) != len(classes):
                raise ValidationError({"classes": ["not_published"]})
            LessonPublication.objects.filter(pk__in=in_force).update(
                withdrawn_at=timezone.now(), withdrawn_by=request.membership
            )
        return self.publications(lesson)


# --- the group library ----------------------------------------------------------------------------


class LibraryView(LessonBaseView):
    """The lessons shared with the readers of the question bank, the one shared last first, 50 a
    page, without their content."""

    serializer_class = serializers.LibraryItemSerializer
    pagination_class = LibraryPages

    @extend_schema(
        operation_id="lessons_library_list",
        parameters=[serializers.LibraryQuerySerializer],
        responses=serializers.LibraryItemSerializer(many=True),
    )
    def get(self, request):
        self.check_reach("question.view")
        given = self.given(serializers.LibraryQuerySerializer, request.query_params)
        columns = {**FILTERS, "chapter": "version__chapter"}
        shares = library_shares(self.actor).filter(
            **{column: given[name] for name, column in columns.items() if name in given}
        )
        if "q" in given:
            shares = shares.filter(version__search_text__contains=folded(given["q"]))
        shares = shares.select_related("version", "lesson__subject", "lesson__author__account")
        page = self.paginate_queryset(shares.defer("version__content", "version__search_text"))
        data = serializers.LibraryItemSerializer(page, many=True).data
        return self.get_paginated_response(data)


class LibraryChaptersView(LessonBaseView):
    """The chapters named in the library, to filter it by."""

    serializer_class = ChaptersSerializer

    @extend_schema(parameters=[ChapterQuerySerializer], responses=ChaptersSerializer)
    def get(self, request):
        self.check_reach("question.view")
        given = self.given(ChapterQuerySerializer, request.query_params)
        shares = library_shares(self.actor).filter(
            **{FILTERS[name]: value for name, value in given.items()}
        )
        chapters = shares.exclude(version__chapter="").order_by("version__chapter")
        return Response(
            {"chapters": list(chapters.values_list("version__chapter", flat=True).distinct())}
        )


class LibraryLessonView(LessonBaseView):
    """A lesson in the version its author shares."""

    serializer_class = serializers.LibraryLessonSerializer

    @extend_schema(
        operation_id="lessons_library_retrieve", responses=serializers.LibraryLessonSerializer
    )
    def get(self, request, pk):
        return Response(serializers.LibraryLessonSerializer(self.shared(pk)).data)


class ShareLessonView(LessonBaseView):
    """The author shows colleagues a version, in place of the one shared before."""

    @extend_schema(
        request=serializers.ShareLessonSerializer,
        responses={200: serializers.LessonSerializer, 400: serializers.ShareRefusedSerializer},
    )
    def post(self, request, pk):
        lesson = self.own(pk)
        number = self.given(serializers.ShareLessonSerializer, request.data)["version"]
        version = lesson.lessonversion_set.filter(number=number).values_list("pk", flat=True)
        if not version:
            raise ValidationError({"version": ["not_found"]})
        with database_rules():
            self.lock(lesson)
            in_force = lesson.lessonshare_set.filter(ended_at__isnull=True)
            if not in_force.filter(version=version[0]).exists():
                in_force.update(ended_at=timezone.now())
                LessonShare.objects.create(
                    school=request.school,
                    lesson=lesson,
                    version_id=version[0],
                    by=request.membership,
                )
        return self.answer(pk)


class UnshareLessonView(LessonBaseView):
    """The author ends the sharing, also once they no longer teach the subject. A copy that was made
    stays."""

    @extend_schema(request=None, responses=serializers.LessonSerializer)
    def post(self, request, pk):
        lesson = self.found(pk)
        if lesson.author_id != request.membership.pk:
            raise PermissionDenied
        with database_rules():
            self.lock(lesson)
            lesson.lessonshare_set.filter(ended_at__isnull=True).update(ended_at=timezone.now())
        return self.answer(pk)


class CopyLessonView(LessonBaseView):
    """The shared version as a new lesson of the member's own, in a subject they write for."""

    @extend_schema(
        request=serializers.CopyLessonSerializer,
        responses={201: serializers.LessonSerializer, 400: serializers.CopyRefusedSerializer},
    )
    def post(self, request, pk):
        lesson = self.shared(pk).lesson
        self.check_reach("question.author")
        given = self.given(serializers.CopyLessonSerializer, request.data)
        with database_rules():
            self.lock(lesson)
            version = self.shared(pk).version  # again: ended or moved on while this one waited
            copied = {name: getattr(version, name) for name in ("title", "chapter", "content")}
            return self.add({**copied, **given}, copied_from=version)


# --- the student ----------------------------------------------------------------------------------


class MyLessonsBaseView(ActorView):
    """Only a student has a class here: for staff and Guardians there is no such page."""

    serializer_class = serializers.MyLessonSerializer

    def initial(self, request, *args, **kwargs):
        super().initial(request, *args, **kwargs)
        if not self.actor.latest_classes:
            raise PermissionDenied

    def shown(self):
        rows = shown_publications(self.actor).select_related("lesson__subject", "version")
        return rows.defer("version__search_text")


class MyLessonsView(MyLessonsBaseView):
    """The lessons the student's class is given, the latest day first, without their content."""

    @extend_schema(
        operation_id="my_lessons_list",
        parameters=[serializers.MyLessonQuerySerializer],
        responses=serializers.MyLessonItemSerializer(many=True),
    )
    def get(self, request):
        given = self.given(serializers.MyLessonQuerySerializer, request.query_params)
        rows = self.shown().defer("version__content", "version__search_text")
        if "subject" in given:
            rows = rows.filter(lesson__subject=given["subject"])
        rows = rows.order_by("-visible_from", "-pk")
        return Response(serializers.MyLessonItemSerializer(rows, many=True).data)


class MyLessonView(MyLessonsBaseView):
    """A lesson in the version the student's class is given."""

    @extend_schema(operation_id="my_lessons_retrieve", responses=serializers.MyLessonSerializer)
    def get(self, request, pk):
        publication = self.shown().filter(lesson=pk).first()
        if publication is None:
            raise NotFound
        return Response(serializers.MyLessonSerializer(publication).data)
