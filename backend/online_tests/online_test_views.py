"""Online tests (docs/slices/3-slice-2.md): written from the bank, approved, published. One the
member may not read is a 404. The status moves only by a step (`OnlineTestStep`); the database holds
the moves and what fits, and answers by the name of the rule."""

from django.db.models import F, Max, OuterRef, Prefetch, Q, Subquery
from drf_spectacular.utils import extend_schema
from rest_framework import status
from rest_framework.exceptions import NotFound, PermissionDenied, ValidationError
from rest_framework.response import Response

from config.pagination import NewestFirst
from permissions.actor import Actor, TeachingPair
from permissions.engine import can, visible_pairs, visible_students, visible_subjects
from schools.models import Enrollment
from schools.views import database_rules

from . import serializers
from .attempts import CLOCK, corrections, end_overdue
from .bank import readable_questions
from .models import (
    Attempt,
    ItemMark,
    KeyCorrection,
    OnlineTest,
    OnlineTestClass,
    OnlineTestItem,
    OnlineTestStep,
    QuestionVersion,
    ScorePush,
    ScorePushRow,
)
from .results import best, releases, sittings_of
from .views import ActorView

Status = OnlineTest.Status
# What may be done in which status; `rights` says by whom.
STATES = {
    "edit": {Status.DRAFT, Status.APPROVED},
    "edit_classes": {Status.DRAFT, Status.APPROVED, Status.PUBLISHED},
    "submit": {Status.DRAFT},
    "take_back": {Status.SUBMITTED},
    "review": {Status.SUBMITTED},
    "publish": {Status.APPROVED},
    "withdraw": {Status.PUBLISHED},
    "close": {Status.PUBLISHED},
    "copy": set(Status),
}
REGULAR_STATES = {**STATES, "submit": set(), "publish": {Status.DRAFT}}
COPIED = (
    "title",
    "subject",
    "grade_number",
    "term",
    "kind",
    "instructions",
    "minutes",
    "attempts",
    "shuffle_questions",
    "shuffle_options",
)
ANSWERS = {
    200: serializers.OnlineTestDetailSerializer,
    400: serializers.OnlineTestRefusedSerializer,
}


def states(test, action):
    return (REGULAR_STATES if test.kind == OnlineTest.Kind.REGULAR else STATES)[action]


def readable_tests(actor):
    """Their own; the board's and a group leader's by the subject; and a test given to a class
    they teach its subject in."""
    taught = OnlineTestClass.objects.annotate(subject_id=F("test__subject_id")).filter(
        visible_pairs(actor, "tests.author", read=True)
    )
    return OnlineTest.objects.filter(
        Q(author=actor.membership)
        | Q(subject__in=visible_subjects(actor, "tests.author", read=True))
        | Q(pk__in=taught.values("test"))
    )


def listed(tests):
    """With what `OnlineTestSerializer` shows."""
    classes = OnlineTestClass.objects.select_related("school_class").order_by(
        "school_class__name", "pk"
    )
    return tests.select_related("subject", "term", "author__account").prefetch_related(
        Prefetch("onlinetestclass_set", queryset=classes, to_attr="classes")
    )


class OnlineTestPages(NewestFirst):
    ordering = "-id"
    page_size = 50


