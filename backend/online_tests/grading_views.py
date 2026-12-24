"""Marking, a wrong key, the release of the results and their way into the gradebook
(docs/slices/3-slice-4.md). A class's attempts are marked, released and pushed by whoever teaches
the subject there today (`tests.grade`), the author or a colleague; the key is the author's. What
changes marks, releases or a push locks the test first, so they take turns."""

from django.utils import timezone
from drf_spectacular.utils import extend_schema
from rest_framework import status
from rest_framework.exceptions import NotFound, PermissionDenied, ValidationError
from rest_framework.response import Response

from grades.models import GradebookColumn
from grades.views import (
    GradebookCellsView,
    current_carried,
    current_entries,
    describe,
    pair_of,
    roster,
)
from permissions.engine import can
from schools.models import Subject
from schools.views import database_rules

from . import serializers
from .attempts import corrections, end_overdue, latest_answers, mark_again
from .bank import fitted_answer
from .models import (
    Attempt,
    ItemMark,
    KeyCorrection,
    OnlineTest,
    OnlineTestItem,
    OnlineTestRelease,
    QuestionVersion,
    ScorePush,
    ScorePushRow,
)
from .online_test_views import TestAttemptsView
from .results import latest_marks, released_results, releases, sittings_of

OBJECTIVE = [kind for kind in QuestionVersion.Kind if kind != QuestionVersion.Kind.WRITTEN]


def hold(test):
    """Marks, keys, releases and pushes of a test take turns. In a `database_rules` block."""
    return OnlineTest.objects.select_for_update(no_key=True).get(pk=test.pk)


def with_keys(items):
    """The questions of a test as its teacher marks them: `answer` is the key in force."""
    items = list(items.select_related("question_version").order_by("position"))
    corrected = corrections([item.pk for item in items])
    for item in items:
        found = corrected.get(item.pk)
        item.answer = found.answer if found else item.question_version.answer
        item.correction = found and found.pk
    return items


class GradingView(TestAttemptsView):
    def graded(self, pk, school_class):
        """(the test, its class), if the member marks that class."""
        test = self.found(pk)
        window = next((row for row in test.classes if row.school_class_id == school_class), None)
        if window is None:
            raise NotFound
        if not self.grades(test, window.school_class):
            raise PermissionDenied
        return test, window.school_class

    def sat(self, pk, attempt):
        """A finished attempt at the test, if the member marks the class it was sat in."""
        test = self.found(pk)
        found = Attempt.objects.filter(test=test, pk=attempt, status=Attempt.Status.SUBMITTED)
        found = found.select_related("student", "school_class").first()
        if found is None:
            raise NotFound
        if not self.grades(test, found.school_class):
            raise PermissionDenied
        return found

    def paper(self, attempt, named=True):
        """The attempt with each answer beside its key and its mark."""
        items = with_keys(OnlineTestItem.objects.filter(test=attempt.test_id))
        given = latest_answers([attempt.pk], [item.pk for item in items])
        marks = latest_marks([attempt.pk])
        for item in items:
            row = given.get((attempt.pk, item.pk))
            item.given = row and row.answer
            item.mark = marks.get((attempt.pk, item.pk))
        ((sitting,),) = sittings_of(Attempt.objects.filter(pk=attempt.pk)).values()
        attempt.items, attempt.result = items, sitting.result
        attempt.unmarked = sitting.unmarked
        body = serializers.PaperSerializer(attempt).data
        if not named:
            body |= {"student": None, "student_name": None}
        return Response(body)


class PaperView(GradingView):
    """A finished attempt for its teacher: the answers beside the key, and the marks."""

    serializer_class = serializers.PaperSerializer

    @extend_schema(
        operation_id="online_tests_tests_attempts_retrieve", responses=serializers.PaperSerializer
    )
    def get(self, request, pk, attempt):
        end_overdue(Attempt.objects.filter(test=self.found(pk), pk=attempt))
        return self.paper(self.sat(pk, attempt))


