"""What a report card says (docs/slices/1b-slice-6.md, 2-slice-4.md): copied once from the functions
the class results screen reads, in the shape of `SnapshotSerializer`, or `PrimarySnapshotSerializer`
for a Primary class, which lets through nothing else: no internal scheme, no reason of a conduct
exception. The only stored copy of an average or rating."""

import hashlib
import json

from django.utils import timezone

from accounts.models import RoleAssignment
from grades import ratings
from grades.average_data import PREVIOUS, carried_cells, during, first_semesters, shown
from grades.conduct_views import current_ratings
from grades.models import Gradebook, GradebookColumn, TraitRating, semester_is_locked
from grades.primary_results import primary_results
from grades.results_data import class_results
from grades.trait_views import current_ratings as current_traits
from grades.views import SECONDARY, current_comments
from schools.models import AssessmentProfileVersion, SchoolClass, Student

from .serializers import PrimarySnapshotSerializer, SnapshotSerializer

TEACHERS = (RoleAssignment.Role.HOMEROOM_TEACHER, RoleAssignment.Role.SUBJECT_TEACHER)
END_LEVEL, END_TEST = GradebookColumn.Kind.END_LEVEL, GradebookColumn.Kind.END_TEST


def canonical(content) -> bytes:
    """The bytes a hash or a signature covers: JSON with sorted keys, in UTF-8."""
    return json.dumps(content, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode()


def sha256(content) -> str:
    return hashlib.sha256(canonical(content)).hexdigest()


def not_final(year, first_locked):
    """Why the student's year is not ready for a card, or None. `first_locked`: semester 1 is
    closed in the class they were in, which may be another one."""
    if year["learning"]["state"] != "final":
        return "learning"
    if year["conduct"]["state"] != "final":
        return "conduct"
    if ratings.UNAVAILABLE in (year["promotion"]["result"], year["award"]):
        return "rules"
    return None if first_locked else "first_semester_open"


def teachers_of(klass):
    """{subject id, or None for the homeroom: the names} in force today, or on the year's last day
    once it is over. Who signs is decided on the day of signing."""
    found = {}
    for subject, name in (
        RoleAssignment.objects.in_force(min(timezone.localdate(), klass.school_year.ends_on))
        .filter(school_class=klass, role__in=TEACHERS)
        .order_by("membership__account__display_name", "id")
        .values_list("subject_id", "membership__account__display_name")
    ):
        found.setdefault(subject, []).append(name)
    return found


def first_averages(subjects, first, last, student_ids):
    """{(subject id, student id): the semester 1 average the year's was worked out from}: of their
    own gradebook, else the previous School's; only a final one."""
    books = Gradebook.objects.select_related("subject").in_bulk([s["gradebook"] for s in subjects])
    found = {}
    # shortcut: some queries per subject, never per student, as `class_results`
    for book in books.values():
        own = first_semesters(book, first, student_ids)
        carried = carried_cells(last, book.subject, student_ids)
        for pk in student_ids:
            average = shown(own.get(pk))
            previous = carried.get(pk, {}).get((PREVIOUS, 1))
            if average is None and previous is not None:
                average = {"value": previous, "result": None, "carried": True, "state": "final"}
            if average is not None and average["state"] == "final":
                found[book.subject_id, pk] = average
    return found


def first_classes(first, student_ids):
    """{student id: the class of semester 1}: the last one they were in during it."""
    return dict(
        during(first)
        .filter(student_id__in=student_ids)
        .order_by("valid_from")
        .values_list("student_id", "school_class_id")
    )


def heading(request, klass, student, teachers):
    return {
        "school_name": request.school.name,
        "school_year": klass.school_year.name,
        "class_name": klass.name,
        "homeroom_teachers": teachers.get(None, []),
        "student": student,
    }


def class_snapshots(request, klass, terms, done, elsewhere):
    """({student id: snapshot}, [the students who get none, and why]) of a secondary class at the
    end of the year, without those in `done`. `elsewhere`: {student id: the class of their live
    card}. The caller holds the classes' lock."""
    first, last = terms[0], terms[-1]
    results = class_results(request, last, klass)
    rows = [s for s in results["students"] if s["year"] is not None and s["id"] not in done]
    ids = [row["id"] for row in rows]
    came_from = first_classes(first, ids)
    before = {}
    for other in SchoolClass.objects.filter(pk__in=set(came_from.values())).select_related(
        "grade__level", "school_year"
    ):
        if other.grade.level.kind not in SECONDARY:  # no learning there, but a lock
            locked = semester_is_locked(klass.school_id, other.pk, first.pk)
            before[other.pk] = {"locked": locked, "students": {}}
            continue
        found = class_results(request, first, other)
        before[other.pk] = {**found, "students": {s["id"]: s for s in found["students"]}}
    ready, not_made = [], []
    for row in rows:
        semester_1 = before.get(came_from.get(row["id"]))
        if other := elsewhere.get(row["id"]):
            reason = {"reason": "card_in_other_class", "card_class": other}
            not_made.append({**row, **row["year"], **reason})
        elif reason := not_final(row["year"], semester_1 is None or semester_1["locked"]):
            not_made.append({**row, **row["year"], "reason": reason})
        else:
            ready.append((row, semester_1))
    if not ready:
        return {}, not_made
    ids = [row["id"] for row, _ in ready]
    students = Student.objects.in_bulk(ids)
    conduct = current_ratings(terms, ids)
    averages = first_averages(results["subjects"], first, last, ids)
    teachers = teachers_of(klass)
    version = AssessmentProfileVersion.in_force_for(klass)
    out = {}
    for row, semester_1 in ready:
        pk = row["id"]
        own = {average["subject"]: average for average in row["averages"]}
        then = semester_1 and semester_1["students"].get(pk)
        content = {
            **heading(request, klass, students[pk], teachers),
            "subjects": [
                {
                    **subject,
                    "teachers": teachers.get(subject["subject"], []),
                    "semester_1": averages.get((subject["subject"], pk)),
                    "semester_2": own[subject["subject"]]["semester"],
                    "year": own[subject["subject"]]["year"],
                }
                for subject in results["subjects"]
            ],
            "semester_1": {
                "learning": then and then["semester"]["learning"],
                "conduct": conduct.get((pk, first.pk)),
            },
            "semester_2": {
                "learning": row["semester"]["learning"],
                "conduct": conduct.get((pk, last.pk)),
            },
            "year": row["year"],
            "profile_version": version,
        }
        out[pk] = SnapshotSerializer(content).data
    return out, not_made


def primary_not_final(year, first_locked):
    """As `not_final`, of a Primary student's year."""
    if year["state"] != "final":
        return "rules" if year["reason"] == "rules" else "rating"
    if ratings.UNAVAILABLE in (year["completion"], year["award"]):
        return "rules"
    return None if first_locked else "first_semester_open"


def primary_snapshots(request, klass, terms, done, elsewhere):
    """As `class_snapshots`, of a Primary class, and [the students of the snapshots whose award
    nobody has decided]. Everything is of the last term's end checkpoint; of semester 1 only the
    lock counts."""
    first, last = terms[0], terms[-1]
    results = primary_results(request, last, klass)
    rows = [s for s in results["students"] if s["year"] is not None and s["id"] not in done]
    came_from = first_classes(first, [row["id"] for row in rows])
    locked = {
        pk: semester_is_locked(klass.school_id, pk, first.pk) for pk in set(came_from.values())
    }
    ready, not_made = [], []
    for row in rows:
        if other := elsewhere.get(row["id"]):
            not_made.append({**row, "reason": "card_in_other_class", "card_class": other})
        elif reason := primary_not_final(row["year"], locked.get(came_from.get(row["id"]), True)):
            not_made.append({**row, "reason": reason})
        else:
            ready.append(row)
    if not ready:
        return {}, not_made, []
    ids = [row["id"] for row in ready]
    students = Student.objects.in_bulk(ids)
    traits = current_traits(last, TraitRating.Checkpoint.END_TERM, ids)
    # shortcut: one query per subject, never per student, as `primary_results`
    comments = {s["subject"]: current_comments(s["gradebook"]) for s in results["subjects"]}
    teachers = teachers_of(klass)
    version = AssessmentProfileVersion.in_force_for(klass)
    out = {}
    for row in ready:
        pk = row["id"]
        subjects = []
        for subject, own in zip(results["subjects"], row["subjects"], strict=True):
            comment = comments[subject["subject"]].get(pk)
            tested = subject["subject"] in results["tested"]
            subjects.append(
                {
                    **subject,
                    "teachers": teachers.get(subject["subject"], []),
                    "level": own[END_LEVEL],
                    "test": own[END_TEST] if tested else None,
                    "comment": comment.text if comment else "",
                    "carried": not own["carried"].isdisjoint(
                        {END_LEVEL, END_TEST} if tested else {END_LEVEL}
                    ),
                }
            )
        content = {
            "form": "primary",
            **heading(request, klass, students[pk], teachers),
            "subjects": subjects,
            "traits": [{**t, "level": traits[pk].levels[t["code"]]} for t in results["traits"]],
            "qualities_comment": traits[pk].qualities_comment,
            "competencies_comment": traits[pk].competencies_comment,
            "year": row["year"],
            "profile_version": version,
        }
        out[pk] = PrimarySnapshotSerializer(content).data
    return out, not_made, [row for row in ready if row["year"]["award_undecided"]]
