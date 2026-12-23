"""The pure Primary ratings (`grades/primary_ratings.py`) against the plan's fixture table
(docs/slices/2-slice-3.md § Fixture, in `fixtures/primary_ratings_cases.json`), with no database."""

import copy
import importlib
import json
from decimal import Decimal
from pathlib import Path

import pytest

from grades.primary_ratings import INSUFFICIENT, annual, award, completion
from grades.ratings import UNAVAILABLE

FIXTURE = Path(__file__).parent / "fixtures" / "primary_ratings_cases.json"
CASES = {case["id"]: case for case in json.loads(FIXTURE.read_text())["cases"]}
LEVELS = {"T": "well_done", "H": "done", "C": "not_done", None: None}


@pytest.fixture(autouse=True)
def _as_app_role():
    """Overrides the gradebook conftest's: these tests need no database."""


def circular_rules():
    """The Circular 27/2020 rules as the migrations seed them (schools 0014, 0016, 0017)."""
    seed, traits, rated = (
        importlib.import_module(f"schools.migrations.{name}")
        for name in (
            "0014_primary_profile_and_subject_codes",
            "0016_primary_profile_traits",
            "0017_primary_profile_ratings",
        )
    )
    # whole: it shares the migrations' dicts, and tests change them
    return copy.deepcopy({**seed.RULES, **traits.TRAITS, **rated.RATINGS})


def given(case, rules):
    """(levels, traits, tests) of a case, as `annual` takes them."""
    changed = case.get("traits", {})
    traits = dict.fromkeys((t["code"] for t in rules["traits"]), changed.get("all", "good"))
    if "one" in changed:
        traits["honesty"] = changed["one"]
    tests = [None if score is None else Decimal(score) for score in case["tests"]]
    return [LEVELS[level] for level in case["levels"]], traits, tests


def rated(name, rules=None):
    rules = rules or circular_rules()
    return annual(rules, *given(CASES[name], rules))


@pytest.mark.parametrize("case", CASES.values(), ids=[f"case_{name}" for name in CASES])
def test_the_rating_the_completion_and_the_award_match(case):
    rules, expected = circular_rules(), case["expected"]
    rating = annual(rules, *given(case, rules))
    assert rating == expected["rating"]
    if "completion" in expected:
        last_grade = case.get("grade", 4) == 5
        assert completion(rules, rating, last_grade) == expected["completion"]
    if "award" in expected:
        assert award(rules, rating, given=False) == expected["award"]


@pytest.mark.parametrize("case", CASES.values(), ids=[f"case_{name}" for name in CASES])
def test_the_order_of_the_subjects_changes_nothing(case):
    rules = circular_rules()
    levels, traits, tests = given(case, rules)
    assert annual(rules, levels[::-1], traits, tests[::-1]) == case["expected"]["rating"]


@pytest.mark.parametrize("at", range(15))
def test_each_of_the_fifteen_traits_counts(at):
    rules = circular_rules()
    levels, traits, tests = given(CASES["A"], rules)
    code = rules["traits"][at]["code"]
    assert annual(rules, levels, {**traits, code: "met"}, tests) == "done"
    assert annual(rules, levels, {**traits, code: "needs_effort"}, tests) == "not_done"
    del traits[code]
    assert annual(rules, levels, traits, tests) == INSUFFICIENT


def test_a_student_with_no_level_at_all_is_insufficient():
    rules = circular_rules()
    _, traits, tests = given(CASES["A"], rules)
    assert annual(rules, [], traits, tests) == INSUFFICIENT


@pytest.mark.parametrize(
    ("rating", "in_grade_4", "in_grade_5"),
    [
        ("excellent", "promoted", "completed"),
        ("well_done", "promoted", "completed"),
        ("done", "promoted", "completed"),
        ("not_done", "pending", "pending"),
    ],
)
def test_who_is_rated_at_least_done_has_completed_the_programme(rating, in_grade_4, in_grade_5):
    rules = circular_rules()
    assert completion(rules, rating, False) == in_grade_4
    assert completion(rules, rating, True) == in_grade_5


@pytest.mark.parametrize(
    ("rating", "by_itself", "when_given"),
    [
        ("excellent", "excellent", "excellent"),
        ("well_done", None, "outstanding"),  # P5: only when it is entered
        ("done", None, None),
        ("not_done", None, None),
    ],
)
def test_an_award_follows_the_rating_and_one_of_them_is_entered(rating, by_itself, when_given):
    rules = circular_rules()
    assert award(rules, rating, given=False) == by_itself
    assert award(rules, rating, given=True) == when_given


def without(path):
    rules = holder = circular_rules()
    for step in path[:-1]:
        holder = holder[step]
    del holder[path[-1]]
    return rules


def paths(*found):
    return pytest.mark.parametrize("path", found, ids=lambda p: "/".join(map(str, p)))


@paths(
    ("annual_ratings",),
    ("annual_ratings", 0, "code"),
    ("annual_ratings", 2, "subjects"),
    ("annual_ratings", 2, "traits"),
    ("annual_ratings", 2, "tests_at_least"),
)
def test_a_version_lacking_a_key_gives_no_rating(path):
    """Even for a student the first rating already fits (case A)."""
    assert rated("A", without(path)) == UNAVAILABLE


def test_a_version_without_the_last_rating_or_the_traits_gives_no_rating():
    assert rated("H", without(("annual_ratings", 3))) == UNAVAILABLE
    levels, traits, tests = given(CASES["A"], circular_rules())
    assert annual(without(("traits",)), levels, traits, tests) == UNAVAILABLE


@paths(("completion_min",), ("annual_ratings",))
def test_a_version_lacking_a_key_gives_no_completion(path):
    assert completion(without(path), "done", False) == UNAVAILABLE


@paths(("awards",), ("awards", 1, "code"), ("awards", 1, "rating"))
def test_a_version_lacking_a_key_gives_no_award_verdict(path):
    """Not None, which says the student has no award."""
    assert award(without(path), "excellent", given=False) == UNAVAILABLE


def test_no_version_at_all_is_unavailable():
    levels, traits, tests = given(CASES["A"], circular_rules())
    assert annual(None, levels, traits, tests) == UNAVAILABLE
    assert completion(None, "done", False) == UNAVAILABLE
    assert award(None, "excellent", given=True) == UNAVAILABLE


def test_the_thresholds_come_from_the_rules():
    rules = circular_rules()
    rules["annual_ratings"][0]["tests_at_least"] = 8
    assert rated("B", rules) == "excellent"
