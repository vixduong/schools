"""How an objective question is marked (docs/phase-3.md Q1, Q2, Q6): pure, and it never raises, for
what fails here would keep an attempt from ending."""

import re
import unicodedata
from decimal import Decimal

from .models import QuestionVersion

Kind = QuestionVersion.Kind
# Of the points, by how many of the four statements are right (Q2).
TRUE_FALSE_SHARES = [Decimal(share) for share in ("0", "0.1", "0.25", "0.5", "1")]
# ASCII digits, and an exponent short enough to work with.
NUMBER = re.compile(r"[+-]?([0-9]+(\.[0-9]*)?|\.[0-9]+)(e[+-]?[0-9]{1,3})?", re.IGNORECASE)


def _read(text: str, match_case: bool) -> Decimal | str:
    """A short answer to compare: a number by its value, anything else by its letters. "," and "."
    are both the decimal point."""
    text = unicodedata.normalize("NFC", text).strip().replace(",", ".")
    if NUMBER.fullmatch(text):
        return Decimal(text)
    return text if match_case else unicodedata.normalize("NFC", text.casefold())


def share(kind: str, key: dict, given) -> Decimal | None:
    """The part of the points, 0 to 1, that `given` (`AttemptAnswer.answer`; None: unanswered) earns
    by `key` (`QuestionVersion.answer`); None for a written answer, which a teacher marks."""
    if kind == Kind.WRITTEN:
        return None
    if given is None:
        return Decimal(0)
    if kind == Kind.TRUE_FALSE:
        truth = key["statements"]
        return TRUE_FALSE_SHARES[sum(given.get(pk) is value for pk, value in truth.items())]
    if kind == Kind.SINGLE_CHOICE:
        return Decimal(given == key["option"])
    match_case = key["match_case"]
    accepted = [_read(text, match_case) for text in key["accepted"]]
    return Decimal(_read(given, match_case) in accepted)
