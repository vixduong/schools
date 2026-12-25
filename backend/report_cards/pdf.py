"""The PDF of a report card (docs/slices/1b-slice-7.md): a printable view of the digital record,
from the snapshot and its signatures alone, never the signed record itself. Names and comments are
untrusted text: the template escapes them, and the renderer reaches the bundled fonts and nothing
else.

WeasyPrint needs Pango (README.md) and is imported only here, when a PDF is made, so the app runs
without it."""

import contextlib
import functools
import io
from pathlib import Path

from django.template import Context, Engine
from django.utils import timezone
from PIL import ImageFile

from .models import SignatureStep
from .wording import (
    ACHIEVEMENT,
    ANNUAL_RATING,
    AWARD,
    GENDER,
    LEVEL,
    PENDING_REASON,
    PRIMARY_AWARD,
    PROMOTION,
    RESULT,
    TRAIT_GROUP,
    TRAIT_LEVEL,
    day,
    source_name,
)

HERE = Path(__file__).parent
# The bundled @fontsource subsets by family, both OFL (fonts/OFL.txt, fonts/OFL-noto-sans.txt).
# Noto Sans is the fallback for what Be Vietnam Pro lacks: ŏ ĕ ĭ ŭ ƀ in names of ethnic minorities.
SUBSETS = {"be-vietnam-pro": ("latin", "latin-ext", "vietnamese"), "noto-sans": ("latin-ext",)}
# The only addresses the renderer may read, by the names the template uses: a weight of a family.
FONTS = {
    f"{name}:{weight}": (weight, family)
    for name, family in (("font", "be-vietnam-pro"), ("fallback", "noto-sans"))
    for weight in (400, 700)
}
STEPS = {
    SignatureStep.SUBJECT: "Giáo viên bộ môn",
    SignatureStep.HOMEROOM: "Giáo viên chủ nhiệm",
    SignatureStep.PRINCIPAL: "Hiệu trưởng hoặc người được ủy quyền",
    SignatureStep.SCHOOL: "Chữ ký số của trường",
}


class Unavailable(Exception):
    """WeasyPrint or the system libraries it loads are missing."""


class Refused(Exception):
    """The template asked for an address that is not a bundled font."""


def weasyprint():
    try:
        with contextlib.redirect_stdout(io.StringIO()):  # its own banner about the libraries
            import weasyprint
    except (ImportError, OSError):
        raise Unavailable from None
    # It makes Pillow take cut pictures in the whole process; an upload must still be refused.
    ImageFile.LOAD_TRUNCATED_IMAGES = False
    return weasyprint


def available() -> bool:
    try:
        weasyprint()
    except Unavailable:
        return False
    return True


@functools.cache
def font(weight, family="be-vietnam-pro", style="normal") -> bytes:
    """The bundled subsets of a family's weight as one font. As several, the PDF shows the text
    right but its characters can be neither searched nor copied."""
    from fontTools.merge import Merger  # weasyprint's own dependency

    parts = [
        str(HERE / "fonts" / f"{family}-{subset}-{weight}-{style}.woff")
        for subset in SUBSETS[family]
    ]
    merged = Merger().merge(parts)
    merged.flavor = None
    out = io.BytesIO()
    merged.save(out)
    return out.getvalue()


def fetcher():
    urls = weasyprint().urls

    class Fonts(urls.URLFetcher):
        def fetch(self, url, headers=None):
            # Never `super().fetch`: that reads files and the network.
            if url not in FONTS:
                raise urls.FatalURLFetchingError("not a bundled font")
            return urls.URLFetcherResponse(url, font(*FONTS[url]), {"Content-Type": "font/ttf"})

    return Fonts()


def average(result):
    """A subject's result as the screen writes it."""
    if result is None:
        return {"text": "—", "carried": False}
    value = result["value"]
    text = value.replace(".", ",") if value is not None else RESULT.get(result["result"], "—")
    return {"text": text, "carried": result["carried"]}


