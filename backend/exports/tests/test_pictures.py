"""Pictures as they are printed: within a page, of a kind Word opens, and none too heavy."""

import io

import pytest
from django.core.files.base import ContentFile as Bytes
from PIL import Image

from content.models import ContentFigure, ContentImage
from content.tests.pictures import encoded, picture
from exports import pictures, programs

LABELS = [{"x": 0.5, "y": 0.5, "text": "Nhân"}, {"x": 0, "y": 1, "text": "Màng"}]


def image(data, size, kind="png"):
    row = ContentImage(content_type=f"image/{kind}", width=size[0], height=size[1])
    row.file.save(f"1/content/a.{kind}", Bytes(data), save=False)
    return row


def figure(svg):
    row = ContentFigure()
    row.file.save("1/content/a.svg", Bytes(svg.encode()), save=False)
    return row


@pytest.mark.parametrize("kind", ["png", "jpeg", "webp"])
def test_an_image_is_one_word_opens(kind):
    made = pictures.printed(image(picture(kind.upper(), (96, 48)), (96, 48), kind), [])
    assert made.type in ("image/png", "image/jpeg")
    assert Image.open(io.BytesIO(made.content)).size == (96, 48)
    assert (round(made.width, 2), round(made.height, 2)) == (2.54, 1.27)


@pytest.mark.parametrize("size", [(6000, 300), (300, 6000), (4000, 4000)])
def test_a_large_one_fits_the_page_and_is_made_smaller(size):
    made = pictures.printed(image(picture("JPEG", size), size, "jpeg"), [])
    assert made.width <= pictures.MAX_WIDTH and made.height <= pictures.MAX_HEIGHT
    assert max(Image.open(io.BytesIO(made.content)).size) <= pictures.MAX_SIDE
    assert round(made.width / made.height, 2) == round(size[0] / size[1], 2)


def test_all_of_a_documents_are_not_too_heavy(monkeypatch):
    rows = [(image(picture("PNG", (96, 48)), (96, 48)), []) for _ in range(3)]
    size = len(pictures.all_printed(rows[:1])[0].content)
    monkeypatch.setattr(pictures, "MAX_BYTES", 2 * size)
    assert len(pictures.all_printed(rows[:2])) == 2
    with pytest.raises(programs.Failed, match="too_large"):
        pictures.all_printed(rows)


def test_what_is_clear_stays_clear():
    clear = encoded(Image.new("RGBA", (20, 20), (0, 0, 0, 0)), "WEBP")
    made = pictures.printed(image(clear, (20, 20), "webp"), [])
    assert Image.open(io.BytesIO(made.content)).convert("RGBA").getpixel((5, 5))[3] == 0


def test_the_labels_are_numbered_on_the_picture():
    plain = picture("PNG", (400, 300), colour="white")
    made = Image.open(
        io.BytesIO(pictures.printed(image(plain, (400, 300)), LABELS).content)
    ).convert("L")
    near = [made.crop((c - 20, r - 20, c + 20, r + 20)).getextrema()[0] for c, r in ((200, 150),)]
    assert near[0] < 100  # drawn there
    assert made.crop((0, 260, 40, 300)).getextrema()[0] < 100  # and whole at the edge
    assert made.crop((300, 20, 380, 80)).getextrema() == (255, 255)  # nowhere else


@pytest.mark.parametrize(
    ("root", "size"),
    [
        ('width="192" height="96"', (5.08, 2.54)),
        ('width="96px" height="96px" viewBox="0 0 10 10"', (2.54, 2.54)),
        ('width="100%" height="100%" viewBox="0 0 96 48"', (2.54, 1.27)),
        ('viewBox="0 0 9600 9600"', (16, 16)),
        ('viewBox="0 0 0 0"', (10.58, 7.94)),
        ('width="1e9" height="1"', (16, 0.01)),
        ("", (10.58, 7.94)),
    ],
)
def test_a_figure_has_a_size_and_our_font(root, size):
    svg = (
        f'<svg xmlns="http://www.w3.org/2000/svg" {root}>'
        '<text font-family="Arial" x="1" y="1">Đỉnh A</text></svg>'
    )
    made = pictures.printed(figure(svg), [])
    assert made.type == "image/svg+xml"
    assert made.width == pytest.approx(size[0], abs=0.01)
    assert made.height == pytest.approx(size[1], abs=0.01)
    drawn = made.content.decode()
    assert "viewBox" in drawn and "Arial" not in drawn and "Đỉnh A" in drawn
