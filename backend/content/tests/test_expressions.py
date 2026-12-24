"""The grammar of a function graph (content/expressions.py). The cases are the browser's too."""

import json
import math
from pathlib import Path

import pytest

from content.checks import InvalidDocument
from content.expressions import parse

CASES = json.loads((Path(__file__).parent / "expression_cases.json").read_text())
SLIDERS = CASES["sliders"]
CALLS = {
    "+": lambda a, b: a + b,
    "-": lambda a, b=None: -a if b is None else a - b,
    "*": lambda a, b: a * b,
    "/": lambda a, b: a / b,
    "^": math.pow,
    **{name: getattr(math, name) for name in ("sin", "cos", "tan", "sqrt", "exp")},
    "abs": abs,
    "ln": math.log,
    "log": math.log10,
}


def value(tree, names):
    if isinstance(tree, float):
        return tree
    if isinstance(tree, str):
        return float(names[tree])
    found = CALLS[tree[0]](*(value(part, names) for part in tree[1:]))
    if not math.isfinite(found):
        raise OverflowError
    return found


@pytest.mark.parametrize("case", CASES["accepted"], ids=lambda c: c["text"][:40])
def test_an_expression_of_the_grammar_has_its_value(case):
    tree = parse(case["text"], set(SLIDERS))
    for x, expected in zip(CASES["points"], case["values"], strict=True):
        try:
            found = value(tree, {**SLIDERS, "x": x})
        except (ZeroDivisionError, ValueError, OverflowError):
            found = None
        assert found == (expected if expected is None else pytest.approx(expected)), x


@pytest.mark.parametrize("text", [*CASES["refused"], None, 1, ["x"]], ids=lambda t: ascii(t)[:40])
def test_what_is_not_of_the_grammar_is_refused(text):
    with pytest.raises(InvalidDocument) as refused:
        parse(text, set(SLIDERS))
    assert refused.value.code in ("bad_expression", "bad_character", "malformed")


def test_a_slider_is_known_only_when_it_is_there():
    parse("a", {"a"})
    with pytest.raises(InvalidDocument, match="bad_expression"):
        parse("a", set())


def test_a_long_text_is_refused_before_it_is_read(monkeypatch):
    monkeypatch.setattr("content.expressions.TOKEN", None)
    with pytest.raises(InvalidDocument, match="bad_expression"):
        parse("(" * 1_000_000, set())