class OnlineTestView(ActorView):
    serializer_class = serializers.OnlineTestDetailSerializer

    def found(self, pk):
        test = listed(readable_tests(self.actor)).filter(pk=pk).first()
        if test is None:
            raise NotFound
        return test

    def rights(self, test):
        """{action: may the member do it, in the statuses that allow it}."""
        writes = can(self.actor, "question.author", test.subject)
        is_author = test.author_id == self.actor.membership.pk
        own = is_author and writes
        reviews = not is_author and can(self.actor, "tests.approve_periodic", test.subject)
        # The author no longer may: then the principal board, also when the author sits on it (no
        # group leader reaches the School).
        orphan = can(self.actor, "tests.approve_periodic", self.request.school) and not can(
            Actor(test.author), "question.author", test.subject
        )
        return {
            **dict.fromkeys(("edit", "edit_classes", "submit", "take_back", "publish"), own),
            "review": reviews,
            **dict.fromkeys(("withdraw", "close"), own or orphan),
            "copy": writes and test.subject.is_active,
        }

    def grades(self, test, klass):
        """May the member mark, release and push the class's attempts at the test?"""
        return can(self.actor, "tests.grade", TeachingPair(test.subject, klass))

    def answer(self, pk, status_code=status.HTTP_200_OK):
        test = self.found(pk)
        newest = QuestionVersion.objects.filter(
            question=OuterRef("question_version__question")
        ).order_by("-number")
        test.items = list(
            test.onlinetestitem_set.select_related("question_version")
            .annotate(newest_version=Subquery(newest.values("pk")[:1]))
            .order_by("position")
        )
        corrected = corrections([item.pk for item in test.items])
        for item in test.items:
            if found := corrected.get(item.pk):  # the key in force
                item.question_version.answer = found.answer
        if not can(self.actor, "question.view", test.subject):
            for item in test.items:
                item.question_version.answer = item.question_version.solution = None
        test.steps = test.onlineteststep_set.select_related("by__account").order_by("pk")
        test.can = {
            action: may and test.status in states(test, action)
            for action, may in self.rights(test).items()
        }
        if test.status == Status.PUBLISHED:  # once a student has started it is closed instead
            test.can["withdraw"] &= not Attempt.objects.filter(test=test).exists()
            test.can["close"] &= self.open_windows(test).exists()
        return Response(serializers.OnlineTestDetailSerializer(test).data, status=status_code)

    def allowed(self, pk, action):
        """The test, if the member may do that to it."""
        test = self.found(pk)
        if not self.rights(test)[action]:
            raise PermissionDenied
        return test

    @staticmethod
    def lock(test, action, expected=None):
        """Edits and steps of a test take turns: what is read from here on is what the other one
        committed. In a `database_rules` block."""
        test = OnlineTest.objects.select_for_update(no_key=True).get(pk=test.pk)
        if test.status not in states(test, action):
            raise ValidationError({"status": ["wrong_state"]})
        if expected is not None and expected != test.version:
            raise ValidationError({"expected": ["changed_meanwhile"]})
        return test

    @staticmethod
    def open_windows(test):
        return OnlineTestClass.objects.filter(test=test, opens_at__lt=CLOCK, closes_at__gt=CLOCK)

    def move(self, test, to_status, comment=""):
        OnlineTestStep.objects.create(
            school=self.request.school,
            test=test,
            to_status=to_status,
            by=self.request.membership,
            comment=comment,
        )

    def begin_edit(self, test):
        """Before a locked test's fields or questions change: an approval is lost, for what was
        approved is no more."""
        if test.status == Status.APPROVED:
            self.move(test, Status.DRAFT)
        self.new_version(test)

    @staticmethod
    def new_version(test):
        OnlineTest.objects.filter(pk=test.pk).update(version=F("version") + 1)


class OnlineTestsView(OnlineTestView):
    """GET: the online tests the member may read, newest first, 50 a page. POST: a new draft."""

    pagination_class = OnlineTestPages

    @extend_schema(
        operation_id="online_tests_tests_list",
        parameters=[serializers.OnlineTestQuerySerializer],
        responses=serializers.OnlineTestSerializer(many=True),
    )
    def get(self, request):
        if not OnlineTest.objects.filter(author=request.membership).exists():
            self.check_reach("question.view")
        given = self.given(serializers.OnlineTestQuerySerializer, request.query_params)
        tests = readable_tests(self.actor)
        if "class" in given:
            in_class = OnlineTestClass.objects.filter(school_class=given.pop("class"))
            tests = tests.filter(pk__in=in_class.values("test"))
        page = self.paginate_queryset(listed(tests.filter(**given)))
        return self.get_paginated_response(serializers.OnlineTestSerializer(page, many=True).data)

    @extend_schema(
        request=serializers.NewOnlineTestSerializer,
        responses={
            201: serializers.OnlineTestDetailSerializer,
            400: serializers.OnlineTestRefusedSerializer,
        },
    )
    def post(self, request):
        self.check_reach("question.author")
        data = self.given(serializers.NewOnlineTestSerializer, request.data)
        if not can(self.actor, "question.author", data["subject"]):
            raise PermissionDenied
        with database_rules():
            test = OnlineTest.objects.create(
                school=request.school, author=request.membership, **data
            )
        return self.answer(test.pk, status.HTTP_201_CREATED)


