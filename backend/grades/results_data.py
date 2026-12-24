"""The learning ratings, absences, promotion and awards of a class in a term, calculated on read
from the averages (`average_data.py`), the conduct sheet and the attendance marks with the pure
rules of `ratings.py` (docs/slices/1b-slice-4.md). Nothing is stored."""

from collections import Counter

from django.db.models import Count, F, Q

from permissions.actor import Actor
from permissions.engine import can
from schools.models import AssessmentProfileVersion, Enrollment, SchoolClass
from timetable.models import AttendanceMark

from . import ratings
from .average_data import at_the_end, roster_averages
from .conduct_views import sheet, year_terms
from .lock_views import subjects_of
from .models import ConductLevel, Gradebook, RatingScheme, SemesterSubjectState
from .views import SECONDARY

# The subjects a rating waits for: those a semester lock counts, and `no_load`, a subject with a
# teacher whose missing subject load keeps its gradebook from being opened.
WAITED_FOR = (
    SemesterSubjectState.APPROVED,
    SemesterSubjectState.SUBMITTED,
    SemesterSubjectState.DRAFT,
    SemesterSubjectState.NOT_OPENED,
    SemesterSubjectState.NO_LOAD,
)
LAST_GRADES = (9, 12)  # of Lower and Upper Secondary
ABSENT = (AttendanceMark.Status.ABSENT_EXCUSED, AttendanceMark.Status.ABSENT_UNEXCUSED)
# What one absence session is, by `promotion.absence_session` (O6).
SESSIONS = {"half_day": ("on", "entry__bell_period__session"), "day": ("on",)}


def waited_for(subjects):
    return [s for s in subjects if s["state"] in WAITED_FOR]


