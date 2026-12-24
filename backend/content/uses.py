"""What a document names by id: may whoever saves it use it, and which version uses what."""

from collections.abc import Callable, Iterable

from django.db.models import Model, QuerySet

from .models import STORED, Stored
from .schema import Document, file_formats, uses


def missing_use(
    documents: Iterable[Document], readable: Callable[[str], QuerySet[Stored]]
) -> str | None:
    """The code of a refusal, if the documents name what is not in `readable` (of a kind of
    `STORED`), or a file of another format than they say. The same words for what the member may
    not read and for what does not exist."""
    documents = list(documents)
    for kind in STORED:
        named = set().union(*(uses(document)[kind] for document in documents))
        if not named:
            continue
        rows = readable(kind).filter(pk__in=named)
        missing = named - set(rows.values_list("pk", flat=True))
        if kind == "file" and not missing:
            said = set().union(*map(file_formats, documents))
            missing = said - set(rows.values_list("pk", "format"))
        if missing:
            return f"{kind}_not_found"
    return None


def write_uses(
    tables: dict[str, type[Model]], version: Model, documents: Iterable[Document]
) -> None:
    """Which images, figures and files the version uses, in the `tables` of its app."""
    documents = list(documents)
    for kind, table in tables.items():
        named = set().union(*(uses(document)[kind] for document in documents))
        table.objects.bulk_create(
            table(school_id=version.school_id, version=version, **{f"{kind}_id": pk})
            for pk in sorted(named)
        )
