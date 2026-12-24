"""The question bank (docs/slices/3-slice-1.md). A question is reached through the engine's
`question.view` and `question.author` on its subject; one the member may not read is a 404."""

from django.db.models import Max
from django.utils import timezone
from drf_spectacular.utils import extend_schema
from rest_framework import status
from rest_framework.exceptions import NotFound, PermissionDenied, ValidationError
from rest_framework.generics import GenericAPIView
from rest_framework.response import Response

from accounts.permissions import HasMembership
from config.pagination import NewestFirst
from content.parsers import ContentJSONParser
from permissions.actor import Actor
from permissions.engine import can, visible_subjects
from schools.views import database_rules

from . import serializers
from .bank import folded, latest_versions, readable_questions, write_version
from .models import Question, QuestionVersion

FILTERS = {
    "subject": "question__subject",
    "grade": "question__grade_number",
    "chapter": "chapter",
    "kind": "kind",
    "difficulty": "difficulty",
}
SAVED = {201: serializers.QuestionSerializer, 400: serializers.QuestionRefusedSerializer}


class QuestionPages(NewestFirst):
    ordering = "-question_id"
    page_size = 50


class ActorView(GenericAPIView):  # what the views of questions and of online tests share
    permission_classes = [HasMembership]
    parser_classes = [ContentJSONParser]

    @property
    def actor(self):
        return Actor.of(self.request)

    def check_reach(self, action):
        if not visible_subjects(self.actor, action).exists():
            raise PermissionDenied

    def given(self, serializer, data):
        found = serializer(data=data)
        found.is_valid(raise_exception=True)
        return found.validated_data


class BankView(ActorView):
    serializer_class = serializers.QuestionSerializer

    def found(self, pk, number=None):
        """A version of the question, the latest one by default, with what the member may do."""
        readable = readable_questions(self.actor).filter(pk=pk)
        versions = (
            latest_versions(readable)
            if number is None
            else QuestionVersion.objects.filter(question__in=readable, number=number)
        )
        version = versions.select_related("question__subject", "question__author__account").first()
        if version is None:
            raise NotFound
        version.latest = version.question.questionversion_set.aggregate(n=Max("number"))["n"]
        version.can = {
            "edit": self.may_edit(version.question),
            "copy": visible_subjects(self.actor, "question.author").exists(),
        }
        return version

    def may_edit(self, question):
        return question.author_id == self.actor.membership.pk and can(
            self.actor, "question.author", question.subject
        )

    def own(self, pk):
        """The question, if the member may change it."""
        question = self.found(pk).question
        if not self.may_edit(question):
            raise PermissionDenied
        return question

    def answer(self, pk, number=None, status_code=status.HTTP_200_OK):
        data = serializers.QuestionSerializer(self.found(pk, number)).data
        return Response(data, status=status_code)

    def add(self, data, copied_from=None):
        """A new question of the member's, in a subject they write for."""
        if not can(self.actor, "question.author", data["subject"]):
            raise PermissionDenied
        with database_rules():
            question = Question.objects.create(
                school=self.request.school,
                subject=data["subject"],
                grade_number=data["grade_number"],
                author=self.request.membership,
                copied_from=copied_from,
            )
            write_version(self.actor, question, 1, data)
        return self.answer(question.pk, status_code=status.HTTP_201_CREATED)


class QuestionsView(BankView):
    """GET: the questions the member may read, newest first, 50 a page, without their answers.
    POST: write one."""

    pagination_class = QuestionPages

    @extend_schema(
        operation_id="online_tests_questions_list",
        parameters=[serializers.QuestionQuerySerializer],
        responses=serializers.QuestionItemSerializer(many=True),
    )
    def get(self, request):
        self.check_reach("question.view")
        given = self.given(serializers.QuestionQuerySerializer, request.query_params)
        versions = latest_versions(readable_questions(self.actor)).filter(
            question__archived_at__isnull=not given.get("archived", False),
            **{column: given[name] for name, column in FILTERS.items() if name in given},
        )
        if "q" in given:
            versions = versions.filter(search_text__contains=folded(given["q"]))
        if given.get("mine"):
            versions = versions.filter(question__author=request.membership)
        versions = versions.select_related("question__subject", "question__author__account")
        versions = versions.defer("answer", "solution", "search_text")
        page = self.paginate_queryset(versions)
        data = serializers.QuestionItemSerializer(page, many=True).data
        return self.get_paginated_response(data)

    @extend_schema(request=serializers.NewQuestionSerializer, responses=SAVED)
    def post(self, request):
        self.check_reach("question.author")
        return self.add(self.given(serializers.NewQuestionSerializer, request.data))


