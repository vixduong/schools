"""What is printed: a lesson version or an online test as one list of blocks, which the PDF and the
Word file are both made of. Built by reading only what is printed: a test alone (`with_answers`
false) is never given a key or a solution, not even from the database.

The blocks are those of `content.schema`, with two of ours in the place of what names something:

    mathInline, mathBlock  {"latex", "formula": the number of the formula in `Paper.formulas`}
    picture                {"alt", "labels": [text, ...], "picture": its number in `Paper.pictures`}

An image and every subject block become the second: a picture, its alternative and its labels, and
nothing else of what the block holds."""

import json
from dataclasses import dataclass, field
from itertools import groupby
from urllib.parse import urlsplit

from content.models import STORED, ContentFigure, ContentImage
from content.schema import USES
from lessons.models import LessonVersion
from online_tests.attempts import corrections
from online_tests.models import OnlineTest, OnlineTestItem, QuestionVersion

from . import pictures
from .programs import Failed

MAX_NODES = 40_000
MAX_PICTURES = 200
# The attribute that names the picture of each node that shows one, and the model it is of.
SHOWN = {
    kind: (name, STORED[stored])
    for kind, names in USES.items()
    for name, stored in names.items()
    if stored != "file"
}
Kind = QuestionVersion.Kind
# As the screen has them (frontend/src/lib/content.ts, components/content/formula.tsx).
TONES = {"note": "Ghi chú", "example": "Ví dụ", "remember": "Ghi nhớ"}
BAD_FORMULA = "Công thức viết chưa đúng: "


@dataclass
class Paper:
    title: str
    about: str
    body: list[dict] = field(default_factory=list)
    formulas: list[tuple[str, bool]] = field(default_factory=list)
    # Each with the labels to number on it.
    pictures: list[tuple[ContentImage | ContentFigure, list[dict]]] = field(default_factory=list)
    correction_read: int | None = None  # `Export.correction_read`


def nodes(node: dict):
    yield node
    for child in node.get("content", []):
        yield from nodes(child)


def check_uses(paper: Paper, name: str, sizes: list[int]) -> None:
    """`Failed` when what `name` ("formula" or "picture") numbers is too much, counted at each place
    it stands: the document has it there anew."""
    numbers = (node.get("attrs", {}).get(name) for block in paper.body for node in nodes(block))
    if sum(sizes[number] for number in numbers if number is not None) > pictures.MAX_BYTES:
        raise Failed("too_large")


def text(words: str, *marks: str) -> dict:
    return {"type": "text", "text": words, "marks": [{"type": mark} for mark in marks]}


def paragraph(*content: dict) -> dict:
    return {"type": "paragraph", "content": list(content)}


def heading(words: str, level: int) -> dict:
    return {"type": "heading", "attrs": {"level": level}, "content": [text(words)]}


def led(label: str, blocks: list[dict]) -> list[dict]:
    """The blocks with a label in bold before their first words."""
    lead = [text(f"{label} ", "bold")]
    if blocks and blocks[0]["type"] == "paragraph":
        return [paragraph(*lead, *blocks[0].get("content", [])), *blocks[1:]]
    return [paragraph(*lead), *blocks]


def numbered(labels: list[str]) -> str:
    """The labels of a picture, under it, by the numbers that `pictures` drew."""
    return "; ".join(f"{number}. {label}" for number, label in enumerate(labels, 1))


def by_link(content: list[dict]):
    """The inline nodes in runs of one address, each run with it and its host; None without."""
    for href, run in groupby(content, _address):
        yield href, href and urlsplit(href).netloc, list(run)


def _address(node: dict) -> str | None:
    links = (mark for mark in node.get("marks", []) if mark["type"] == "link")
    return next((mark["attrs"]["href"] for mark in links), None)


