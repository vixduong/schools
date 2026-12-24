"""How an objective question is marked (docs/phase-3.md Q1, Q2, Q6), written before `marking.py`."""

import unicodedata
from decimal import Decimal

import pytest

from online_tests.marking import share


def test_a_single_choice_is_all_or_nothing():
    key = {"option": "bbbbbbbb"}
    assert share("single_choice", key, "bbbbbbbb") == 1
    for given in ("aaaaaaaa", "", None):
        assert share("single_choice", key, given) == 0, given


KEY = {"statements": {"aaaaaaaa": True, "bbbbbbbb": False, "cccccccc": True, "dddddddd": False}}


@pytest.mark.parametrize(
    ("right", "points"), [(0, "0"), (1, "0.1"), (2, "0.25"), (3, "0.5"), (4, "1")]
)
def test_true_or_false_gives_a_share_by_the_right_statements(right, points):
    truth = KEY["statements"]
    ids = list(truth)
    wrong = {pk: truth[pk] if at < right else not truth[pk] for at, pk in enumerate(ids)}
    unanswered = {pk: truth[pk] for pk in ids[:right]}
    for given in (wrong, unanswered):
        assert share("true_false", KEY, given) == Decimal(points), given


def test_nothing_said_of_the_statements_is_nothing():
    assert share("true_false", KEY, None) == share("true_false", KEY, {}) == 0


# (accepted, given, right without case, right with case)
SHORT = [
    ("1,5", "1.5", True, True),
    ("1.5", " 1,50 ", True, True),
    ("0", "-0", True, True),
    ("0", "0,00", True, True),
    ("1000", "1e3", True, True),
    ("1000", "1E+3", True, True),
    ("0.5", ".5", True, True),
    ("5", "+5", True, True),
    ("5", "05.", True, True),
    ("1000", "1.000", False, False),  # "." and "," are the decimal point, never thousands
    ("5", "5 cm", False, False),
    ("5 cm", "5", False, False),
    ("5,0 cm", " 5.0 cm\n", True, True),
    ("5.0 cm", "5 cm", False, False),  # with a unit it is a text
    ("5 cm", "5 CM", True, False),
    ("Co", "CO", True, False),
    ("Co", "Co", True, True),
    ("điện phân", "Điện Phân", True, False),
    ("điện phân", unicodedata.normalize("NFD", "điện phân"), True, True),  # typed on a Mac
    ("điện phân", "dien phan", False, False),
    ("điện phân", "điệnphân", False, False),
    ("0", "", False, False),
    ("x", None, False, False),
    ("nan", "NaN", True, False),  # a word
    ("1", "sNaN", False, False),
    ("1", "Infinity", False, False),
    ("1", "1_0", False, False),
    ("3", "٣", False, False),
    ("1", "1e999999999999", False, False),
    ("1e999", "1E999", True, True),
    ("1,2,3", "1.2.3", True, True),
]


@pytest.mark.parametrize(("accepted", "given", "loose", "strict"), SHORT, ids=str)
def test_a_short_answer(accepted, given, loose, strict):
    for match_case, right in ((False, loose), (True, strict)):
        key = {"accepted": ["không phải", accepted], "match_case": match_case}
        assert share("short_answer", key, given) == int(right), match_case


def test_a_written_answer_is_not_marked_by_the_app():
    assert share("written", {}, "Bài làm") is None


@pytest.mark.parametrize("given", ["1" * 20_000, "9" * 200 + "e999", "\U0001f600" * 200, "e", "."])
def test_nothing_typed_stops_the_marking(given):
    """What fails here would keep an attempt from ever ending."""
    key = {"accepted": ["1", "e999", "9" * 100], "match_case": False}
    assert share("short_answer", key, given) == 0
