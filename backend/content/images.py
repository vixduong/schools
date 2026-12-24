"""An uploaded picture becomes a file of ours: its pixels, encoded again. Whatever else came with it
(the place a phone wrote, comments, a page appended to it) is not in what is stored."""

import io
from typing import NamedTuple

from PIL import Image, ImageOps

MAX_IMAGE_BYTES = 5 * 1024 * 1024
MAX_PIXELS = 20_000_000
EXTENSIONS = {"image/png": "png", "image/jpeg": "jpg", "image/webp": "webp"}


class RefusedImage(Exception):
    def __init__(self, code: str):
        super().__init__(code)
        self.code = code


class EncodedImage(NamedTuple):
    content: bytes
    content_type: str
    width: int
    height: int


def _sniff(head: bytes) -> tuple[str, str] | None:
    """(Pillow's format, content type) by the first bytes, never by a name the client gives."""
    if head.startswith(b"\x89PNG\r\n\x1a\n"):
        return "PNG", "image/png"
    if head.startswith(b"\xff\xd8\xff"):
        return "JPEG", "image/jpeg"
    if head[:4] == b"RIFF" and head[8:12] == b"WEBP":
        return "WEBP", "image/webp"
    return None


def _webp_pixels(head: bytes) -> int:
    """The canvas a WebP's first 30 bytes claim, in whichever of its three headers."""
    form, data = head[12:16], head[20:30]
    if form == b"VP8X":
        width, height = (int.from_bytes(data[at : at + 3], "little") + 1 for at in (4, 7))
    elif form == b"VP8L":
        size = int.from_bytes(data[1:5], "little")
        width, height = (size & 0x3FFF) + 1, (size >> 14 & 0x3FFF) + 1
    elif form == b"VP8 ":
        width, height = (int.from_bytes(data[at : at + 2], "little") & 0x3FFF for at in (6, 8))
    else:
        raise RefusedImage("unsupported_type")
    return width * height


def re_encode(file) -> EncodedImage:
    """The picture, upright, in the same format; `RefusedImage` for anything else."""
    file.seek(0)
    head = file.read(30)
    kind = _sniff(head)
    if kind is None:
        raise RefusedImage("unsupported_type")
    image_format, content_type = kind
    # Pillow makes a WebP's canvas when it opens the file; its own limit is far above ours.
    if image_format == "WEBP" and _webp_pixels(head) > MAX_PIXELS:
        raise RefusedImage("too_many_pixels")
    try:
        # Only that format's reader runs, and it reads the header alone.
        image = Image.open(file, formats=[image_format])
        if image.width * image.height > MAX_PIXELS:
            raise RefusedImage("too_many_pixels")
        # Before the metadata goes: a phone's photo is upright only by its orientation tag.
        image = ImageOps.exif_transpose(image)
        if image.mode == "I;16":  # Pillow would cut 16 bits to white
            image = image.point(lambda value: value / 256).convert("L")
        if image_format == "JPEG" and image.mode not in ("L", "RGB"):
            image = image.convert("RGB")
        # A save writes parts of `info` back (a JPEG's comment, a colour profile).
        image.info = {k: v for k, v in image.info.items() if k == "transparency"}
        encoded = io.BytesIO()
        # Not `image.format`: a phone's JPEG with two pictures inside is an "MPO". A PNG
        # ignores `quality`.
        image.save(encoded, image_format, quality=90)
    except RefusedImage:
        raise
    except Image.DecompressionBombError as error:  # Pillow's own limit, met before ours
        raise RefusedImage("too_many_pixels") from error
    except Exception as error:  # a broken file fails in Pillow in any of a dozen ways
        raise RefusedImage("unsupported_type") from error
    return EncodedImage(encoded.getvalue(), content_type, image.width, image.height)
