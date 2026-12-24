"""The inputs of `averages.py` for a gradebook's roster, read in a fixed number of queries
whatever the roster's size: the book's columns and current cells, the students' carried results,
the term's place in its school year, the gradebooks that split a student, and, in a semester 2
book of a scored subject, each student's semester 1 gradebook with its cells."""

from dataclasses import asdict

from django.db import models
from django.utils import timezone

from schools.models import Enrollment, Level, Subject, Term

from . import averages
from .models import CarriedResult, Gradebook, GradebookColumn, ScoreEntry

PREVIOUS = CarriedResult.Kind.PREVIOUS_SEMESTER_AVERAGE
KINDS = list(GradebookColumn.Kind)  # sheet order, as `models.COLUMN_ORDER`


def term_position(term):
    """(terms in the term's school year, terms of it ending before this one starts)."""
    others = list(Term.objects.filter(school_year_id=term.school_year_id).values_list("ends_on"))
    return len(others), sum(ends_on < term.starts_on for (ends_on,) in others)


def during(term):
    """Enrollments in force at any time during `term`."""
    return Enrollment.objects.filter(
        models.Q(valid_to__isnull=True) | models.Q(valid_to__gte=term.starts_on),
        valid_from__lte=term.ends_on,
    )


def at_the_end(term):
    """Enrollments in force on the term's last day, or today while it runs: a class change inside
    a term leaves the student with the class they end it in (docs/slices/1b-slice-4.md, O9)."""
    return Enrollment.objects.in_force(min(timezone.localdate(), term.ends_on))


def required(columns):
    """The (kind, index) cells an average needs, in column order: every column of the book, for a
    comment-only subject too (Circular 22/2021 Art. 9.1.a: Đạt only when every assessment taken
    is Đạt; docs/slices/1b-slice-1.md, Terms)."""
    return sorted(((c.kind, c.index) for c in columns), key=lambda c: (KINDS.index(c[0]), c[1]))


def current_cells(books, student_ids):
    """{(gradebook id, student id): {(kind, index): value or result}}: the current entries that
    are not cleared (filtered after DISTINCT ON, which runs after a WHERE)."""
    entries = (
        ScoreEntry.objects.filter(column__gradebook__in=books, student_id__in=student_ids)
        .order_by("column_id", "student_id", "-entered_at", "-id")
        .distinct("column_id", "student_id")
        .values_list(
            "column__gradebook_id", "student_id", "column__kind", "column__index", "value", "result"
        )
    )
    cells = {}
    for book, student, kind, index, value, result in entries:
        if value is not None or result is not None:
            cells.setdefault((book, student), {})[kind, index] = (
                value if value is not None else result
            )
    return cells


def carried_cells(term, subject, student_ids):
    """{student id: {(kind, index): value or result}}: the current carried results not cleared."""
    rows = (
        CarriedResult.objects.filter(term=term, subject=subject, student_id__in=student_ids)
        .order_by("student_id", "kind", "index", "-id")
        .distinct("student_id", "kind", "index")
        .values_list("student_id", "kind", "index", "value", "result")
    )
    carried = {}
    for student, kind, index, value, result in rows:
        if value is not None or result is not None:
            carried.setdefault(student, {})[kind, index] = value if value is not None else result
    return carried


def first_semesters(gradebook, earlier_term, student_ids):
    """{student id: Average of their own semester 1 gradebook of the subject, a secondary one}; a
    student with none is left out. Of two gradebooks (a class change in that term) it is that of
    the class they ended the term in; `split` when they ended it in neither. `left` is not
    applied: a class change between the terms is no leaving."""
    books = {
        book.school_class_id: book
        # a Primary book has no average (a student who changed Level between the terms)
        for book in Gradebook.objects.filter(term=earlier_term, subject=gradebook.subject)
        .exclude(profile_version__level_kind=Level.Kind.PRIMARY)
        .select_related("profile_version")
    }
    if not books:
        return {}
    classes_of = {}
    for student, klass in (
        during(earlier_term)
        .filter(student_id__in=student_ids, school_class_id__in=books)
        .values_list("student_id", "school_class_id")
    ):
        classes_of.setdefault(student, set()).add(klass)
    ended_in = dict(
        at_the_end(earlier_term)
        .filter(student_id__in=classes_of)
        .values_list("student_id", "school_class_id")
    )
    columns = {}
    for column in GradebookColumn.objects.filter(gradebook__in=books.values()):
        columns.setdefault(column.gradebook_id, []).append(column)
    cells = current_cells(books.values(), list(classes_of))
    carried = carried_cells(earlier_term, gradebook.subject, list(classes_of))
    assessment = gradebook.subject.assessment
    out = {}
    for student, classes in classes_of.items():
        own = ended_in.get(student)
        book = books[own if own in classes else min(classes)]
        out[student] = averages.semester(
            book.profile_version.rules,
            assessment,
            required(columns.get(book.pk, [])),
            cells.get((book.pk, student), {}),
            carried.get(student, {}),
            book.status,
            split=len(classes) > 1 and own not in classes,
        )
    return out


def shown(average):
    if average is None:
        return None
    return {**asdict(average), "missing": [{"kind": k, "index": i} for k, i in average.missing]}


def roster_averages(gradebook, student_ids, left, terms=None):
    """{student id: {"semester": ..., "year": ... or None}} for the gradebook's rows. `left`: the
    ids whose enrolment in the class ended before the term did. `terms`: those of the gradebook's
    school year, read here unless the caller has them."""
    term, subject, rules = gradebook.term, gradebook.subject, gradebook.profile_version.rules
    assessment = subject.assessment
    needed = required(gradebook.gradebookcolumn_set.all())
    cells = current_cells([gradebook], student_ids)
    carried = carried_cells(term, subject, student_ids)
    split = set(
        during(term)
        .filter(student_id__in=student_ids)
        .exclude(school_class_id=gradebook.school_class_id)
        .exclude(
            student_id__in=at_the_end(term)
            .filter(school_class_id=gradebook.school_class_id)
            .values("student_id")
        )
        .filter(
            school_class_id__in=Gradebook.objects.filter(term=term, subject=subject).values(
                "school_class_id"
            )
        )
        .values_list("student_id", flat=True)
    )
    if terms is None:
        terms = list(Term.objects.filter(school_year_id=term.school_year_id))
    earlier = [t for t in terms if t.ends_on < term.starts_on]
    first = {}
    if len(terms) == 2 and len(earlier) == 1 and assessment == Subject.Assessment.SCORED:
        first = first_semesters(gradebook, earlier[0], student_ids)
    out = {}
    for pk in student_ids:
        own_carried = carried.get(pk, {})
        semester = averages.semester(
            rules,
            assessment,
            needed,
            cells.get((gradebook.pk, pk), {}),
            own_carried,
            gradebook.status,
            left=pk in left,
            split=pk in split,
        )
        year = averages.year(
            rules,
            assessment,
            len(terms),
            len(earlier),
            first.get(pk),
            own_carried.get((PREVIOUS, 1)),
            semester,
        )
        out[pk] = {"semester": shown(semester), "year": shown(year)}
    return out
