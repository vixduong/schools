"""The question bank: who reads which question and image, and the one way a version is written."""

import string
import unicodedata
from functools import partial
from itertools import chain

from django.db.models import OuterRef, Q, QuerySet, Subquery
from django.utils.crypto import get_random_string
from rest_framework.exceptions import ValidationError

from content.checks import InvalidDocument, check_characters
from content.models import STORED, Stored
from content.schema import plain_text
from content.uses import missing_use, write_uses
from permissions.actor import Actor
from permissions.engine import visible_subjects

from .models import USED, Question, QuestionVersion

Kind = QuestionVersion.Kind
OPTION_COUNTS = {
    Kind.SINGLE_CHOICE: range(2, 7),
    Kind.TRUE_FALSE: range(4, 5),
    Kind.SHORT_ANSWER: range(1),
    Kind.WRITTEN: range(1),
}
MAX_ACCEPTED = 10
MAX_ACCEPTED_LENGTH = 100


def readable_questions(actor: Actor) -> QuerySet[Question]:
    return Question.objects.filter(subject__in=visible_subjects(actor, "question.view"))


def latest_versions(questions: QuerySet[Question]) -> QuerySet[QuestionVersion]:
    """The version shown of each of these questions."""
    newest = QuestionVersion.objects.filter(question=OuterRef("question")).order_by("-number")
    return QuestionVersion.objects.filter(
        question__in=questions, pk=Subquery(newest.values("pk")[:1])
    )


def readable_stored(actor: Actor, kind: str) -> QuerySet[Stored]:
    """What `actor` uploaded of a kind of `STORED`, and what any version of a question they may
    read uses."""
    used = USED[kind].objects.filter(version__question__in=readable_questions(actor))
    return STORED[kind].objects.filter(
        Q(uploaded_by=actor.membership) | Q(pk__in=used.values(kind))
    )


def folded(text: str) -> str:
    """As it is searched: no case, no accents ("Điện phân" and "dien phan"), single spaces."""
    # Taken apart first: "℃" has no case of its own, the "°C" inside it has.
    letters = unicodedata.normalize("NFKD", text).casefold().replace("đ", "d")
    kept = "".join(c for c in letters if not unicodedata.combining(c))
    return " ".join(kept.split())


def _accepted(value) -> str | None:
    """An accepted short answer as it is kept, or None."""
    if not isinstance(value, str) or not 1 <= len(value.strip()) <= MAX_ACCEPTED_LENGTH:
        return None
    try:
        check_characters(value)
    except InvalidDocument:
        return None
    return value.strip()


def fitted_answer(kind: str, ids: dict[str, str], answer) -> dict | None:
    """`answer` in the shape of its kind (`QuestionVersion`) with the options' new ids, or None.
    The trigger `questionversion_answer_fits` holds the same."""
    if not isinstance(answer, dict):
        return None
    if kind == Kind.SINGLE_CHOICE and answer.keys() == {"option"}:
        right = answer["option"]
        if isinstance(right, str) and right in ids:
            return {"option": ids[right]}
    if kind == Kind.TRUE_FALSE and answer.keys() == {"statements"}:
        given = answer["statements"]
        if (
            isinstance(given, dict)
            and given.keys() == ids.keys()
            and all(isinstance(value, bool) for value in given.values())
        ):
            return {"statements": {ids[pk]: value for pk, value in given.items()}}
    if kind == Kind.SHORT_ANSWER and answer.keys() == {"accepted", "match_case"}:
        given, match_case = answer["accepted"], answer["match_case"]
        if (
            isinstance(given, list)
            and 1 <= len(given) <= MAX_ACCEPTED
            and isinstance(match_case, bool)
        ):
            accepted = [_accepted(value) for value in given]
            if None not in accepted:
                return {"accepted": accepted, "match_case": match_case}
    if kind == Kind.WRITTEN and not answer:
        return {}
    return None


def write_version(actor: Actor, question: Question, number: int, data: dict) -> QuestionVersion:
    """Save `data` (`VersionInputSerializer`, or the fields of a version that is copied) as this
    version of the question. Whatever wrote the options' ids, they are made anew here, so an id
    never says which option is right or links two versions."""
    kind, options = data["kind"], data["options"]
    if len(options) not in OPTION_COUNTS[kind]:
        raise ValidationError({"options": ["wrong_count"]})
    ids = {
        option["id"]: get_random_string(8, string.ascii_lowercase + string.digits)
        for option in options
    }
    if len(ids) != len(options):
        raise ValidationError({"options": ["duplicate"]})
    answer = fitted_answer(kind, ids, data["answer"])
    if answer is None:
        raise ValidationError({"answer": ["does_not_fit"]})

    documents = {
        "content": [data["content"]],
        "options": [option["content"] for option in options],
        "solution": [data["solution"]] if data["solution"] else [],
    }
    for field, docs in documents.items():
        if code := missing_use(docs, partial(readable_stored, actor)):
            raise ValidationError({field: [code]})

    version = QuestionVersion.objects.create(
        school_id=question.school_id,
        question=question,
        number=number,
        kind=kind,
        chapter=data["chapter"],
        difficulty=data["difficulty"],
        content=data["content"],
        options=[{"id": ids[o["id"]], "content": o["content"]} for o in options],
        answer=answer,
        solution=data["solution"],
        search_text=folded(
            " ".join(map(plain_text, [*documents["content"], *documents["options"]]))
        ),
        made_by=actor.membership,
    )
    write_uses(USED, version, chain.from_iterable(documents.values()))
    return version