class MarksView(GradingView):
    """Mark questions of an attempt, all or none: a new mark for each that differs from the one that
    counts. `expected` is the id of the mark the teacher saw (null: none). `hide_names` for who
    marks a question across the class without them: the reply has none either."""

    serializer_class = serializers.PaperSerializer

    @extend_schema(
        parameters=[serializers.HideNamesSerializer],
        request=serializers.GiveMarksSerializer,
        responses={200: serializers.PaperSerializer, 400: serializers.MarksRefusedSerializer},
    )
    def put(self, request, pk, attempt):
        attempt = self.sat(pk, attempt)
        hidden = self.given(serializers.HideNamesSerializer, request.query_params)["hide_names"]
        rows = self.given(serializers.GiveMarksSerializer, request.data)["marks"]
        items = OnlineTestItem.objects.filter(test=attempt.test_id).select_related(
            "question_version"
        )
        items = items.in_bulk([row["item"] for row in rows])
        if len(items) < len({row["item"] for row in rows}):
            raise ValidationError({"marks": ["item_not_found"]})
        if len(items) < len(rows):
            raise ValidationError({"marks": ["duplicate"]})
        with database_rules():
            hold(attempt.test)
            marks = latest_marks([attempt.pk])
            wrong, new = [], []
            for row in rows:
                item, now = items[row["item"]], marks.get((attempt.pk, row["item"]))
                if now and (now.points, now.comment) == (row["points"], row["comment"]):
                    continue
                code = None
                if (now and now.pk) != row["expected"]:
                    code = "changed_meanwhile"
                elif row["points"] > item.points:
                    code = "too_many_points"
                elif item.question_version.kind in OBJECTIVE and not row["comment"]:
                    code = "comment_required"  # why the app's mark is not right
                if code:
                    wrong.append({"item": item.pk, "code": code, "current": now})
                    continue
                new.append(
                    ItemMark(
                        school=request.school,
                        attempt=attempt,
                        item=item,
                        points=row["points"],
                        comment=row["comment"],
                        by=request.membership,
                    )
                )
            if wrong:
                body = serializers.MarksRefusedSerializer({"marks": wrong}).data
                return Response(body, status=status.HTTP_400_BAD_REQUEST)
            ItemMark.objects.bulk_create(new)
        return self.paper(attempt, named=not hidden)


class MarkingView(GradingView):
    """One written question across a class, with the names or without (then in no order of them)."""

    serializer_class = serializers.MarkingSerializer

    @extend_schema(
        parameters=[serializers.MarkingQuerySerializer], responses=serializers.MarkingSerializer
    )
    def get(self, request, pk):
        given = self.given(serializers.MarkingQuerySerializer, request.query_params)
        test, klass = self.graded(pk, given["school_class"])
        written = OnlineTestItem.objects.filter(
            test=test, pk=given["item"], question_version__kind=QuestionVersion.Kind.WRITTEN
        )
        item = next(iter(with_keys(written)), None)
        if item is None:
            raise NotFound
        attempts = Attempt.objects.filter(test=test, school_class=klass)
        end_overdue(attempts)
        attempts = attempts.filter(status=Attempt.Status.SUBMITTED).select_related("student")
        named = not given["hide_names"]
        order = ("student__full_name", "student", "number") if named else ("pk",)
        attempts = list(attempts.order_by(*order).defer("layout"))
        ids = [attempt.pk for attempt in attempts]
        answers, marks = latest_answers(ids, [item.pk]), latest_marks(ids, item=item)
        rows = [
            {
                "attempt": attempt.pk,
                "student": attempt.student_id if named else None,
                "student_name": attempt.student.full_name if named else None,
                "number": attempt.number,
                "given": row and row.answer,
                "mark": marks.get((attempt.pk, item.pk)),
            }
            for attempt in attempts
            for row in [answers.get((attempt.pk, item.pk))]
        ]
        return Response(serializers.MarkingSerializer({"item": item, "answers": rows}).data)


