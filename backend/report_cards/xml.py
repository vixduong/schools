"""The XML of a report card (docs/slices/1b-slice-7.md): the shape of Decision 3016/QĐ-BGDĐT as a
mirror describes it (docs/research/digital-report-card.md), from the snapshot and its signatures
alone. **Unverified, not accepted by the Ministry**: the schema beside this file is our own, until
the official one is had. The signature values sign the snapshot (`DINH_DANG_DU_LIEU_KY`), not this
file."""

import re
from pathlib import Path

from django.utils import timezone
from lxml import etree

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
)

SCHEMA = Path(__file__).parent / "schemas" / "hoc-ba-unverified.xsd"
UNVERIFIED = (
    " CHƯA XÁC MINH - UNVERIFIED: not accepted by the Ministry. The shape follows an unofficial"
    " description of Decision 3016/QĐ-BGDĐT. "
)
# What XML 1.0 cannot hold, as text pasted from a word processor may have it.
_HELD = "\t\n\r " + "".join(
    f"{chr(first)}-{chr(last)}"
    for first, last in ((0x20, 0xD7FF), (0xE000, 0xFFFD), (0x10000, 0x10FFFF))
)
ILLEGAL = re.compile(f"[^{_HELD}]")


def add(parent, tag, value=None):
    """A child of `parent` with `value` as its text."""
    child = etree.SubElement(parent, tag)
    if value is not None:
        child.text = ILLEGAL.sub("", str(value))
    return child


def put(parent, tag, value):
    """As `add`, but a value empty once cleaned is left out."""
    if value is None or value is False or not ILLEGAL.sub("", str(value)):
        return
    add(parent, tag, "true" if value is True else value)


def drop_if_empty(element):
    if not len(element):
        element.getparent().remove(element)


def about(root, card):
    said = card.snapshot
    student = said["student"]
    info = add(root, "THONG_TIN_CHUNG")
    # Required by the schema, so added even when empty: then the file does not validate.
    add(info, "MA_HOC_BA", card.number)
    add(info, "TEN_TRUONG", said["school_name"])
    add(info, "NAM_HOC", said["school_year"])
    add(info, "TEN_LOP", said["class_name"])
    for teacher in said["homeroom_teachers"]:
        put(info, "GIAO_VIEN_CHU_NHIEM", teacher)
    add(info, "HO_TEN", student["full_name"])
    add(info, "NGAY_SINH", day(student["date_of_birth"]))
    put(info, "GIOI_TINH", GENDER.get(student["gender"]))
    put(info, "MA_HOC_SINH", student["ministry_student_id"])
    put(info, "SO_DINH_DANH", student["national_id"])
    put(info, "QUY_DINH_DANH_GIA", said["profile_version"]["source"])


def marks(root, card):
    subjects = add(root, "KET_QUA_MON_HOC")
    for subject in card.snapshot["subjects"]:
        element = add(subjects, "MON_HOC")
        add(element, "MA_MON", subject["subject"])
        add(element, "TEN_MON", subject["subject_name"])
        scored = subject["assessment"] == "scored"
        add(element, "HINH_THUC_DANH_GIA", "DIEM" if scored else "NHAN_XET")
        for teacher in subject["teachers"]:
            put(element, "GIAO_VIEN", teacher)
        for tag, key in (
            ("HOC_KY_1", "semester_1"),
            ("HOC_KY_2", "semester_2"),
            ("CA_NAM", "year"),
        ):
            if average := subject[key]:
                period = add(element, tag)
                put(period, "DIEM", average["value"])
                put(period, "KET_QUA", average["result"] and RESULT[average["result"]])
                put(period, "TU_TRUONG_CU", average["carried"])
                drop_if_empty(period)


def summary(root, card):
    said = card.snapshot
    element = add(root, "TONG_KET")
    for tag, key in (("HOC_KY_1", "semester_1"), ("HOC_KY_2", "semester_2")):
        learning, conduct = said[key]["learning"], said[key]["conduct"]
        semester = add(element, tag)
        if learning:
            put(semester, "HOC_TAP", learning["level"] and LEVEL[learning["level"]])
            put(semester, "DIEU_CHINH_MOT_MUC", learning["lifted"])
        if conduct:
            put(semester, "REN_LUYEN", LEVEL[conduct["level"]])
            put(semester, "REN_LUYEN_TU_TRUONG_CU", conduct["carried"])
            put(semester, "NHAN_XET", conduct["comment"])
        drop_if_empty(semester)
    year = said["year"]
    whole = add(element, "CA_NAM")
    put(whole, "HOC_TAP", LEVEL[year["learning"]["level"]])
    put(whole, "DIEU_CHINH_MOT_MUC", year["learning"]["lifted"])
    put(whole, "REN_LUYEN", LEVEL[year["conduct"]["level"]])
    put(whole, "SAU_REN_LUYEN_HE", year["conduct"]["excepted"])
    put(whole, "SO_BUOI_NGHI", year["absent_sessions"])
    put(whole, "LEN_LOP", PROMOTION[year["promotion"]["result"]])
    for reason in year["promotion"]["reasons"]:
        put(whole, "LY_DO", PENDING_REASON[reason])
    put(whole, "DANH_HIEU", year["award"] and AWARD[year["award"]])


