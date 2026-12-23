"""The annual rating, completion and official award of one Primary student (Circular 27/2020 Art.
9.2.a, 11 and 13, docs/slices/2-slice-3.md), pure: no ORM and no clock. Every condition comes from
the profile version's `rules` (ADR 0006); a version lacking a key gives `unavailable`, never a
guess. Never stored."""

from .ratings import LACKING, UNAVAILABLE, reaches

INSUFFICIENT = "insufficient"  # a level, a trait or a test score is missing


def annual(rules, levels, traits, tests):
    """The first rating, best first, whose conditions all hold. All of the end of the year: `levels`
    of every counted subject, `traits` by code, `tests` the score of every subject that has a test
    (P2); None is a missing one. A class with no level or no test is not fully set up (P9)."""
    try:
        given = [traits.get(trait["code"]) for trait in rules["traits"]]
        conditions = [
            (rating["code"], None)
            if rating.get("otherwise")
            else (rating["code"], (rating["subjects"], rating["traits"], rating["tests_at_least"]))
            for rating in rules["annual_ratings"]
        ]
    except LACKING:
        return UNAVAILABLE
    if not levels or not tests or None in (*levels, *given, *tests):
        return INSUFFICIENT
    for code, condition in conditions:
        if condition is None:
            return code
        subject_levels, trait_levels, floor = condition
        if (
            all(level in subject_levels for level in levels)
            and all(level in trait_levels for level in given)
            and all(reaches(score, floor) for score in tests)
        ):
            return code
    return UNAVAILABLE


def completion(rules, rating, last_grade_of_level):
    """`promoted`, `completed` (Primary) in its last Grade, or `pending`: never "held back" (P4)."""
    try:
        codes = [entry["code"] for entry in rules["annual_ratings"]]  # best first
        completed = codes.index(rating) <= codes.index(rules["completion_min"])
    except LACKING:
        return UNAVAILABLE
    if not completed:
        return "pending"
    return "completed" if last_grade_of_level else "promoted"


def award(rules, rating, given):
    """The code of the official award of the rating, or None. An `entered` one needs `given`: the
    class's recognition, entered by its homeroom teacher (P5)."""
    try:
        titles = [(t["code"], t["rating"], t.get("entered", False)) for t in rules["awards"]]
    except LACKING:
        return UNAVAILABLE
    return next(
        (code for code, needed, entered in titles if needed == rating and (given or not entered)),
        None,
    )
