"""The pure ratings (`grades/ratings.py`) against the plan's fixture table
(docs/slices/1b-slice-4.md § Fixture, in `fixtures/ratings_cases.json`), with no database. The
absence rows need marks: they are in `test_class_results.py`."""

import copy
import importlib
import json
from decimal import Decimal
from pathlib import Path

import pytest

from grades import conduct, ratings
from grades.results_data import LAST_GRADES, year_verdict

CASES = json.loads((Path(__file__).parent / "fixtures" / "ratings_cases.json").read_text())


@pytest.fixture(autouse=True)
def _as_app_role():
    """Overrides the gradebook conftest's: these tests need no database."""


def circular_rules():
    """The Circular 22/2021 rules as the migrations seed them (schools 0004, 0007, 0012, 0013)."""
    seed, start, conducts, rated = (
        importlib.import_module(f"schools.migrations.{name}")
        for name in (
            "0004_seed_secondary_assessment_profile",
            "0007_secondary_profile_from_2024",
            "0012_secondary_profile_conduct",
            "0013_secondary_profile_ratings",
        )
    )
    rules = rated.with_ratings({**seed.RULES, **start.ADDED, "conduct": conducts.CONDUCT})
    return copy.deepcopy(rules)  # whole: it shares the migration's dicts, and tests delete keys


def subjects(case):
    scored = [("scored", Decimal(value)) for value, count in case["scored"] for _ in range(count)]
    return scored + [("comment_only", result) for result in case["comments"]]


def by_id(cases):
    return pytest.mark.parametrize("case", cases, ids=[f"case_{c['id']}" for c in cases])


def case_of(name):
    return next(c for c in CASES["learning"] if c["id"] == name)


@by_id(CASES["learning"])
def test_the_learning_rating_and_the_award_match(case):
    rules, given, expected = circular_rules(), subjects(case), case["expected"]
    level, lifted = ratings.learning(rules, given)
    assert level == expected["level"]
    assert lifted == expected.get("lifted", lifted)
    if "exception" in case:  # no official award in a year with a conduct exception
        year, state, _, excepted = conduct.year(
            rules, 2, "good", case["conduct"], case["exception"]
        )
        verdict = year_verdict(
            rules,
            given,
            {"state": "final", "level": level},
            {"level": year, "state": state, "exception": {"level": year} if excepted else None},
            0,
            False,
        )
        assert (excepted, verdict["promotion"]["result"]) == (True, "promoted")
        assert verdict["award"] == expected["award"]
    elif "award" in expected:
        assert ratings.award(rules, level, case["conduct"], given) == expected["award"]


@by_id(CASES["learning"])
def test_the_order_of_the_subjects_changes_nothing(case):
    rules, given = circular_rules(), subjects(case)
    assert ratings.learning(rules, given[::-1]) == ratings.learning(rules, given)
    assert ratings.learning(rules, given)[0] == case["expected"]["level"]


@by_id(CASES["promotion"])
def test_the_promotion_matches(case):
    rules = circular_rules()
    level = case["conduct"]
    if "exception" in case:  # slice 3: it replaces a failed year
        level, *_ = conduct.year(rules, 2, "good", case["conduct"], case["exception"])
    got = ratings.promotion(
        rules, case["learning"], level, case["absent_sessions"], case["grade"] in LAST_GRADES
    )
    assert got == (case["expected"]["result"], case["expected"]["reasons"])


def without(path):
    rules = holder = circular_rules()
    for step in path[:-1]:
        holder = holder[step]
    del holder[path[-1]]
    return rules


def paths(*given):
    return pytest.mark.parametrize("path", given, ids=lambda p: "/".join(map(str, p)))


@paths(
    ("learning_ratings",),
    ("learning_ratings", 0, "code"),
    ("learning_ratings", 2, "comment_subjects_not_passed_max"),
    ("learning_ratings", 2, "every_scored_at_least"),
    ("learning_ratings", 2, "scored_at_least"),
    ("learning_ratings", 2, "no_scored_below"),
    ("learning_ratings", 0, "scored_at_least", "subjects"),
    ("learning_lift",),
    ("learning_lift", "references"),
    ("learning_lift", "min_drop"),
    ("learning_lift", "raise"),
)
def test_a_version_lacking_a_key_gives_no_learning_rating(path):
    """Even for a student the first level already fits (case A)."""
    assert ratings.learning(without(path), subjects(case_of("A"))) == ("unavailable", False)


def test_the_count_of_scored_subjects_a_rating_needs_comes_from_the_rules():
    rules = circular_rules()
    for level in rules["learning_ratings"][:-1]:
        level["scored_at_least"]["subjects"] = 5
    assert ratings.learning(rules, subjects(case_of("V"))) == ("good", False)


def test_rules_without_a_count_condition_need_no_number_of_scored_subjects():
    rules = circular_rules()
    for level in rules["learning_ratings"][:-1]:
        level["scored_at_least"] = None
    assert ratings.learning(rules, subjects(case_of("V"))) == ("good", False)


def test_a_version_without_the_last_level_gives_no_learning_rating():
    assert ratings.learning(without(("learning_ratings", 3)), subjects(case_of("N"))) == (
        "unavailable",
        False,
    )


@paths(
    ("promotion",),
    ("promotion", "learning_min"),
    ("promotion", "conduct_min"),
    ("promotion", "absent_sessions_max"),
    ("conduct",),
    ("learning_ratings",),
)
def test_a_version_lacking_a_key_gives_no_promotion(path):
    assert ratings.promotion(without(path), "good", "good", 0, False) == ("unavailable", [])


def test_a_promotion_without_a_count_of_absences_is_unavailable():
    assert ratings.promotion(circular_rules(), "good", "good", None, False) == ("unavailable", [])


@paths(
    ("awards",),
    ("awards", 1, "code"),
    ("awards", 1, "learning"),
    ("awards", 1, "conduct"),
    ("awards", 1, "scored_at_least"),
)
def test_a_version_lacking_a_key_gives_no_award_verdict(path):
    """Not None, which says the student has no award."""
    assert ratings.award(without(path), "good", "good", subjects(case_of("O"))) == "unavailable"


def test_no_version_at_all_is_unavailable():
    given = subjects(case_of("A"))
    assert ratings.learning(None, given) == ("unavailable", False)
    assert ratings.promotion(None, "good", "good", 0, False) == ("unavailable", [])
    assert ratings.award(None, "good", "good", given) == "unavailable"


@pytest.mark.parametrize("failed", [0, 1])
def test_a_scheme_level_caps_the_comment_subjects_not_passed(failed):
    given = [("scored", Decimal("8.0")), ("comment_only", "fail" if failed else "pass")]
    asked = {"every_scored_at_least": 5.0, "scored_at_least": None, "conduct_min": None}
    levels = [
        {**asked, "name": "Một", "comment_subjects_not_passed_max": 0},
        {**asked, "name": "Hai", "comment_subjects_not_passed_max": None},  # any number
    ]
    assert ratings.scheme_level(levels, given, None, ()) == ("Hai" if failed else "Một")
