"""A secondary card says, hashes and prints the same whatever Primary cards add (docs/slices/
2-slice-4.md): the values here were taken before Primary cards existed and do not change."""

import hashlib
import uuid
from datetime import UTC, datetime

from report_cards import pdf, xml
from report_cards.models import CardSignature, ReportCard
from report_cards.signing import payload_sha256
from report_cards.snapshot import canonical, sha256

LEARNING = {"state": "final", "reason": None, "level": "fair", "lifted": False}


def average(value, result=None, carried=False):
    return {"value": value, "result": result, "carried": carried}


SNAPSHOT = {
    "school_name": "THCS Kim Đồng",
    "school_year": "2025-2026",
    "class_name": "7A",
    "homeroom_teachers": ["Cô Lan", "Thầy Minh"],
    "student": {
        "full_name": "Nguyễn Thị Ánh Tuyết",
        "date_of_birth": "2013-05-01",
        "gender": "female",
        "ministry_student_id": "7900001",
        "national_id": None,
    },
    "subjects": [
        {
            "subject": 1,
            "subject_name": "Toán",
            "assessment": "scored",
            "teachers": ["Thầy Bình", "Cô Hoa"],
            "semester_1": average("6.5", carried=True),
            "semester_2": average("8.0"),
            "year": average("7.5", carried=True),
        },
        {
            "subject": 2,
            "subject_name": "Âm nhạc",
            "assessment": "comment_only",
            "teachers": [],
            "semester_1": None,
            "semester_2": average(None, "pass"),
            "year": average(None, "pass"),
        },
    ],
    "semester_1": {
        "learning": None,
        "conduct": {"level": "good", "comment": "", "carried": True},
    },
    "semester_2": {
        "learning": {**LEARNING, "lifted": True},
        "conduct": {
            "level": "fair",
            "comment": 'Ngoan <b>&</b> "chăm"\nHòa đồng',
            "carried": False,
        },
    },
    "year": {
        "learning": LEARNING,
        "conduct": {"level": "fair", "state": "final", "reason": None, "excepted": True},
        "absent_sessions": 3,
        "promotion": {"result": "pending", "reasons": ["learning", "absence"]},
        "award": "good",
    },
    "profile_version": {"id": 4, "source": "Circular 22/2021/TT-BGDĐT (20 Jul 2021)"},
}
SIGNED = [("subject", 1), ("subject", 2), ("homeroom", None), ("principal", None), ("school", None)]


def pinned():
    card = ReportCard(
        number=uuid.UUID("6b0c1f0e-2f43-4b7a-9d55-0d6c1a2b3c4d"),
        snapshot=SNAPSHOT,
        snapshot_sha256=sha256(SNAPSHOT),
    )
    signatures = [
        CardSignature(
            pk=pk,
            step=step,
            subject_id=subject,
            signer_name=f"Người ký {pk}",
            signed_at=datetime(2026, 5, 31, 2, pk, tzinfo=UTC),
            provider="fake",
            payload_format="snapshot-json-1",
            payload_sha256=payload_sha256(card, step, subject),
            value=f"value-{pk}",
            certificate=f"certificate-{pk}",
        )
        for pk, (step, subject) in enumerate(SIGNED, start=1)
    ]
    return card, signatures


# The fallback font (docs/slices/1b-slice-7.md) is all that a secondary card's HTML has gained.
FALLBACK_FONT = (
    "@font-face { font-family: NotoSans; font-weight: 400; src: url(fallback:400) }\n",
    "@font-face { font-family: NotoSans; font-weight: 700; src: url(fallback:700) }\n",
    ", NotoSans",
)


def digest(content):
    return hashlib.sha256(content).hexdigest()


def test_the_bytes_and_the_hash_of_a_secondary_snapshot_are_the_same():
    card, signatures = pinned()
    assert len(canonical(SNAPSHOT)) == 1373
    assert (
        card.snapshot_sha256 == "bde1304567f8cd28fc16e82147564e43d4b88479f5b2b4b1b96072443d228bd4"
    )
    assert (
        digest("".join(s.payload_sha256 for s in signatures).encode())
        == "5be43a091923199533a3ae69e9ed373e34033ab31dcbdc0a032d8764654b558a"
    )


def test_the_pdf_html_and_the_xml_of_a_secondary_card_are_the_same():
    card, signatures = pinned()
    html = pdf.html(card, signatures)
    for added in FALLBACK_FONT:
        assert html.count(added) == 1
        html = html.replace(added, "")
    assert (
        digest(html.encode()) == "6bb994a691a468cc74792afeeddef5bf3e89edd37a0d7b957040ff24757035ae"
    )
    assert (
        digest(xml.build(card, signatures))
        == "b81e4df0bcac409e6a9002d55ccc4cee0691c445b1df5cef766e09a1e1c7032a"
    )


def test_a_secondary_card_is_made_as_before(ready, made, card):
    """Bao's, with a comment and a lifted semester. The ids are this run's own."""
    snapshot = card(made()["Bao"]["id"])["snapshot"]
    for subject in snapshot["subjects"]:
        subject["subject"] = 0
    snapshot["profile_version"]["id"] = 0
    assert (
        digest(canonical(snapshot))
        == "ef0afed33769395ad7821570a4a8b0eaf23a71a00afdd882eeec81f51085e5c5"
    )
