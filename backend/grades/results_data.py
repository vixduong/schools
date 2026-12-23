"""The learning ratings, absences, promotion and awards of a class in a term, calculated on read
from the averages (`average_data.py`), the conduct sheet and the attendance marks with the pure
rules of `ratings.py` (docs/slices/1b-slice-4.md). Nothing is stored."""

from collections import Counter

from django.db.models import Count, F, Q

from schools.models import AssessmentProfileVersion, Enrollment
from timetable.models import AttendanceMark

from . import ratings
from .average_data import roster_averages
from .conduct_views import sheet, year_terms
from .lock_views import subjects_of
from .models import Gradebook, SemesterSubjectState

COUNTED = (
    SemesterSubjectState.APPROVED,
    SemesterSubjectState.SUBMITTED,
    SemesterSubjectState.DRAFT,
    SemesterSubjectState.NOT_OPENED,
)
LAST_GRADES = (9, 12)  # of Lower and Upper Secondary
ABSENT = (AttendanceMark.Status.ABSENT_EXCUSED, AttendanceMark.Status.ABSENT_UNEXCUSED)
# What one absence session is, by `promotion.absence_session` (O6).
SESSIONS = {"half_day": ("on", "entry__bell_period__session"), "day": ("on",)}


def counted_subjects(term, klass):
    """The subjects a semester lock counts, by name."""
    return [s for s in subjects_of(term, [klass])[klass.pk] if s["state"] in COUNTED]


def absent_sessions(rules, school_year_id, student_ids):
    """{student id: absence sessions over the school year, in any class}: a session counts when
    every held period of it is marked absent, excused or not. None when the version does not say
    what a session is."""
    try:
        session = SESSIONS[rules["promotion"]["absence_session"]]
    except (KeyError, TypeError):
        return None
    rows = (
        AttendanceMark.objects.filter(entry__school_year=school_year_id, student_id__in=student_ids)
        .values("student_id", *session)
        .annotate(held=Count("id"), absent=Count("id", filter=Q(status__in=ABSENT)))
        .filter(held=F("absent"))
    )
    return Counter(row["student_id"] for row in rows)


def rating_inputs(subjects, averages, part, dropped=()):
    """(what `ratings.py` reads, the subjects at fault with their cause) from the `part`
    (`semester`, `year`) of a student's averages. `dropped`: the subjects of semester 1 that
    semester 2 lacks (O10)."""
    given, missing = [], [(s, "one_semester") for s in dropped]
    for subject in subjects:
        average = averages[subject["subject"]][part]
        if average is None:
            missing.append((subject, "not_opened"))
        elif average["state"] == "final":
            value = average["result"] if average["value"] is None else average["value"]
            given.append((subject["assessment"], value))
        else:
            cause = "not_approved" if average["state"] == "provisional" else average["state"]
            missing.append((subject, cause))
    return given, missing


def learning(rules, given, missing):
    """A student's learning rating: `insufficient` unless every subject's average is final."""
    if missing or not given:
        return no_rating("insufficient", missing=missing)
    level, lifted = ratings.learning(rules, given)
    if level == ratings.UNAVAILABLE:
        return no_rating("unavailable", "rules")
    return {**no_rating("final"), "level": level, "lifted": lifted}


def no_rating(state, reason=None, missing=()):
    return {
        "state": state,
        "reason": reason,
        "level": None,
        "lifted": False,
        "missing": [
            {"subject": s["subject"], "subject_name": s["subject_name"], "cause": cause}
            for s, cause in missing
        ],
    }


def year_verdict(rules, given, learned, conduct, absences, last_grade):
    """The promotion and the award, only once the year's learning and conduct are both known."""
    if learned["state"] != "final" or conduct["state"] != "final":
        return {"promotion": {"result": None, "reasons": []}, "award": None}
    levels = learned["level"], conduct["level"]
    result, reasons = ratings.promotion(rules, *levels, absences, last_grade)
    return {
        "promotion": {"result": result, "reasons": reasons},
        "award": ratings.award(rules, *levels, given),
    }


def class_results(request, term, klass):
    """What `ClassResultsSerializer` shows. The students, their conduct and the lock are the
    conduct sheet's, so the two screens agree."""
    conduct = sheet(request, term, klass)
    students = conduct["students"]
    ids = [student["id"] for student in students]
    left = {student["id"] for student in students if student["left_on"] is not None}
    version = AssessmentProfileVersion.in_force_for(klass)
    rules = version.rules if version else None
    terms = year_terms(klass.school_year_id)
    two_terms = len(terms) == 2
    subjects = counted_subjects(term, klass)
    dropped = []
    if conduct["last_term"] and two_terms:
        now = {subject["subject"] for subject in subjects}
        dropped = [s for s in counted_subjects(terms[0], klass) if s["subject"] not in now]
    books = Gradebook.objects.select_related("term", "subject", "profile_version").in_bulk(
        [s["gradebook"] for s in subjects if s["gradebook"] is not None]
    )
    nothing = dict.fromkeys(ids, {"semester": None, "year": None})
    by_subject = {}
    # shortcut: some queries per subject, never per student; one pass over all the books when a
    # class page is slow
    for subject in subjects:
        book = books.get(subject["gradebook"])
        subject["assessment"] = book.subject.assessment if book else None
        by_subject[subject["subject"]] = roster_averages(book, ids, left) if book else nothing
    absences = absent_sessions(rules, klass.school_year_id, ids) if conduct["last_term"] else None
    arrived = dict(  # the latest arrival: the days before it are not known here
        Enrollment.objects.filter(
            school_year=klass.school_year_id,
            student_id__in=ids,
            reason_started=Enrollment.ReasonStarted.TRANSFER_IN,
        )
        .order_by("valid_from")
        .values_list("student_id", "valid_from")
    )
    rows = []
    for student in students:
        pk = student["id"]
        averages = {subject: found[pk] for subject, found in by_subject.items()}
        rating = student["rating"]
        semester = {
            "learning": no_rating("left")
            if pk in left
            else learning(rules, *rating_inputs(subjects, averages, "semester")),
            "conduct": rating["level"] if rating and pk not in left else None,
        }
        year = None
        if conduct["last_term"] and student["rateable"]:
            given, missing = rating_inputs(subjects, averages, "year", dropped)
            learned = (
                learning(rules, given, missing) if two_terms else no_rating("unavailable", "terms")
            )
            sessions = None if absences is None else absences[pk]
            year = {
                "learning": learned,
                "conduct": {
                    **{key: student["year"][key] for key in ("level", "state", "reason")},
                    "excepted": student["year"]["exception"] is not None,
                },
                "absent_sessions": sessions,
                **year_verdict(
                    rules,
                    given,
                    learned,
                    student["year"],
                    sessions,
                    klass.grade.number in LAST_GRADES,
                ),
            }
        rows.append(
            {
                "id": pk,
                "name": student["name"],
                "left_on": student["left_on"],
                "arrived_on": arrived.get(pk),
                "averages": [{"subject": key, **found} for key, found in averages.items()],
                "semester": semester,
                "year": year,
            }
        )
    return {
        "locked": conduct["locked"],
        "is_last_term": conduct["last_term"],
        "subjects": subjects,
        "students": rows,
    }