class CorrectKeyView(GradingView):
    """Another key for a question of a published test, by its author: every attempt that has ended
    is marked again, but not over a person's mark. `expected` is the correction that was seen."""

    serializer_class = serializers.KeyCorrectedSerializer

    @extend_schema(
        request=serializers.CorrectKeySerializer,
        responses={
            200: serializers.KeyCorrectedSerializer,
            400: serializers.KeyRefusedSerializer,
        },
    )
    def post(self, request, pk):
        item = OnlineTestItem.objects.select_related("question_version").filter(pk=pk).first()
        if item is None:
            raise NotFound
        test = self.allowed(item.test_id, "edit")  # the author, while they teach the subject
        data = self.given(serializers.CorrectKeySerializer, request.data)
        version = item.question_version
        ids = {option["id"]: option["id"] for option in version.options}
        answer = fitted_answer(version.kind, ids, data["answer"])
        if not answer:  # a written question has no key
            raise ValidationError({"answer": ["does_not_fit"]})
        with database_rules():
            if hold(test).status != OnlineTest.Status.PUBLISHED:
                raise ValidationError({"status": ["wrong_state"]})
            seen = corrections([item.pk]).get(item.pk)
            if (seen and seen.pk) != data["expected"]:
                raise ValidationError({"expected": ["changed_meanwhile"]})
            correction = KeyCorrection.objects.create(
                school=request.school,
                item=item,
                answer=answer,
                reason=data["reason"],
                by=request.membership,
            )
            changed, person_differs = mark_again(item, correction)
        body = {
            "item": item.pk,
            "correction": correction.pk,
            "answer": answer,
            "changed": changed,
            "person_differs": person_differs,
        }
        return Response(serializers.KeyCorrectedSerializer(body).data)


class ReleaseView(GradingView):
    """Show a class its results, with the answers or without; again to change that. The database
    says when (`onlinetestrelease_rules`)."""

    serializer_class = serializers.ClassAttemptsSerializer
    withdrawn = False

    @extend_schema(
        request=serializers.ReleaseSerializer,
        responses={
            200: serializers.ClassAttemptsSerializer,
            400: serializers.ReleaseTestRefusedSerializer,
        },
    )
    def post(self, request, pk, school_class):
        test, klass = self.graded(pk, school_class)
        show = self.given(serializers.ReleaseSerializer, request.data)["show_answers"]
        hold(test)
        end_overdue(Attempt.objects.filter(test=test, school_class=klass))
        try:
            with database_rules():
                OnlineTestRelease.objects.create(
                    school=request.school,
                    test=test,
                    school_class=klass,
                    show_answers=show and not self.withdrawn,
                    withdrawn=self.withdrawn,
                    by=request.membership,
                )
        except ValidationError as refused:  # answered, not raised: what has ended stays so
            return Response(refused.detail, status.HTTP_400_BAD_REQUEST)
        (row,) = (row for row in self.rows(test) if row.school_class_id == klass.pk)
        return Response(serializers.ClassAttemptsSerializer(row).data)


class WithdrawReleaseView(ReleaseView):
    """Hide a class's results again. What went into the gradebook stays there."""

    withdrawn = True

    @extend_schema(
        request=None,
        responses={
            200: serializers.ClassAttemptsSerializer,
            400: serializers.ReleaseTestRefusedSerializer,
        },
    )
    def post(self, request, pk, school_class):
        return super().post(request, pk, school_class)


