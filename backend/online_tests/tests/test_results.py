"""What marks come to, worked out by hand before the code (docs/slices/3-slice-4.md, Q7 and Q8)."""

from decimal import Decimal

import pytest

from online_tests.results import counting, result_of

# (points of the questions, total points of the test, the result), each with its sum by hand.
RESULTS = [
    (["2.25"], "10", "2.3"),  # half up, not to the even digit
    (["2.2499"], "10", "2.2"),
    (["7.949"], "10", "7.9"),
    (["7.9499"], "10", "7.9"),  # rounded once: by way of 7.95 it would be 8.0
    (["7.95"], "10", "8.0"),
    (["1", "0", "0"], "3", "3.3"),  # 3.333...
    (["1", "1", "0"], "3", "6.7"),  # 6.666...
    (["1", "1", "1"], "3", "10.0"),
    (["0", "0"], "3", "0.0"),
    (["1.785"], "3", "6.0"),  # 5.95
    (["1.7849"], "3", "5.9"),  # 5.9496...
    (["31"], "39", "7.9"),  # 7.94871...
    (["0.9"], "4", "2.3"),  # 2.25
    (["6.36"], "8", "8.0"),  # 7.95
    (["0.0125"], "0.05", "2.5"),  # a quarter of the least points
    (["0.0125", "0.0125", "0.0125"], "0.15", "2.5"),
    (["0.05", "2", "1.5", "0"], "6.55", "5.4"),  # 3.55 / 6.55 = 0.541984...
    (["0.05", "0.2", "1.5", "1.25"], "6.55", "4.6"),  # 3.00 / 6.55 = 0.458015...
    (["33.33", "33.33", "12.83"], "100", "7.9"),  # 79.49 of 100: 7.949
]


@pytest.mark.parametrize(("points", "total", "expected"), RESULTS)
def test_the_result_is_on_ten_with_one_decimal_rounded_once(points, total, expected):
    result = result_of(sum(map(Decimal, points)), Decimal(total))
    assert (type(result), str(result)) == (Decimal, expected)


# Finished attempts as (points of what is marked, points of what is not) -> which one counts.
COUNTING = {
    "one": ([("5", "0")], 0),
    "the best of three": ([("5", "0"), ("8", "0"), ("6", "0")], 1),
    "the first of two alike": ([("8", "0"), ("8", "0")], 0),
    "none": ([], None),
    "one that waits": ([("0", "3")], None),
    "one that waits could be better": ([("5", "0"), ("4", "1.01")], None),
    "one that waits could be as good": ([("5", "0"), ("4", "1")], 0),
    "one that waits cannot be better": ([("8", "0"), ("4", "3")], 0),
    "one that waits is better already": ([("8", "0"), ("9", "3")], None),
}


@pytest.mark.parametrize(("sittings", "expected"), COUNTING.values(), ids=COUNTING)
def test_the_best_attempt_counts_unless_one_that_waits_could_be_better(sittings, expected):
    pairs = [(Decimal(points), Decimal(waiting)) for points, waiting in sittings]
    assert counting(pairs) == expected
