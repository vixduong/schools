"""The year's conduct rating (Circular 22/2021 Art. 8 and 13, docs/slices/1b-slice-3.md), pure: no
ORM and no clock. The table comes from the profile version's `rules` (ADR 0006); a version
without it gives `unavailable` (reason `rules`), never a guess. Never stored."""

FAILED = "fail"


def year(rules, terms_in_year, first, second, exception):
    """(level, state, reason, excepted). `first` and `second`: the semesters' levels (None when
    not rated). `exception`: the level of the current conduct exception, or None; the caller passes
    only one entered after the current rating of `second`. It applies only when the table gives
    `fail` (Art. 13), and `excepted` says it did."""
    if terms_in_year != 2:
        return None, "unavailable", "terms", False
    try:
        table = rules["conduct"]["year"]
        level = table[second][first] if first and second else None
    except (KeyError, TypeError):
        return None, "unavailable", "rules", False
    if level is None:
        return None, "missing", "no_second" if first else "no_first", False
    if level == FAILED and exception is not None:
        return exception, "final", None, True
    return level, "final", None, False
