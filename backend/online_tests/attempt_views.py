"""A student sits an online test (docs/slices/3-slice-3.md): the engine's `tests.take`. What they
are given lists every field by name, and never the key, a solution, what was right or whose question
it is. Someone else's attempt is a 404."""

from django.db.models import Exists, OuterRef, Q
from drf_spectacular.utils import extend_schema
from rest_framework import status
from rest_framework.exceptions import NotFound, PermissionDenied, ValidationError
from rest_framework.response import Response

from content.checks import InvalidDocument, check_characters
from schools.views import database_rules

from . import serializers
from .attempts import (
    CLOCK,
    asked_items,
    drawn_layout,
    end,
    end_overdue,
    hold_for_start,
    latest_answers,
    overdue,
    own_attempts,
    takes_tests,
    unanswered,
)
from .models import (
    Attempt,
    AttemptAnswer,
    OnlineTest,
    OnlineTestClass,
    OnlineTestItem,
    QuestionVersion,
)
from .results import latest_marks, released_attempts, released_results
from .views import ActorView

RUNNING = Attempt.Status.RUNNING
LONGEST = {QuestionVersion.Kind.SHORT_ANSWER: 200, QuestionVersion.Kind.WRITTEN: 20_000}


def fits(version, answer) -> bool:
    """`answer` has the shape of the question's kind (`AttemptAnswer`). The trigger
    `attemptanswer_rules` holds the same."""
    if answer is None:
        return True
    ids = [option["id"] for option in version.options]
    if version.kind == QuestionVersion.Kind.SINGLE_CHOICE:
        return answer in ids
    if version.kind == QuestionVersion.Kind.TRUE_FALSE:
        return isinstance(answer, dict) and all(
            pk in ids and isinstance(value, bool) for pk, value in answer.items()
        )
    if not isinstance(answer, str) or len(answer) > LONGEST[version.kind]:
        return False
    try:
        check_characters(answer)
    except InvalidDocument:
        return False
    return True


class TakingView(ActorView):
    serializer_class = serializers.TakeSerializer

    def initial(self, request, *args, **kwargs):
        super().initial(request, *args, **kwargs)
        if not takes_tests(self.actor):
            raise PermissionDenied

    def found(self, pk):
        attempt = own_attempts(self.actor).annotate(now=CLOCK).select_related("test__subject")
        attempt = attempt.filter(pk=pk).first()
        if attempt is None:
            raise NotFound
        return attempt

    def answer(self, pk, status_code=status.HTTP_200_OK):
        attempt = self.found(pk)
        attempt.items = asked_items(attempt) if attempt.status == RUNNING else []
        return Response(serializers.TakeSerializer(attempt).data, status=status_code)


class MyTestsView(TakingView):
    """The student's online tests: those published to their class, and those they sat in a class
    they have left. Of the questions it says nothing, not even how many there are."""

    @extend_schema(responses=serializers.MyTestSerializer(many=True))
    def get(self, request):
        mine = own_attempts(self.actor)
        end_overdue(mine)
        sat = mine.filter(test=OuterRef("test"), school_class=OuterRef("school_class"))
        windows = OnlineTestClass.objects.filter(
            Q(school_class__in=self.actor.own_classes, test__status=OnlineTest.Status.PUBLISHED)
            | Exists(sat)
        )
        windows = windows.select_related("test__subject").annotate(now=CLOCK)
        attempts = {}
        for attempt in mine.order_by("pk").defer("layout"):
            attempts.setdefault(attempt.test_id, []).append(attempt)
        # One row a test: the class it is being sat in, else the student's class, else the one left.
        rows = {}
        for window in windows.order_by("opens_at", "pk"):
            taken = attempts.get(window.test_id, [])
            running = next((a for a in taken if a.status == RUNNING), None)
            in_class = window.school_class_id in self.actor.own_classes
            left = in_class and len(taken) < window.test.attempts
            sits_here = running is not None and running.school_class_id == window.school_class_id
            window.running = running and running.pk
            window.attempts_used = len(taken)
            if running:
                window.state = "open"
            elif left and window.now < window.opens_at:
                window.state = "upcoming"
            else:
                window.state = "open" if left and window.now < window.closes_at else "done"
            kept = rows.get(window.test_id)
            if kept is None or (sits_here, in_class) > kept[0]:
                rows[window.test_id] = ((sits_here, in_class), window)
        released = {test for test, _ in released_attempts(mine)}
        data = [window for _, window in rows.values()]
        for window in data:
            window.released = window.test_id in released
        return Response(serializers.MyTestSerializer(data, many=True).data)


class StartView(TakingView):
    """Start an attempt (201), or go on with the one that is running (200): a double press starts
    one. A refusal is answered, not raised: that would undo the ending of an overdue attempt."""

    @extend_schema(
        request=None,
        responses={
            200: serializers.TakeSerializer,
            201: serializers.TakeSerializer,
            400: serializers.TakeRefusedSerializer,
        },
    )
    def post(self, request, pk):
        mine = own_attempts(self.actor).filter(test=pk)
        if overdue(mine).exists():
            hold_for_start(pk)
            end_overdue(mine)
        if running := mine.filter(status=RUNNING).first():
            return self.answer(running.pk)
        given = OnlineTestClass.objects.filter(
            test=pk,
            test__status=OnlineTest.Status.PUBLISHED,
            school_class__in=self.actor.own_classes,
        )
        given = given.select_related("test").first()
        if given is None:
            return Response({"detail": NotFound.default_detail}, status.HTTP_404_NOT_FOUND)
        (student,) = self.actor.own_student_ids
        try:
            with database_rules():
                attempt = Attempt.objects.create(
                    school=request.school,
                    test=given.test,
                    school_class_id=given.school_class_id,
                    student_id=student,
                    layout=drawn_layout(given.test),
                )
        except ValidationError as refused:
            running = mine.filter(status=RUNNING).first()  # another start came first
            if running is None:
                return Response(refused.detail, status.HTTP_400_BAD_REQUEST)
            return self.answer(running.pk)
        return self.answer(attempt.pk, status.HTTP_201_CREATED)