class PushView(GradingView):
    """A class's released results and a column of its gradebook. GET: what a push would do to each
    student's cell. POST: do it, through the save of the gradebook itself: `expected` is the entry
    of each cell and the result as the page showed them, and any other refuses it all (`cells`, as a
    save); a cell that holds something else, or that a result carried from the previous School
    fills, is written only when its student is in `replace`."""

    serializer_class = serializers.PushPreviewSerializer

    def column(self, test, klass, pk):
        if (test.pk, klass.pk) not in releases([test.pk]):
            raise ValidationError({"status": ["not_released"]})
        column = GradebookColumn.objects.filter(
            pk=pk,
            kind=test.kind,
            gradebook__subject=test.subject_id,
            gradebook__subject__assessment=Subject.Assessment.SCORED,
            gradebook__school_class=klass,
            gradebook__term=test.term_id,
        )
        column = column.select_related(
            "gradebook__term", "gradebook__subject", "gradebook__school_class"
        ).first()
        if column is None:
            raise ValidationError({"column": ["does_not_fit"]})
        if not can(self.actor, "scores.enter", pair_of(column.gradebook)):
            raise PermissionDenied
        return column

    @staticmethod
    def lines(test, klass, column):
        """Each student of the class today, and who sat the test there and has left."""
        attempts = Attempt.objects.filter(test=test)
        found = released_results(attempts)
        results = {row.sitting.attempt.student_id: row.sitting.result for row in found}
        sat = set(attempts.filter(school_class=klass).values_list("student_id", flat=True))
        students, in_class = roster(column.gradebook, timezone.localdate())
        entries = current_entries(column.gradebook).filter(column=column)
        cells = {e.student_id: e for e in entries.select_related("entered_by__account")}
        carried = {
            student: row
            for student, rows in current_carried(column.gradebook).items()
            for row in rows
            if (row.kind, row.index) == (column.kind, column.index)
        }
        lines = []
        for student, name in students:
            if student not in in_class and student not in sat:
                continue
            now, result = cells.get(student), results.get(student)
            brought = carried.get(student) if now is None or now.value is None else None
            if student not in in_class:
                outcome = "not_in_class"
            elif result is None:
                outcome = "no_result"
            elif now is None and brought is None:
                outcome = "write"
            else:  # a cell someone cleared was edited too
                outcome = "same" if now and now.value == result else "differs"
            lines.append(
                {
                    "student": student,
                    "student_name": name,
                    "result": result,
                    "entry": now and now.pk,
                    "value": brought.value if brought else now and now.value,
                    "carried": brought is not None,
                    "outcome": outcome,
                    "cell": now,
                }
            )
        return lines

    def preview(self, test, klass, column):
        body = {
            "gradebook": column.gradebook_id,
            "column": column.pk,
            "kind": column.kind,
            "index": column.index,
            "students": self.lines(test, klass, column),
        }
        return Response(serializers.PushPreviewSerializer(body).data)

    @extend_schema(
        parameters=[serializers.PushQuerySerializer],
        responses={
            200: serializers.PushPreviewSerializer,
            400: serializers.PushRefusedSerializer,
        },
    )
    def get(self, request, pk, school_class):
        test, klass = self.graded(pk, school_class)
        column = self.given(serializers.PushQuerySerializer, request.query_params)["column"]
        return self.preview(test, klass, self.column(test, klass, column))

    @extend_schema(
        request=serializers.PushSerializer,
        responses={
            200: serializers.PushPreviewSerializer,
            400: serializers.PushRefusedSerializer,
        },
    )
    def post(self, request, pk, school_class):
        test, klass = self.graded(pk, school_class)
        data = self.given(serializers.PushSerializer, request.data)
        with database_rules():
            hold(test)  # no mark, key or release changes from here on
            column = self.column(test, klass, data["column"])
            if column.gradebook_id != data["gradebook"]:
                raise ValidationError({"column": ["does_not_fit"]})
            seen = {row["student"]: (row["entry"], row["result"]) for row in data["expected"]}
            lines = [
                line
                for line in self.lines(test, klass, column)
                if line["outcome"] in ("write", "same", "differs")
            ]
            errors = [
                {
                    "column": column.pk,
                    "student": line["student"],
                    "code": "conflict",
                    "current": line["cell"] and describe(line["cell"]),
                }
                for line in lines
                if seen.get(line["student"]) != (line["entry"], line["result"])
            ]
            written = {
                line["student"]: line["result"]
                for line in lines
                if line["outcome"] != "differs" or line["student"] in data["replace"]
            }
            if not errors:
                if not written:
                    raise ValidationError({"column": ["nothing_to_push"]})
                errors, saved = GradebookCellsView.save(
                    request,
                    column.gradebook,
                    [
                        {
                            "column": column.pk,
                            "student": student,
                            "value": str(result),
                            "result": None,
                            "expected": seen[student][0],
                        }
                        for student, result in written.items()
                    ],
                )
            if errors:
                body = serializers.PushRefusedSerializer({"cells": errors}).data
                return Response(body, status=status.HTTP_400_BAD_REQUEST)
            push = ScorePush.objects.create(
                school=request.school,
                test=test,
                school_class=klass,
                column=column,
                by=request.membership,
            )
            ScorePushRow.objects.bulk_create(
                ScorePushRow(
                    school=request.school,
                    push=push,
                    student_id=cell["student"],
                    result=written[cell["student"]],
                    entry_id=cell["entry"],
                )
                for cell in saved
            )
        return self.preview(test, klass, column)
