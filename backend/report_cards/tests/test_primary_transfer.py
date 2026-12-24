"""A Primary class's card in a transfer package (docs/slices/1b-slice-8.md, Part A)."""

# ruff: noqa: F401, F811

import io
import zipfile

from report_cards.models import TransferConsent
from report_cards.tasks import build_class_files
from report_cards.tests.test_primary_report_cards import (
    BOARD,
    DAY,
    TODAY,
    close,
    comment,
    issue,
    live,
    make_book,
    make_books,
    p,
    pdfs,
    primary_profile,
    rate,
    rated,
    raw,
    school_scope,
    sign,
    signed_cards,
    signer,
)
from schools.models import GuardianLink
from schools.tests.factories import make_membership
from testing import make_account


def test_a_primary_card_is_packed(schools, p, signed_cards, pdfs, call, client_of):
    a, card = schools[0], signed_cards["Hoa"]
    build_class_files.func(school_id=a.pk, class_id=p["4A"].pk, member_id=p["t1"].pk)
    account = make_account(None, "0912000012", "Bố của Hoa")
    with school_scope(a.pk):
        father = make_membership(a, account)
        GuardianLink.objects.create(
            school=a, membership=father, student=p["hoa"], relation="father", valid_from=TODAY - DAY
        )
        consent = TransferConsent.objects.create(
            school=a, student=p["hoa"], to_school="Tiểu học B", given_by=father, given_as="guardian"
        )
    board = client_of(BOARD)
    body = {"card": card, "consent": consent.pk}
    response = call(board, "post", "transfer-packages/", body)
    assert response.status_code == 201, response.content
    response = call(board, "get", f"transfer-packages/{response.json()['id']}/file/")
    archive = zipfile.ZipFile(io.BytesIO(b"".join(response.streaming_content)))
    kinds = sorted(name.rsplit(".", 1)[1] for name in archive.namelist())
    assert kinds == ["pdf", "xml"]