class ToApproveView(OnlineTestView):
    """The periodic tests that wait for this member to approve or return them, oldest first."""

    @extend_schema(responses=serializers.OnlineTestSerializer(many=True))
    def get(self, request):
        self.check_reach("tests.approve_periodic")
        tests = OnlineTest.objects.filter(
            status=Status.SUBMITTED,
            subject__in=visible_subjects(self.actor, "tests.approve_periodic"),
        ).exclude(author=request.membership)
        data = serializers.OnlineTestSerializer(listed(tests).order_by("pk"), many=True).data
        return Response(data)


class OneOnlineTestView(OnlineTestView):
    @extend_schema(operation_id="online_tests_tests_retrieve")
    def get(self, request, pk):
        return self.answer(pk)

    @extend_schema(request=serializers.EditOnlineTestSerializer, responses=ANSWERS)
    def patch(self, request, pk):
        """Change some fields of one's own test; an approved one is a draft again, unless nothing
        differs."""
        test = self.allowed(pk, "edit")
        expected = self.given(serializers.ExpectedSerializer, request.data)["expected"]
        body = serializers.EditOnlineTestSerializer(data=request.data, partial=True)
        body.is_valid(raise_exception=True)
        fields = {name: value for name, value in body.validated_data.items() if name != "expected"}
        if "subject" in fields and not can(self.actor, "question.author", fields["subject"]):
            raise PermissionDenied
        with database_rules():
            test = self.lock(test, "edit", expected)
            fields = {n: value for n, value in fields.items() if value != getattr(test, n)}
            if fields:
                self.begin_edit(test)
                OnlineTest.objects.filter(pk=test.pk).update(**fields)
        return self.answer(pk)


class ItemsView(OnlineTestView):
    """The questions of one's own test, in order: the whole list, all or nothing. An approved test
    is a draft again, unless the list is the one it has."""

    @extend_schema(request=serializers.ChooseQuestionsSerializer, responses=ANSWERS)
    def put(self, request, pk):
        test = self.allowed(pk, "edit")
        data = self.given(serializers.ChooseQuestionsSerializer, request.data)
        named = {item["question_version"] for item in data["items"]}
        readable = QuestionVersion.objects.filter(
            pk__in=named, question__in=readable_questions(self.actor)
        )
        if readable.count() != len(named):
            raise ValidationError({"items": ["question_not_found"]})
        chosen = [(item["question_version"], item["points"]) for item in data["items"]]
        with database_rules():
            test = self.lock(test, "edit", data["expected"])
            items = OnlineTestItem.objects.filter(test=test)
            if chosen != list(
                items.order_by("position").values_list("question_version_id", "points")
            ):
                self.begin_edit(test)
                items.delete()
                OnlineTestItem.objects.bulk_create(
                    OnlineTestItem(
                        school=request.school,
                        test=test,
                        position=position,
                        question_version_id=version,
                        points=points,
                    )
                    for position, (version, points) in enumerate(chosen, 1)
                )
        return self.answer(pk)


class ClassesView(OnlineTestView):
    """The classes of one's own test, each with its window: the whole list. Once the test is
    published only an end moves, later (the database refuses the rest: `onlinetest_frozen`)."""

    @extend_schema(request=serializers.ChooseClassesSerializer, responses=ANSWERS)
    def put(self, request, pk):
        test = self.allowed(pk, "edit_classes")
        data = self.given(serializers.ChooseClassesSerializer, request.data)
        given = {row["school_class"]: row for row in data["classes"]}
        if len(given) != len(data["classes"]):
            raise ValidationError({"classes": ["duplicate"]})
        with database_rules():
            test = self.lock(test, "edit_classes", data["expected"])
            self.new_version(test)
            for row in OnlineTestClass.objects.filter(test=test):
                wanted = given.get(row.school_class_id)
                if wanted is None or wanted["opens_at"] != row.opens_at:
                    row.delete()
                    continue
                del given[row.school_class_id]
                if wanted["closes_at"] != row.closes_at:
                    row.closes_at = wanted["closes_at"]
                    row.save(update_fields=["closes_at"])
            for row in given.values():
                OnlineTestClass.objects.create(
                    school=request.school,
                    test=test,
                    school_class_id=row["school_class"],
                    opens_at=row["opens_at"],
                    closes_at=row["closes_at"],
                )
        return self.answer(pk)