class AttemptView(TakingView):
    """An attempt, with its questions while it runs."""

    @extend_schema(responses=serializers.TakeSerializer)
    def get(self, request, pk):
        end_overdue(own_attempts(self.actor).filter(pk=pk))
        return self.answer(pk)


class AnswersView(TakingView):
    """Save answers and hear which one counts for each question. Each says which answer the device
    had from the server (`base`): where another device has saved a newer one since, what was sent is
    not taken and the newer one is told (`newer_elsewhere`); the others are. The same answer with
    the same `seq` again, for its reply was lost, is `taken`. What came after the end is not, and is
    no error either. `base` is this view's rule: a trigger could not check the device's word."""

    serializer_class = serializers.SavedSerializer

    @extend_schema(
        request=serializers.SaveAnswersSerializer,
        responses={200: serializers.SavedSerializer, 400: serializers.TakeRefusedSerializer},
    )
    def put(self, request, pk):
        attempt = self.found(pk)
        sent = {}
        for row in self.given(serializers.SaveAnswersSerializer, request.data)["answers"]:
            if row["item"] not in sent or row["seq"] > sent[row["item"]]["seq"]:
                sent[row["item"]] = row
        items = OnlineTestItem.objects.filter(test=attempt.test_id, pk__in=sent)
        items = items.select_related("question_version").only(
            "question_version__kind", "question_version__options"
        )
        versions = {item.pk: item.question_version for item in items}
        if versions.keys() != sent.keys():
            raise ValidationError({"answers": ["item_not_found"]})
        if not all(fits(versions[pk_], row["answer"]) for pk_, row in sent.items()):
            raise ValidationError({"answers": ["does_not_fit"]})
        # Savings of an attempt take turns: what is read next is what another device stored.
        Attempt.objects.select_for_update(no_key=True).only("pk").get(pk=pk)
        latest = {item: row for (_, item), row in latest_answers([pk], sent).items()}

        def counts(item):  # what was sent is what counts
            row = latest.get(item)
            return row is not None and (row.seq, row.answer) == (
                sent[item]["seq"],
                sent[item]["answer"],
            )

        newer = {
            item
            for item, row in latest.items()
            if not counts(item) and row.seq > min(sent[item]["base"], sent[item]["seq"] - 1)
        }
        new = [
            AttemptAnswer(
                school=request.school,
                attempt=attempt,
                item_id=item,
                answer=row["answer"],
                seq=row["seq"],
            )
            for item, row in sent.items()
            if item not in newer and not counts(item)
        ]
        try:
            with database_rules():
                AttemptAnswer.objects.bulk_create(new)
            latest |= {row.item_id: row for row in new}
        except ValidationError as refused:
            if refused.detail != {"constraint": ["attemptanswer_in_time"]}:
                raise
        end_overdue(own_attempts(self.actor).filter(pk=pk))
        attempt = self.found(pk)
        attempt.answers = [
            {
                "item": item,
                "seq": latest[item].seq if item in latest else 0,
                "taken": counts(item),
                "newer_elsewhere": item in newer,
                "given": latest[item].answer if item in newer else None,
            }
            for item in sent
        ]
        return Response(serializers.SavedSerializer(attempt).data)


class HandInView(TakingView):
    """Hand an attempt in. With questions unanswered it is refused once, naming them, until
    `unanswered_ok`; one that has ended stays as it ended."""

    @extend_schema(
        request=serializers.HandInSerializer,
        responses={200: serializers.TakeSerializer, 400: serializers.TakeRefusedSerializer},
    )
    def post(self, request, pk):
        given = self.given(serializers.HandInSerializer, request.data)
        end_overdue(own_attempts(self.actor).filter(pk=pk))
        attempt = self.found(pk)
        if attempt.status == RUNNING and not given["unanswered_ok"]:
            if missing := unanswered(attempt):
                return Response({"unanswered": missing}, status=status.HTTP_400_BAD_REQUEST)
        end([pk], Attempt.SubmittedBy.STUDENT)
        return self.answer(pk)


class MyResultView(TakingView):
    """The student's released result: the attempt that counts, question by question. What was asked
    and answered, the key and the solutions only if the teacher shows them (docs/phase-3.md Q9)."""

    serializer_class = serializers.MyResultSerializer

    @extend_schema(responses=serializers.MyResultSerializer)
    def get(self, request, pk):
        found = next(iter(released_results(own_attempts(self.actor).filter(test=pk))), None)
        if found is None:
            raise NotFound
        attempt = self.found(found.sitting.attempt.pk)
        shown = found.show_answers
        items = asked_items(attempt, with_key=shown)
        marks = latest_marks([attempt.pk])
        body = {
            "id": found.test.pk,
            "title": found.test.title,
            "subject_name": found.test.subject.name,
            "number": attempt.number,
            "submitted_at": attempt.submitted_at,
            "result": found.sitting.result,
            "show_answers": shown,
            "items": [
                {
                    "kind": item.question_version.kind,
                    "points": item.points,
                    "earned": marks[attempt.pk, item.pk].points,
                    "comment": marks[attempt.pk, item.pk].comment,
                    "content": item.question_version.content if shown else None,
                    "options": item.options if shown else None,
                    "given": item.given if shown else None,
                    "key": item.key if shown else None,
                    "solution": item.question_version.solution if shown else None,
                }
                for item in items
            ],
        }
        return Response(serializers.MyResultSerializer(body).data)