def one_semester(first, klass, student_ids, now):
    """{student id: the subjects (O10) that the class they ended `first` in had then and `now`,
    the subject ids of `klass` in the second semester, lacks}. An arrival, who ended it in no
    secondary class here, is held to what `klass` had."""
    ended_in = dict(
        at_the_end(first)
        .filter(
            student_id__in=student_ids,
            school_class__grade__level__kind__in=SECONDARY,
        )
        .values_list("student_id", "school_class_id")
    )
    classes = SchoolClass.objects.filter(pk__in={klass.pk, *ended_in.values()})
    held = {
        pk: [(s, "one_semester") for s in waited_for(subjects) if s["subject"] not in now]
        for pk, subjects in subjects_of(first, classes).items()
    }
    return {pk: held[ended_in.get(pk, klass.pk)] for pk in student_ids}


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
    (`semester`, `year`) of a student's averages. `dropped`: those at fault that `subjects` lacks,
    of semester 1 only (`one_semester`)."""
    given, missing = [], list(dropped)
    for subject in subjects:
        average = averages[subject["subject"]][part]
        if average is None:  # no gradebook: `not_opened` or `no_load`
            missing.append((subject, subject["state"]))
        elif average["state"] == "final":
            value = average["result"] if average["value"] is None else average["value"]
            given.append((subject["assessment"], value))
        else:
            cause = "not_approved" if average["state"] == "provisional" else average["state"]
            missing.append((subject, cause))
    return given, missing


def learning(rules, given, missing):
    """A student's learning rating: `insufficient` unless every subject's average is final and
    there are enough scored subjects."""
    if missing:
        return no_rating("insufficient", missing=missing)
    level, lifted = ratings.learning(rules, given)
    if level == ratings.UNAVAILABLE:
        return no_rating("unavailable", "rules")
    if level == ratings.FEW_SCORED:
        return no_rating("insufficient", ratings.FEW_SCORED)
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


def internal_rating(scheme, learned, subjects, conduct):
    """One student under one of the School's own schemes, from what the official rating of the
    same part was worked out from. It waits for that rating (`few_scored` included: a class set up
    with too few subjects says nothing), and for the conduct if a level asks for one."""
    state, level = learned["state"], None
    if state == "final":
        if conduct is None and any(lv["conduct_min"] is not None for lv in scheme.levels):
            state = "insufficient"
        else:
            level = ratings.scheme_level(scheme.levels, subjects, conduct, ConductLevel.values)
    return {"scheme": scheme.pk, "level": level, "state": state}


def year_verdict(rules, given, learned, conduct, absences, last_grade):
    """The promotion and the award, only once the year's learning and conduct are both known. A
    conduct exception (Art. 13) re-rates the year for promotion only: no official award."""
    if learned["state"] != "final" or conduct["state"] != "final":
        return {"promotion": {"result": None, "reasons": []}, "award": None}
    levels = learned["level"], conduct["level"]
    result, reasons = ratings.promotion(rules, *levels, absences, last_grade)
    return {
        "promotion": {"result": result, "reasons": reasons},
        "award": None if conduct["exception"] is not None else ratings.award(rules, *levels, given),
    }


def class_results(request, term, klass, student=None):
    """What `ClassResultsSerializer` shows, or with `student`, an id, of that one only. The
    students, their conduct and the lock are the conduct sheet's, so the two screens agree."""
    conduct = sheet(request, term, klass, student)
    students = conduct["students"]
    ids = [student["id"] for student in students]
    left = {student["id"] for student in students if student["left_on"] is not None}
    version = AssessmentProfileVersion.in_force_for(klass)
    rules = version.rules if version else None
    terms = year_terms(klass.school_year_id)
    two_terms = len(terms) == 2
    listed = subjects_of(term, [klass])[klass.pk]
    subjects = waited_for(listed)
    dropped = {}
    if conduct["last_term"] and two_terms:
        now = {subject["subject"] for subject in subjects}
        dropped = one_semester(terms[0], klass, ids, now)
    books = (
        Gradebook.objects.select_related("term", "subject", "profile_version")
        .prefetch_related("gradebookcolumn_set")
        .in_bulk([s["gradebook"] for s in subjects if s["gradebook"] is not None])
    )
    nothing = dict.fromkeys(ids, {"semester": None, "year": None})
    by_subject = {}
    # shortcut: some queries per subject, never per student; one pass over all the books when a
    # class page is slow
    for subject in subjects:
        book = books.get(subject["gradebook"])
        subject["assessment"] = book.subject.assessment if book else None
        by_subject[subject["subject"]] = (
            roster_averages(book, ids, left, terms) if book else nothing
        )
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
    schemes = None  # not this member's to see
    if can(Actor.of(request), "internal_ratings.view", klass):
        schemes = RatingScheme.objects.filter(is_active=True).order_by("name", "id")
        if not conduct["last_term"]:
            schemes = schemes.exclude(period=RatingScheme.Period.YEAR)
        schemes = list(schemes)
    rows = []
    for student in students:
        pk = student["id"]
        averages = {subject: found[pk] for subject, found in by_subject.items()}
        rating = student["rating"]
        term_given, term_missing = rating_inputs(subjects, averages, "semester")
        semester = {
            "learning": no_rating("left")
            if pk in left
            else learning(rules, term_given, term_missing),
            "conduct": rating["level"] if rating and pk not in left else None,
        }
        # by scheme period: what its schemes are rated from
        parts = {"semester": (semester["learning"], term_given, semester["conduct"])}
        year = None
        if conduct["last_term"] and student["rateable"]:
            given, missing = rating_inputs(subjects, averages, "year", dropped.get(pk, ()))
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
            parts["year"] = (learned, given, student["year"]["level"])
        rows.append(
            {
                "id": pk,
                "name": student["name"],
                "left_on": student["left_on"],
                "arrived_on": arrived.get(pk),
                "averages": [{"subject": key, **found} for key, found in averages.items()],
                "semester": semester,
                "year": year,
                **(
                    {}
                    if schemes is None
                    else {
                        "internal": [
                            internal_rating(s, *parts[s.period])
                            for s in schemes
                            if s.period in parts
                        ]
                    }
                ),
            }
        )
    return {
        "locked": conduct["locked"],
        "is_last_term": conduct["last_term"],
        "subjects": subjects,
        "not_taught": [s for s in listed if s["state"] == SemesterSubjectState.NOT_TAUGHT],
        "students": rows,
        **({} if schemes is None else {"schemes": schemes}),
    }