class StepView(OnlineTestView):
    """One step of a test (the subclasses): who may (403), the body, the status it starts from
    (`wrong_state`), then what the database asks of it."""

    action: str
    to_status: str
    body: type | None = None  # the serializer of the step's one field

    @extend_schema(request=None, responses=ANSWERS)
    def post(self, request, pk):
        test = self.allowed(pk, self.action)
        given = self.given(self.body, request.data) if self.body else {}
        comment = given.get("comment") or given.get("reason") or ""
        with database_rules():
            test = self.lock(test, self.action, given.get("expected"))
            self.move(test, self.to_status, comment)
        return self.answer(pk)


class SubmitView(StepView):
    action, to_status = "submit", Status.SUBMITTED


class TakeBackView(StepView):
    action, to_status = "take_back", Status.DRAFT


class PublishView(StepView):
    action, to_status, body = "publish", Status.PUBLISHED, serializers.ExpectedSerializer

    @extend_schema(request=serializers.ExpectedSerializer, responses=ANSWERS)
    def post(self, request, pk):
        return super().post(request, pk)


class ReturnView(StepView):
    action, to_status, body = "review", Status.DRAFT, serializers.ReturnTestSerializer

    @extend_schema(request=serializers.ReturnTestSerializer, responses=ANSWERS)
    def post(self, request, pk):
        return super().post(request, pk)


class ApproveView(StepView):
    action, to_status, body = "review", Status.APPROVED, serializers.ExpectedSerializer

    @extend_schema(request=serializers.ExpectedSerializer, responses=ANSWERS)
    def post(self, request, pk):
        return super().post(request, pk)


class WithdrawView(StepView):
    action, to_status, body = "withdraw", Status.WITHDRAWN, serializers.WithdrawTestSerializer

    @extend_schema(request=serializers.WithdrawTestSerializer, responses=ANSWERS)
    def post(self, request, pk):
        return super().post(request, pk)


class CloseView(OnlineTestView):
    """End the open window of one class now. Who is sitting the test there has the ten seconds of
    any deadline left to send what they typed (`onlinetestclass_cuts`)."""

    @extend_schema(request=serializers.CloseTestSerializer, responses=ANSWERS)
    def post(self, request, pk):
        test = self.allowed(pk, "close")
        data = self.given(serializers.CloseTestSerializer, request.data)
        with database_rules():
            test = self.lock(test, "close", data["expected"])
            window = self.open_windows(test).filter(school_class=data["school_class"])
            if not window.update(closes_at=CLOCK):
                raise ValidationError({"school_class": ["not_open"]})
            self.new_version(test)
        return self.answer(pk)


