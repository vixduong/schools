"""The learning rating, promotion and official award of one student (Circular 22/2021 Art. 9.2, 9.3,
12 and 15, docs/slices/1b-slice-4.md), pure: no ORM and no clock. Every threshold comes from the
profile version's `rules` (ADR 0006); a version lacking a key gives `unavailable`, never a guess,
so every key is read even when an earlier level already fits. Never stored."""

from decimal import Decimal

UNAVAILABLE = "unavailable"
FEW_SCORED = "few_scored"  # too few scored subjects to judge: no level
LACKING = (KeyError, TypeError, ValueError)  # how a version without a key, or none, shows


def reaches(value, threshold):
    """Compared as decimals: the rules' JSON numbers are floats."""
    return value >= Decimal(str(threshold))


def enough(scored, condition):
    """At least `subjects` of the scored averages reach `score`; None is no condition."""
    return condition is None or (
        sum(reaches(value, condition["score"]) for value in scored) >= condition["subjects"]
    )


def scored_values(subjects):
    return [value for assessment, value in subjects if assessment == "scored"]


def level_index(levels, subjects):
    """The first level, best first, whose conditions all hold."""
    scored = scored_values(subjects)
    failed = sum(assessment != "scored" and value != "pass" for assessment, value in subjects)

    def holds(level):
        if level.get("otherwise"):
            return True
        floors = (level["every_scored_at_least"], level["no_scored_below"])
        return all(
            [
                failed <= level["comment_subjects_not_passed_max"],
                enough(scored, level["scored_at_least"]),
                *(reaches(v, floor) for floor in floors if floor is not None for v in scored),
            ]
        )

    return [holds(level) for level in levels].index(True)


def scheme_level(levels, subjects, conduct, conducts):
    """The name of the first level of a School's own scheme, best first, that `subjects` and
    `conduct` meet, or None. The conditions on the subjects are read as a profile level's are,
    with no floor, no catch-all and no lift; None is no condition. `conducts`: best first."""
    for level in levels:
        cap, minimum = level["comment_subjects_not_passed_max"], level["conduct_min"]
        asked = {
            **level,
            "no_scored_below": None,
            "comment_subjects_not_passed_max": len(subjects) if cap is None else cap,
        }
        behaved = minimum is None or conducts.index(conduct) <= conducts.index(minimum)
        if behaved and level_index([asked, {"otherwise": True}], subjects) == 0:
            return level["name"]
    return None


def learning(rules, subjects):
    """(level, lifted) from `subjects`, (assessment, average or `pass`/`fail`) of each. Lifted
    (Art. 9.3): without one single subject the level is a reference at least `min_drop` better.
    `FEW_SCORED` instead of a level with fewer scored subjects than a level counts, which says the
    class's set-up is incomplete; the lift's evaluations without one subject are not held to it."""
    try:
        levels, lift = rules["learning_ratings"], rules["learning_lift"]
        codes = [level["code"] for level in levels]
        references = [codes.index(code) for code in lift["references"]]
        min_drop, steps = lift["min_drop"], lift["raise"]
        actual = level_index(levels, subjects)
        others = [
            level_index(levels, subjects[:i] + subjects[i + 1 :]) for i in range(len(subjects))
        ]
        conditions = [level["scored_at_least"] for level in levels if not level.get("otherwise")]
        needed = max((c["subjects"] for c in conditions if c is not None), default=0)
    except LACKING:
        return UNAVAILABLE, False
    if not subjects or len(scored_values(subjects)) < needed:
        return FEW_SCORED, False
    lifted = any(other in references and actual - other >= min_drop for other in others)
    return codes[actual - steps if lifted else actual], lifted


def promotion(rules, learning, conduct, absent_sessions, last_grade_of_level):
    """(result, reasons): `promoted`, `completed` in a Level's last Grade, or `pending` with every
    failing condition (Art. 12; never "held back", O3). `conduct` is the year's, after its
    exception."""
    try:
        minimum = rules["promotion"]
        learned = [level["code"] for level in rules["learning_ratings"]]  # best first
        behaved = rules["conduct"]["levels"]
        met = {
            "learning": learned.index(learning) <= learned.index(minimum["learning_min"]),
            "conduct": behaved.index(conduct) <= behaved.index(minimum["conduct_min"]),
            "absence": absent_sessions <= minimum["absent_sessions_max"],
        }
    except LACKING:
        return UNAVAILABLE, []
    reasons = [name for name, holds in met.items() if not holds]
    if reasons:
        return "pending", reasons
    return ("completed" if last_grade_of_level else "promoted"), []


def award(rules, learning, conduct, subjects):
    """The code of the best official award earned (Art. 15; the year's results only), or None."""
    scored = scored_values(subjects)
    try:
        earned = [
            (
                title["code"],
                all(
                    [
                        learning == title["learning"],
                        conduct == title["conduct"],
                        enough(scored, title["scored_at_least"]),
                    ]
                ),
            )
            for title in rules["awards"]
        ]
    except LACKING:
        return UNAVAILABLE
    return next((code for code, holds in earned if holds), None)
