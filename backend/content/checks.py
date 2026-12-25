"""What every part of a document is checked with. Pure."""

import re
import unicodedata

MAX_ID = 2**63 - 1  # a bigint
MAX_NUMBER = 1e6
MAX_TEXT_LENGTH = 100

# The letters among what Unicode says to show as nothing (Default_Ignorable_Code_Point).
FILLERS = (
    "\N{HANGUL FILLER}\N{HANGUL CHOSEONG FILLER}"
    "\N{HANGUL JUNGSEONG FILLER}\N{HALFWIDTH HANGUL FILLER}"
)
SURROGATE = re.compile("[\U0000d800-\U0000dfff]")


class InvalidDocument(Exception):
    """A document that is not on the list; `code` says why."""

    def __init__(self, code: str):
        super().__init__(code)
        self.code = code


def check_characters(value: str) -> None:
    """Postgres stores neither a NUL nor half of a surrogate pair."""
    if "\x00" in value or SURROGATE.search(value):
        raise InvalidDocument("bad_character")


def check_string(value) -> str:
    if not isinstance(value, str):
        raise InvalidDocument("malformed")
    check_characters(value)
    return value


def check_filled(value) -> str:
    if not check_string(value).strip():
        raise InvalidDocument("malformed")
    return value


def check_row_id(value) -> None:
    # `type`, not `isinstance`: True is an int.
    if type(value) is not int or not 1 <= value <= MAX_ID:
        raise InvalidDocument("malformed")


def check_number(value) -> None:
    # The comparison is false for NaN and the infinities, and takes an int of any size.
    if type(value) not in (int, float) or not -MAX_NUMBER <= value <= MAX_NUMBER:
        raise InvalidDocument("malformed")


def check_choice(value, choices: set[str]) -> None:
    if not isinstance(value, str) or value not in choices:
        raise InvalidDocument("malformed")


def check_keys(value, keys: set[str], optional: frozenset[str] = frozenset()) -> None:
    """An object with every one of these keys and no other than the `optional` ones."""
    if not isinstance(value, dict):
        raise InvalidDocument("malformed")
    if value.keys() - keys - optional:
        raise InvalidDocument("unknown_attribute")
    if keys - value.keys():
        raise InvalidDocument("malformed")


def check_plain(value) -> None:
    """A few words drawn in a picture by another library, which may read markup in them: letters,
    marks, digits, punctuation, symbols and the space, and nothing that is or folds to a tag, an
    entity or an escape."""
    text = check_string(value)
    if (
        len(text) > MAX_TEXT_LENGTH
        or not all(c == " " or unicodedata.category(c)[0] in "LMNPS" for c in text)
        or not set(FILLERS).isdisjoint(text)
        or not set("<>&\\").isdisjoint(unicodedata.normalize("NFKC", text))
    ):
        raise InvalidDocument("bad_text")