class TestAttemptsView(OnlineTestView):
    """Who sits the test: per class, its students of today and whoever sat it there and has left,
    with their attempts in whichever class. `grading`, for who marks the class (else null): the
    results, what waits for a mark, the release and the pushes into the gradebook."""

    @extend_schema(responses=serializers.ClassAttemptsSerializer(many=True))
    def get(self, request, pk):
        rows = self.rows(self.found(pk))
        return Response(serializers.ClassAttemptsSerializer(rows, many=True).data)

    def rows(self, test):
        attempts = Attempt.objects.filter(test=test)
        end_overdue(attempts)
        given = [row.school_class_id for row in test.classes]
        shown = {pk_: set() for pk_ in given}
        enrolled = Enrollment.objects.in_force(self.actor.on).filter(school_class__in=given)
        for klass, student in enrolled.values_list("school_class_id", "student_id"):
            shown[klass].add(student)
        taken = {}
        for attempt in attempts.order_by("number").defer("layout"):
            shown[attempt.school_class_id].add(attempt.student_id)
            taken.setdefault(attempt.student_id, []).append(attempt)
        students = visible_students(self.actor).filter(pk__in=set().union(*shown.values()))
        students = list(students.order_by("full_name", "pk").values_list("pk", "full_name"))
        marked = [row for row in test.classes if self.grades(test, row.school_class)]
        sittings = sittings_of(attempts) if marked else {}
        sat_by = {student: sat for (_, student), sat in sittings.items()}
        for row, grading in self.gradings(test, marked, sat_by):
            row.grading = grading
        for row in test.classes:
            row.students = [
                {
                    "student": student,
                    "student_name": name,
                    "state": sat[-1].status if sat else "not_started",
                    "attempts_used": len(sat),
                    "submitted_at": sat[-1].submitted_at if sat else None,
                    "grading": self.student_grading(sat_by.get(student, []))
                    if row in marked
                    else None,
                }
                for student, name in students
                if student in shown[row.school_class_id]
                for sat in [taken.get(student, [])]
            ]
        return test.classes

    @staticmethod
    def student_grading(sittings):
        counts = best(sittings)
        return {
            "result": counts and counts.result,
            "unmarked": sum(sitting.unmarked for sitting in sittings),
            "attempts": [
                {
                    "id": sitting.attempt.pk,
                    "number": sitting.attempt.number,
                    "submitted_at": sitting.attempt.submitted_at,
                    "result": sitting.result,
                    "unmarked": sitting.unmarked,
                }
                for sitting in sittings
            ],
        }

    @staticmethod
    def gradings(test, classes, sat_by):
        """(class, its release in force and its latest push into each column, with whose result
        is no longer the one that was pushed)."""
        if not classes:
            return
        given = releases([test.pk])
        marks = ItemMark.objects.filter(attempt__test=test).values_list("attempt__school_class")
        marked_at = dict(marks.annotate(latest=Max("at")))
        keyed_at = KeyCorrection.objects.filter(item__test=test).aggregate(at=Max("at"))["at"]
        pushes = ScorePush.objects.filter(test=test).select_related("column", "by__account")
        pushes = pushes.order_by("column", "-pk").distinct("column")
        pushed = {}
        held = ScorePushRow.objects.filter(push__test=test)
        held = held.order_by("push__column", "student", "-pk").distinct("push__column", "student")
        for column, student, result in held.values_list("push__column", "student", "result"):
            counts = best(sat_by.get(student, []))
            if counts is None or counts.result != result:
                pushed.setdefault(column, []).append(student)
        pushes = list(pushes)
        for row in classes:
            release = given.get((test.pk, row.school_class_id))
            yield (
                row,
                {
                    "release": release
                    and {
                        "at": release.at,
                        "by_name": release.by.account.display_name,
                        "show_answers": release.show_answers,
                        "changed_after": any(
                            at and at > release.at
                            for at in (marked_at.get(row.school_class_id), keyed_at)
                        ),
                    },
                    "pushes": [
                        {
                            "column": push.column_id,
                            "kind": push.column.kind,
                            "index": push.column.index,
                            "at": push.at,
                            "by_name": push.by.account.display_name,
                            "changed": pushed.get(push.column_id, []),
                        }
                        for push in pushes
                        if push.school_class_id == row.school_class_id
                    ],
                },
            )


class CopyTestView(OnlineTestView):
    """A test as a new draft of the member's own, with its questions and without its classes. Its
    subject is an active one (the database: `onlinetest_subject_is_active`)."""

    @extend_schema(request=None, responses={201: serializers.OnlineTestDetailSerializer})
    def post(self, request, pk):
        source = self.allowed(pk, "copy")
        with database_rules():
            test = OnlineTest.objects.create(
                school=request.school,
                author=request.membership,
                **{name: getattr(source, name) for name in COPIED},
            )
            OnlineTestItem.objects.bulk_create(
                OnlineTestItem(
                    school=request.school,
                    test=test,
                    position=item.position,
                    question_version_id=item.question_version_id,
                    points=item.points,
                )
                for item in source.onlinetestitem_set.order_by("position")
            )
        return self.answer(test.pk, status.HTTP_201_CREATED)