def semester(part):
    learning, conduct = part["learning"], part["conduct"]
    return {
        "learning": learning and LEVEL.get(learning["level"]),
        "lifted": learning and learning["lifted"],
        "conduct": conduct and LEVEL[conduct["level"]],
        "conduct_carried": conduct and conduct["carried"],
        "comment": conduct and conduct["comment"],
    }


def signature_lines(card, signatures):
    """One line a signature: the step, who signed (their name of that time) and when it was
    recorded."""
    subjects = {s["subject"]: s["subject_name"] for s in card.snapshot["subjects"]}
    order = list(STEPS)
    for signature in sorted(signatures, key=lambda s: (order.index(s.step), s.pk or 0)):
        yield {
            "step": STEPS[signature.step],
            "subject": subjects.get(signature.subject_id),
            "signer": signature.signer_name,
            "at": timezone.localtime(signature.signed_at).strftime("%H:%M %d/%m/%Y"),
        }


def secondary(said):
    year = said["year"]
    return {
        "subjects": [
            {
                "name": s["subject_name"],
                "teachers": ", ".join(s["teachers"]),
                "averages": [average(s[key]) for key in ("semester_1", "semester_2", "year")],
            }
            for s in said["subjects"]
        ],
        "semesters": [
            ("Học kỳ I", semester(said["semester_1"])),
            ("Học kỳ II", semester(said["semester_2"])),
        ],
        "year": {
            "learning": LEVEL[year["learning"]["level"]],
            "lifted": year["learning"]["lifted"],
            "conduct": LEVEL[year["conduct"]["level"]],
            "excepted": year["conduct"]["excepted"],
            "absent": year["absent_sessions"],
            "promotion": PROMOTION[year["promotion"]["result"]],
            "reasons": [PENDING_REASON[r] for r in year["promotion"]["reasons"]],
            "award": year["award"] and AWARD[year["award"]],
        },
    }


def primary(said):
    year = said["year"]
    groups = {group: [] for group in TRAIT_GROUP}
    for trait in said["traits"]:
        groups[trait["group"]].append({"name": trait["name"], "level": TRAIT_LEVEL[trait["level"]]})
    qualities, *competencies = ((TRAIT_GROUP[group], rows) for group, rows in groups.items())
    return {
        "subjects": [
            {
                "name": s["subject_name"],
                "teachers": ", ".join(s["teachers"]),
                "level": ACHIEVEMENT[s["level"]],
                "test": s["test"],
                "comment": s["comment"],
                "carried": s["carried"],
            }
            for s in said["subjects"]
        ],
        "traits": [
            ("Phẩm chất", [qualities], said["qualities_comment"]),
            ("Năng lực", competencies, said["competencies_comment"]),
        ],
        "year": {
            "rating": ANNUAL_RATING[year["rating"]],
            "completion": PROMOTION[year["completion"]],
            "award": year["award"] and PRIMARY_AWARD[year["award"]],
            "absent": year["absent_sessions"],
        },
    }


# By a snapshot's `form`: the template and what it shows beside the frame.
FORMS = {None: ("card.html", secondary), "primary": ("primary.html", primary)}


def html(card, signatures) -> str:
    said = card.snapshot
    name, content = FORMS[said.get("form")]
    context = {
        "number": str(card.number),
        "card": said,
        "rules": source_name(said["profile_version"]["source"]),
        "born": day(said["student"]["date_of_birth"]),
        "gender": GENDER.get(said["student"]["gender"]),
        "homeroom": ", ".join(said["homeroom_teachers"]),
        **content(said),
        "signatures": list(signature_lines(card, signatures)),
    }
    # An engine of its own: the project configures no templates. It escapes by default.
    template = Engine(dirs=[HERE / "templates"]).get_template(f"report_cards/{name}")
    return template.render(Context(context))


def build(card, signatures) -> bytes:
    library = weasyprint()
    from weasyprint.text.fonts import FontConfiguration

    content = html(card, signatures)
    try:
        return library.HTML(string=content, url_fetcher=fetcher()).write_pdf(
            font_config=FontConfiguration()
        )
    except library.urls.FatalURLFetchingError:  # a BaseException: a task would not catch it
        raise Refused from None