class QuestionView(BankView):
    """A question with its answer and solution: the latest version, or `?version=`."""

    @extend_schema(
        operation_id="online_tests_questions_retrieve",
        parameters=[serializers.VersionQuerySerializer],
        responses=serializers.QuestionSerializer,
    )
    def get(self, request, pk):
        given = self.given(serializers.VersionQuerySerializer, request.query_params)
        return self.answer(pk, given.get("version"))


class VersionsView(BankView):
    """The author saves a new version."""

    @extend_schema(request=serializers.NewVersionSerializer, responses=SAVED)
    def post(self, request, pk):
        question = self.own(pk)
        data = self.given(serializers.NewVersionSerializer, request.data)
        with database_rules():
            # Saves of a question take turns: the number read next is what the other committed.
            Question.objects.select_for_update(no_key=True).get(pk=question.pk)
            latest = question.questionversion_set.aggregate(n=Max("number"))["n"]
            if data["expected"] != latest:
                raise ValidationError({"expected": ["changed_meanwhile"]})
            write_version(self.actor, question, latest + 1, data)
        return self.answer(pk, status_code=status.HTTP_201_CREATED)


class ArchiveView(BankView):
    """The author takes a question out of the list; whoever could read it still can."""

    @extend_schema(request=None, responses=serializers.QuestionSerializer)
    def post(self, request, pk):
        Question.objects.filter(pk=self.own(pk).pk, archived_at__isnull=True).update(
            archived_at=timezone.now()
        )
        return self.answer(pk)


class RestoreView(BankView):
    @extend_schema(request=None, responses=serializers.QuestionSerializer)
    def post(self, request, pk):
        Question.objects.filter(pk=self.own(pk).pk).update(archived_at=None)
        return self.answer(pk)


class CopyView(BankView):
    """The latest version as a new question of the member's own, in a subject they write for."""

    @extend_schema(request=serializers.CopySerializer, responses=SAVED)
    def post(self, request, pk):
        source = self.found(pk)
        self.check_reach("question.author")
        given = self.given(serializers.CopySerializer, request.data)
        fields = ("kind", "chapter", "difficulty", "content", "options", "answer", "solution")
        copied = {name: getattr(source, name) for name in fields}
        return self.add({**copied, **given}, copied_from=source)


class ChaptersView(BankView):
    """The chapters named in the bank, to suggest while writing and to filter by."""

    @extend_schema(
        parameters=[serializers.ChapterQuerySerializer],
        responses=serializers.ChaptersSerializer,
    )
    def get(self, request):
        self.check_reach("question.view")
        given = self.given(serializers.ChapterQuerySerializer, request.query_params)
        versions = latest_versions(readable_questions(self.actor)).filter(
            question__archived_at__isnull=True,
            **{FILTERS[name]: value for name, value in given.items()},
        )
        chapters = (
            versions.exclude(chapter="").order_by("chapter").values_list("chapter", flat=True)
        )
        return Response({"chapters": list(chapters.distinct())})


class SubjectsView(BankView):
    """The subjects whose questions the member may read, by name, to filter by and to write for."""

    @extend_schema(responses=serializers.BankSubjectSerializer(many=True))
    def get(self, request):
        self.check_reach("question.view")
        subjects = list(visible_subjects(self.actor, "question.view").order_by("name", "pk"))
        for subject in subjects:
            subject.can_author = subject.is_active and can(self.actor, "question.author", subject)
        return Response(serializers.BankSubjectSerializer(subjects, many=True).data)
