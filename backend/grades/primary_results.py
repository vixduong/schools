"""The results of a Primary class in a term (docs/slices/2-slice-3.md): each student's levels,
tests, qualities and competencies, and in the year's last term the annual rating, completion and
award, calculated on read with the pure rules of `primary_ratings.py`. Nothing is stored. The
subjects, the absences and who is in the class are those of the secondary results."""

from django.utils import timezone

from permissions.actor import Actor
from permissions.engine import can
from schools.models import AssessmentProfileVersion

from . import primary_ratings, ratings
from .average_data import carried_cells, current_cells
from .conduct_views import term_students, visible, year_terms
from .lock_views import subjects_of
from .models import (
    Gradebook,
    GradebookColumn,
    PrimaryAward,
    SemesterSubjectState,
    TraitRating,
    semester_is_locked,
)
from .results_data import absent_sessions, one_semester, waited_for
from .trait_views import current_ratings

KINDS = [
    GradebookColumn.Kind.MID_LEVEL,
    GradebookColumn.Kind.MID_TEST,
    GradebookColumn.Kind.END_LEVEL,
    GradebookColumn.Kind.END_TEST,
]
END_LEVEL, END_TEST = GradebookColumn.Kind.END_LEVEL, GradebookColumn.Kind.END_TEST
LAST_GRADE = 5
# No Primary rule reads the absences, so its profile does not say what a session is: O6's half day.
SESSION = {"promotion": {"absence_session": "half_day"}}


def subject_cells(subjects, term, student_ids):
    """({(subject id, student id): {kind: level or score}}, the subject ids with an end-of-term
    test). A cell of this School wins over a carried one."""
    books = Gradebook.objects.select_related("subject").in_bulk(
        [s["gradebook"] for s in subjects if s["gradebook"] is not None]
    )
    local = current_cells(books.values(), student_ids)
    tested = set(
        GradebookColumn.objects.filter(gradebook__in=books, kind=END_TEST).values_list(
            "gradebook__subject_id", flat=True
        )
    )
    found = {}
    # shortcut: one query per subject, never per student, as `results_data.class_results`
    for book in books.values():
        carried = carried_cells(term, book.subject, student_ids)
        for pk in student_ids:
            cells = {**carried.get(pk, {}), **local.get((book.pk, pk), {})}
            found[book.subject_id, pk] = {kind: value for (kind, _), value in cells.items()}
    return found, tested


def end_of_year(subjects, tested, cells, dropped):
    """(levels, tests, causes) as `primary_ratings.annual` reads them, None for each one missing,
    and the subjects at fault. A book that is not approved gives nothing yet. `cells`: {subject id:
    {kind: ...}} of the student; `dropped`: subjects of semester 1 only (`one_semester`)."""
    levels, tests, causes = [None] * len(dropped), [], list(dropped)
    for subject in subjects:
        pk, state = subject["subject"], subject["state"]
        if state != SemesterSubjectState.APPROVED:
            levels.append(None)
            causes.append((subject, state if subject["gradebook"] is None else "not_approved"))
            continue
        levels.append(cells[pk].get(END_LEVEL))
        if levels[-1] is None:
            causes.append((subject, "no_level"))
        if pk in tested:
            tests.append(cells[pk].get(END_TEST))
            if tests[-1] is None:
                causes.append((subject, "no_test"))
    return levels, tests, causes


