"""Image files for the tests, honest and hostile."""

import io
import struct
import zlib

from PIL import Image

MARKERS = [b"MARKER-EXIF", b"MARKER-COMMENT", b"MARKER-XMP", b"MARKER-ICC", b"MARKER-TAIL"]


def encoded(image, kind, **options):
    buffer = io.BytesIO()
    image.save(buffer, kind, **options)
    return buffer.getvalue()


def picture(kind="PNG", size=(30, 20), mode="RGB", colour="red"):
    return encoded(Image.new(mode, size, colour), kind)


def phone_photo(kind="JPEG"):
    """Red above, blue below, as a phone held upright writes it: turned on its side, with the
    orientation, the place and more beside it, and something appended."""
    upright = Image.new("RGB", (40, 60), "red")
    upright.paste("blue", (0, 30, 40, 60))
    exif = Image.Exif()
    exif[0x0112] = 6  # Orientation: turn a quarter clockwise to see it
    exif[0x010E] = "MARKER-EXIF"  # ImageDescription
    exif.get_ifd(0x8825).update({1: "N", 2: (10.0, 46.0, 1.0), 3: "E", 4: (106.0, 40.0, 1.0)})
    options = {"exif": exif, "icc_profile": b"MARKER-ICC" * 20, "xmp": b"MARKER-XMP"}
    if kind == "JPEG":
        options["comment"] = b"MARKER-COMMENT"
    sideways = upright.transpose(Image.Transpose.ROTATE_90)
    return encoded(sideways, kind, **options) + b"MARKER-TAIL<script>alert(1)</script>"


def png_claiming(width, height, rows=b""):
    """A PNG of a few bytes whose header says it is this large."""

    def chunk(name, data):
        crc = zlib.crc32(name + data)
        return struct.pack(">I", len(data)) + name + data + struct.pack(">I", crc)

    header = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", header)
        + chunk(b"IDAT", zlib.compress(rows))
        + chunk(b"IEND", b"")
    )
