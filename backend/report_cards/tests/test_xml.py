"""The XML of a report card (docs/slices/1b-slice-7.md, Part A): what it says of each case a card
can hold, and that only a file its schema accepts comes out. The schema is our own, unverified."""

import copy

import pytest
from lxml import etree

from accounts.models import Account
from report_cards import xml
from schools.models import SchoolClass, Student, Subject
from tenancy.rls import school_scope
from testing import owner_role


@pytest.fixture
def an(issued, frozen):
    return frozen(issued["An"])


def parsed(card, signatures):
    return etree.fromstring(xml.build(card, signatures))


def texts(root, path):
    return [element.text for element in root.findall(path)]


def with_snapshot(card, change):
    """`card` with a snapshot that `change` has edited."""
    other = copy.copy(card)
    other.snapshot = copy.deepcopy(card.snapshot)
    change(other.snapshot)
    return other


def test_the_xml_says_what_the_card_says_and_who_signed(an, ready):
    card, signatures = an
    data = xml.build(card, signatures)
    assert data.startswith(b"<?xml version='1.0' encoding='UTF-8'?>")
    assert "not accepted by the Ministry" in data.decode()
    root = etree.fromstring(data)
    assert root.tag == "HOC_BA"
    assert [child.tag for child in root if child.tag is not etree.Comment] == [
        "DU_LIEU_HOC_BA",
        "DANH_SACH_CHU_KY",
        "PHAT_HANH",
    ]
    about = "DU_LIEU_HOC_BA/THONG_TIN_CHUNG/"
    assert root.findtext(about + "MA_HOC_BA") == str(card.number)
    assert root.findtext(about + "HO_TEN") == "An"
    assert root.findtext(about + "NGAY_SINH") == "01/05/2012"
    assert root.findtext(about + "GIOI_TINH") == "Nam"
    assert root.find(about + "SO_DINH_DANH") is None  # an empty value is left out
    subjects = root.findall("DU_LIEU_HOC_BA/KET_QUA_MON_HOC/MON_HOC")
    assert len(subjects) == len(card.snapshot["subjects"]) == 8
    math = next(s for s in subjects if s.findtext("TEN_MON") == "MATH")
    assert math.findtext("CA_NAM/DIEM") == "8.0"
    pe = next(s for s in subjects if s.findtext("TEN_MON") == "PE")
    assert pe.findtext("CA_NAM/KET_QUA") == "Đạt" and pe.find("CA_NAM/DIEM") is None
    assert len(root.findall("DANH_SACH_CHU_KY/GVBM")) == 8
    assert len(root.findall("DANH_SACH_CHU_KY/GVCN")) == 1
    assert len(root.findall("PHAT_HANH/CBQL")) == 1
    assert len(root.findall("PHAT_HANH/KY_PHAT_HANH")) == 1
    homeroom = root.find("DANH_SACH_CHU_KY/GVCN")
    signed = next(s for s in signatures if s.step == "homeroom")
    assert homeroom.findtext("GIA_TRI_KY") == signed.value
    assert homeroom.findtext("DINH_DANG_DU_LIEU_KY") == "snapshot-json-1"
    assert homeroom.findtext("THOI_GIAN_KY").endswith("+07:00")


def cases(snapshot):
    """Each case of slice 6's snapshot, written over An's."""
    subject = snapshot["subjects"][0]
    subject["semester_1"] = {"value": "6.5", "result": None, "carried": True}
    year = snapshot["year"]
    year["learning"]["lifted"] = True
    year["conduct"]["excepted"] = True
    year["promotion"] = {"result": "pending", "reasons": ["learning", "absence"]}
    year["absent_sessions"] = 0
    year["award"] = "excellent"
    snapshot["semester_1"] = {"learning": None, "conduct": None}
    snapshot["student"]["full_name"] = "Nguyễn " + "Thị Ánh Tuyết " * 12
    snapshot["semester_2"]["conduct"]["comment"] = (
        '<script>alert(1)</script> file:///etc/passwd & "]]>\x0b\x00'
    )


def test_every_case_of_a_snapshot_validates_and_stays_text(an):
    card, signatures = an
    root = parsed(with_snapshot(card, cases), signatures)
    math = root.find("DU_LIEU_HOC_BA/KET_QUA_MON_HOC/MON_HOC")
    assert math.findtext("HOC_KY_1/TU_TRUONG_CU") == "true"
    year = root.find("DU_LIEU_HOC_BA/TONG_KET/CA_NAM")
    assert year.findtext("LEN_LOP") == "Chờ xét lại"
    assert texts(year, "LY_DO") == [
        "Kết quả học tập chưa đạt",
        "Nghỉ học quá số buổi cho phép",
    ]
    assert year.findtext("DANH_HIEU") == "Học sinh Xuất sắc"
    assert year.findtext("SO_BUOI_NGHI") == "0"  # zero is a value
    assert year.findtext("DIEU_CHINH_MOT_MUC") == year.findtext("SAU_REN_LUYEN_HE") == "true"
    assert root.find("DU_LIEU_HOC_BA/TONG_KET/HOC_KY_1") is None
    assert len(root.findtext("DU_LIEU_HOC_BA/THONG_TIN_CHUNG/HO_TEN")) > 150
    comment = root.findtext("DU_LIEU_HOC_BA/TONG_KET/HOC_KY_2/NHAN_XET")
    assert comment == '<script>alert(1)</script> file:///etc/passwd & "]]>'
    assert not root.findall(".//script")


def test_the_same_card_gives_the_same_bytes_whatever_changes_later(schools, ready, an, frozen):
    before = xml.build(*an)
    with owner_role():
        Account.objects.all().update(display_name="Renamed")
    with school_scope(schools[0].pk):
        Student.objects.filter(pk=ready["an"].pk).update(full_name="Renamed")
        SchoolClass.objects.filter(pk=ready["7A"].pk).update(name="Renamed")
        Subject.objects.filter(pk=ready["math"].pk).update(name="Renamed")
    # Loaded anew, as a later build would: nothing of the first one is cached.
    assert xml.build(*frozen(an[0].pk)) == before and b"Renamed" not in before


@pytest.mark.parametrize(
    "broken",
    [
        "<HOC_BA/>",
        "<HOC_BA><DU_LIEU_HOC_BA/><KHAC/></HOC_BA>",
    ],
)
def test_the_schema_refuses_a_broken_file(broken):
    with pytest.raises(etree.DocumentInvalid):
        xml.validate(broken.encode())


def test_a_card_that_would_not_validate_gives_no_file(an):
    card, signatures = an
    wrong = with_snapshot(card, lambda s: s["student"].update(full_name=""))
    with pytest.raises(etree.DocumentInvalid):
        xml.build(wrong, signatures)