def year_result(rules, two_terms, given, traits, last_grade, entry):
    """The annual rating with what it lacks, and once it is final the completion and the award.
    `can_award`: the rating earns an award that is entered. `entry`: the student's current one."""
    levels, tests, causes = given
    result = {
        "rating": None,
        "completion": None,
        "award": None,
        "award_id": entry.pk if entry else None,
        "can_award": False,
        "missing": [],
        "missing_traits": [],
    }
    if not two_terms:
        return {**result, "state": "unavailable", "reason": "terms"}
    rating = primary_ratings.annual(rules, levels, traits, tests)
    if rating == ratings.UNAVAILABLE:
        return {**result, "state": "unavailable", "reason": "rules"}
    if rating == primary_ratings.INSUFFICIENT:
        reason = None
        if not levels:
            reason = "no_subject"
        elif not causes and not tests:
            reason = "no_tested_subject"
        return {
            **result,
            "state": "insufficient",
            "reason": reason,
            "missing": [
                {"subject": s["subject"], "subject_name": s["subject_name"], "cause": cause}
                for s, cause in causes
            ],
            "missing_traits": [t["code"] for t in rules["traits"] if t["code"] not in traits],
        }
    return {
        **result,
        "state": "final",
        "reason": None,
        "rating": rating,
        "completion": primary_ratings.completion(rules, rating, last_grade),
        "award": primary_ratings.award(rules, rating, given=bool(entry and entry.given)),
        "can_award": primary_ratings.award(rules, rating, given=True)
        != primary_ratings.award(rules, rating, given=False),
    }


def current_awards(school_year_id, student_ids):
    """{student id: the latest entry of the year}, whatever class wrote it."""
    rows = (
        PrimaryAward.objects.filter(school_year=school_year_id, student_id__in=student_ids)
        .order_by("student_id", "-id")
        .distinct("student_id")
    )
    return {row.student_id: row for row in rows}


def primary_results(request, term, klass):
    """What `PrimaryClassResultsSerializer` shows, in a number of queries that grows with the
    subjects only."""
    students = term_students(klass, term, timezone.localdate())
    ids = [student["id"] for student in students]
    version = AssessmentProfileVersion.in_force_for(klass)
    rules = version.rules if version else None
    terms = year_terms(klass.school_year_id)
    last, two_terms = terms[-1].pk == term.pk, len(terms) == 2
    locked = semester_is_locked(klass.school_id, klass.pk, term.pk)
    listed = subjects_of(term, [klass])[klass.pk]
    subjects = waited_for(listed)
    cells, tested = subject_cells(subjects, term, ids)
    traits = {
        checkpoint.value: current_ratings(term, checkpoint, ids)
        for checkpoint in TraitRating.Checkpoint
    }
    dropped, absences, awards, may_award = {}, {}, {}, False
    if last:
        awards = current_awards(klass.school_year_id, ids)
        may_award = locked and can(Actor.of(request), "traits.rate", klass)
        absences = absent_sessions(SESSION, klass.school_year_id, ids)
        if two_terms:
            now = {subject["subject"] for subject in subjects}
            dropped = one_semester(terms[0], klass, ids, now)
    rows = []
    for student in students:
        pk, rateable = student["id"], student["rateable"]
        own = {s["subject"]: cells.get((s["subject"], pk), {}) for s in subjects}
        rated = {
            checkpoint: visible(found.get(pk), rateable, klass)
            for checkpoint, found in traits.items()
        }
        rated = {checkpoint: row.levels if row else None for checkpoint, row in rated.items()}
        year = None
        if last and rateable:  # the year is of the class the student ends it in
            given = end_of_year(subjects, tested, own, dropped.get(pk, ()))
            end = rated[TraitRating.Checkpoint.END_TERM] or {}
            last_grade = klass.grade.number == LAST_GRADE
            year = year_result(rules, two_terms, given, end, last_grade, awards.get(pk))
            year["can_award"] = year["can_award"] and may_award
            year["absent_sessions"] = absences[pk]
        rows.append(
            {
                **student,
                "subjects": [
                    {"subject": subject, **{kind: found.get(kind) for kind in KINDS}}
                    for subject, found in own.items()
                ],
                "traits": rated,
                "year": year,
            }
        )
    return {
        "form": "primary",
        "locked": locked,
        "is_last_term": last,
        "subjects": subjects,
        "not_taught": [s for s in listed if s["state"] == SemesterSubjectState.NOT_TAUGHT],
        "traits": rules["traits"] if rules and "traits" in rules else [],
        "students": rows,
    }
