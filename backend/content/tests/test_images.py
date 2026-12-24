"""What is stored of an uploaded picture (content/images.py): only its pixels."""

import io

import pytest
from PIL import Image

from content.images import EXTENSIONS, RefusedImage, re_encode

from .pictures import MARKERS, encoded, phone_photo, picture, png_claiming, webp_claiming


def stored(data):
    found = re_encode(io.BytesIO(data))
    return found, Image.open(io.BytesIO(found.content))


def code_of(data):
    with pytest.raises(RefusedImage) as refused:
        re_encode(io.BytesIO(data))
    return refused.value.code


@pytest.mark.parametrize(
    ("kind", "extension", "content_type"),
    [
        ("PNG", "png", "image/png"),
        ("JPEG", "jpg", "image/jpeg"),
        ("WEBP", "webp", "image/webp"),
    ],
)
def test_the_type_is_the_one_the_file_holds(kind, extension, content_type):
    found, image = stored(picture(kind))
    assert (EXTENSIONS[found.content_type], found.content_type) == (extension, content_type)
    assert (found.width, found.height) == image.size == (30, 20)
    assert image.format == kind


@pytest.mark.parametrize(
    "data",
    [
        b"",
        b"<html><script>alert(1)</script></html>",
        b'<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>',
        b"%PDF-1.7",
        b"RIFF\x00\x00\x00\x00WAVEfmt ",
        # the first bytes of a picture, and then something else
        b"\x89PNG\r\n\x1a\n<html><script>alert(1)</script></html>",
        b"\xff\xd8\xff<script>alert(1)</script>",
        b"RIFF\x20\x00\x00\x00WEBP<script>alert(1)</script>",
        picture("GIF"),
        picture("TIFF"),
        picture("PNG")[:60],
        picture("JPEG", size=(300, 300))[:700],
        picture("WEBP", size=(300, 300))[:60],
    ],
    ids=lambda d: repr(d[:30]),
)
def test_what_is_no_picture_of_these_types_is_refused(data):
    assert code_of(data) == "unsupported_type"


@pytest.mark.parametrize("kind", ["JPEG", "WEBP", "PNG"])
def test_metadata_and_what_was_appended_are_gone_and_the_picture_is_upright(kind):
    sent = phone_photo(kind)
    assert b"MARKER-EXIF" in sent and b"MARKER-TAIL" in sent
    found, image = stored(sent)
    assert [m for m in MARKERS if m in found.content] == []
    assert len(image.getexif()) == 0
    assert not {"exif", "icc_profile", "xmp", "comment"} & image.info.keys()
    # as it is seen: 40 x 60, red above
    assert (found.width, found.height) == image.size == (40, 60)
    above, below = (image.convert("RGB").getpixel((20, y)) for y in (10, 50))
    assert above[0] > 200 > 60 > above[2]
    assert below[2] > 200 > 60 > below[0]


def test_the_text_of_a_png_is_gone():
    from PIL.PngImagePlugin import PngInfo

    notes = PngInfo()
    notes.add_text("Author", "MARKER-COMMENT")
    notes.add_itxt("XML:com.adobe.xmp", "MARKER-XMP", zip=True)
    sent = encoded(Image.new("RGB", (4, 4)), "PNG", pnginfo=notes)
    assert b"MARKER-COMMENT" in sent
    found, image = stored(sent)
    assert not image.text and b"MARKER" not in found.content


@pytest.mark.parametrize("size", [(60_000, 60_000), (10_000, 10_000), (5001, 4000)], ids=str)
def test_a_decompression_bomb_is_refused_by_its_header(size, monkeypatch):
    """Nothing is unpacked: the size is read before the pixels."""
    monkeypatch.setattr(Image.Image, "load", None)
    monkeypatch.setattr("PIL.ImageFile.ImageFile.load", None)
    assert code_of(png_claiming(*size)) == "too_many_pixels"


@pytest.mark.parametrize("form", ["animated", "lossless", "lossy"])
@pytest.mark.parametrize("size", [(16_000, 16_000), (5001, 4000)], ids=str)
def test_a_webp_bomb_is_refused_before_its_canvas_is_made(size, form, monkeypatch):
    """Pillow makes the canvas when it opens a WebP, not when it reads the pixels."""
    monkeypatch.setattr("PIL._webp.WebPAnimDecoder", lambda _: pytest.fail("canvas made"))
    assert code_of(webp_claiming(*size, form)) == "too_many_pixels"


def test_a_lossless_webp_is_kept():
    found, _ = stored(encoded(Image.new("RGB", (30, 20)), "WEBP", lossless=True))
    assert (found.width, found.height) == (30, 20)


def test_twenty_megapixels_are_accepted():
    found, _ = stored(picture(size=(5000, 4000)))
    assert (found.width, found.height) == (5000, 4000)


def test_a_photo_of_two_frames_keeps_the_first():
    """Many phones write a JPEG with a second picture inside (MPO)."""
    first, second = Image.new("RGB", (16, 16), "red"), Image.new("RGB", (16, 16), "blue")
    found, image = stored(encoded(first, "MPO", save_all=True, append_images=[second]))
    assert (image.format, found.content_type) == ("JPEG", "image/jpeg")
    assert image.convert("RGB").getpixel((8, 8))[0] > 200


def test_a_printers_colours_become_a_screens():
    found, image = stored(picture("JPEG", mode="CMYK", colour=(0, 255, 255, 0)))
    assert image.mode == "RGB" and image.getpixel((5, 5))[0] > 200


def test_a_png_keeps_what_is_see_through():
    palette = Image.new("P", (4, 4), 0)
    palette.putpalette([255, 0, 0, 0, 0, 255])
    palette.putpixel((1, 1), 1)
    _, image = stored(encoded(palette, "PNG", transparency=0))
    seen = image.convert("RGBA")
    assert seen.getpixel((0, 0))[3] == 0
    assert seen.getpixel((1, 1)) == (0, 0, 255, 255)
    _, image = stored(picture(mode="RGBA", colour=(1, 2, 3, 100)))
    assert image.getpixel((0, 0)) == (1, 2, 3, 100)


def test_a_grey_png_of_sixteen_bits_keeps_its_greys():
    """Pillow alone cuts every value above 255 to white."""
    grey = Image.new("I;16", (3, 1))
    for x, value in enumerate((0, 128 * 256, 65535)):
        grey.putpixel((x, 0), value)
    _, image = stored(encoded(grey, "PNG"))
    assert [image.convert("L").getpixel((x, 0)) for x in range(3)] == [0, 128, 255]