def _collected(paper: Paper) -> Paper:
    """The body with every formula and picture numbered and listed; `Failed` when it is too much."""
    formulas: dict[tuple[str, bool], int] = {}
    named: dict[tuple, int] = {}
    count = 0

    def kept(node):
        nonlocal count
        count += 1
        if count > MAX_NODES:
            raise Failed("too_large")
        kind, attrs = node["type"], node.get("attrs", {})
        if kind in ("mathInline", "mathBlock"):
            asked = (attrs["latex"], kind == "mathBlock")
            number = formulas.setdefault(asked, len(formulas))
            return {"type": kind, "attrs": {"latex": attrs["latex"], "formula": number}}
        if kind in SHOWN:
            name, model = SHOWN[kind]
            labels = attrs.get("labels", [])
            points = tuple((label["x"], label["y"]) for label in labels)
            number = named.setdefault((model, attrs[name], points), len(named))
            words = [label["text"] for label in labels]
            shown = {"alt": attrs["alt"], "labels": words, "picture": number}
            return {"type": "picture", "attrs": shown}
        if "content" in node:
            return {**node, "content": [kept(child) for child in node["content"]]}
        return node

    paper.title, paper.about, body = (
        said.translate(pictures.PRINTED_AS)
        for said in (paper.title, paper.about, json.dumps(paper.body, ensure_ascii=False))
    )
    paper.body = [kept(node) for node in json.loads(body)]
    if len(named) > MAX_PICTURES:
        raise Failed("too_large")
    paper.formulas = list(formulas)
    rows = {
        model: model.objects.in_bulk([pk for of, pk, _ in named if of is model])
        for model in (ContentImage, ContentFigure)
    }
    paper.pictures = [
        (rows[model][pk], [{"x": x, "y": y} for x, y in points]) for model, pk, points in named
    ]
    return paper


def _about(*said: str) -> str:
    return " · ".join(part for part in said if part)


def of_lesson(version: LessonVersion) -> Paper:
    lesson = version.lesson
    about = _about(lesson.subject.name, f"Lớp {lesson.grade_number}", version.chapter)
    return _collected(Paper(version.title, about, version.content["content"]))


def of_test(test: OnlineTest, with_answers: bool) -> Paper:
    about = _about(test.subject.name, f"Lớp {test.grade_number}", f"{test.minutes} phút")
    body = list((test.instructions or {}).get("content", []))
    items = OnlineTestItem.objects.filter(test=test)
    answers, correction_read = _answers(items) if with_answers else ({}, None)
    asked = items.order_by("position").values_list(
        "pk",
        "points",
        "question_version__kind",
        "question_version__content",
        "question_version__options",
    )
    for number, (pk, points, kind, content, options) in enumerate(asked, 1):
        worth = f"{points.normalize():f}".replace(".", ",")
        body += [heading(f"Câu {number} ({worth} điểm)", 3), *content["content"]]
        for position, option in enumerate(options):
            body += led(_letter(kind, position), option["content"]["content"])
        if pk in answers:
            body += _answer(kind, options, *answers[pk])
    return _collected(Paper(test.title, about, body, correction_read=correction_read))


def _letter(kind: str, position: int) -> str:
    return f"{chr(97 + position)})" if kind == Kind.TRUE_FALSE else f"{chr(65 + position)}."


def _answers(items) -> tuple[dict[int, tuple[dict, dict | None]], int]:
    """item -> the key in force and the solution; and the latest correction, of the same read as the
    keys. Its id tells: corrections of a test take turns (`grading_views.hold`)."""
    rows = items.values_list("pk", "question_version__answer", "question_version__solution")
    corrected = corrections(items.values("pk"))
    answers = {
        pk: (corrected[pk].answer if pk in corrected else answer, solution)
        for pk, answer, solution in rows
    }
    return answers, max((row.pk for row in corrected.values()), default=0)


def _answer(kind: str, options: list[dict], key: dict, solution: dict | None) -> list[dict]:
    letters = {option["id"]: _letter(kind, n) for n, option in enumerate(options)}
    match kind:
        case Kind.SINGLE_CHOICE:
            said = letters[key["option"]].rstrip(".")
        case Kind.TRUE_FALSE:
            truth = {True: "Đúng", False: "Sai"}
            said = ", ".join(f"{letters[o]} {truth[key['statements'][o]]}" for o in letters)
        case Kind.SHORT_ANSWER:
            case = "phân biệt" if key["match_case"] else "không phân biệt"
            said = f"{'; '.join(key['accepted'])} ({case} chữ hoa, chữ thường)"
        case _:
            said = ""
    told = led("Đáp án:", [paragraph(text(said))]) if said else []
    return told + (led("Lời giải:", solution["content"]) if solution else [])