def primary(root, card):
    """The results of a Primary class's card, in an element of their own: our guess, since the
    Ministry's appendix for Primary was not had."""
    said = card.snapshot
    form = add(root, "KET_QUA_TIEU_HOC")
    subjects = add(form, "KET_QUA_MON_HOC")
    for subject in said["subjects"]:
        element = add(subjects, "MON_HOC")
        add(element, "MA_MON", subject["subject"])
        add(element, "TEN_MON", subject["subject_name"])
        for teacher in subject["teachers"]:
            put(element, "GIAO_VIEN", teacher)
        put(element, "MUC_DAT_DUOC", ACHIEVEMENT[subject["level"]])
        put(element, "DIEM_KIEM_TRA", subject["test"])
        put(element, "NHAN_XET", subject["comment"])
        put(element, "TU_TRUONG_CU", subject["carried"])
    traits = add(form, "PHAM_CHAT_NANG_LUC")
    for trait in said["traits"]:
        element = add(traits, "TIEU_CHI")
        put(element, "NHOM", TRAIT_GROUP[trait["group"]])
        add(element, "TEN_TIEU_CHI", trait["name"])
        put(element, "MUC_DAT_DUOC", TRAIT_LEVEL[trait["level"]])
    put(traits, "NHAN_XET_PHAM_CHAT", said["qualities_comment"])
    put(traits, "NHAN_XET_NANG_LUC", said["competencies_comment"])
    year = said["year"]
    whole = add(form, "TONG_KET")
    put(whole, "DANH_GIA", ANNUAL_RATING[year["rating"]])
    put(whole, "LEN_LOP", PROMOTION[year["completion"]])
    put(whole, "DANH_HIEU", year["award"] and PRIMARY_AWARD[year["award"]])
    put(whole, "SO_BUOI_NGHI", year["absent_sessions"])


# By a snapshot's `form`.
FORMS = {None: (marks, summary), "primary": (primary,)}


def signed(parent, tag, signature, subject=None):
    element = add(parent, tag)
    if subject:
        add(element, "MA_MON", subject["subject"])
        add(element, "TEN_MON", subject["subject_name"])
    add(element, "THOI_GIAN_KY", timezone.localtime(signature.signed_at).isoformat())
    add(element, "DINH_DANG_DU_LIEU_KY", signature.payload_format)
    add(element, "MA_BAM_SHA256", signature.payload_sha256)
    add(element, "NHA_CUNG_CAP", signature.provider)
    add(element, "GIA_TRI_KY", signature.value)
    add(element, "CHUNG_THU_SO", signature.certificate)


def document(card, signatures):
    """The tree of `card`'s file, not yet validated."""
    root = etree.Element("HOC_BA")
    root.append(etree.Comment(UNVERIFIED))
    data = add(root, "DU_LIEU_HOC_BA")
    about(data, card)
    for part in FORMS[card.snapshot.get("form")]:
        part(data, card)
    by_step = {step: [s for s in signatures if s.step == step] for step in SignatureStep}
    by_subject = {s.subject_id: s for s in by_step[SignatureStep.SUBJECT]}
    signing = add(root, "DANH_SACH_CHU_KY")
    for subject in card.snapshot["subjects"]:  # in the card's order
        if signature := by_subject.get(subject["subject"]):
            signed(signing, "GVBM", signature, subject)
    for signature in by_step[SignatureStep.HOMEROOM]:
        signed(signing, "GVCN", signature)
    issuing = add(root, "PHAT_HANH")
    for signature in by_step[SignatureStep.PRINCIPAL]:
        signed(issuing, "CBQL", signature)
    for signature in by_step[SignatureStep.SCHOOL]:
        signed(issuing, "KY_PHAT_HANH", signature)
    return root


def validate(data: bytes) -> None:
    """Raises `etree.DocumentInvalid`, whose text quotes the file: log its type only."""
    parser = etree.XMLParser(resolve_entities=False, no_network=True)
    etree.XMLSchema(etree.parse(SCHEMA)).assertValid(etree.fromstring(data, parser))


def build(card, signatures) -> bytes:
    """The file of an issued card, valid against the schema."""
    data = etree.tostring(
        document(card, signatures), encoding="UTF-8", xml_declaration=True, pretty_print=True
    )
    validate(data)
    return data
