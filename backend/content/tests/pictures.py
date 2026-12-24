"""Files for the tests, honest and hostile, and the blocks that show them."""

import io
import struct
import zlib

from PIL import Image

FIGURE = b'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 9 9"><path d="M0 0L9 9" /></svg>'
PDB = b"ATOM      1  N   GLY A   1      -0.966   0.493   1.500  1.00  0.00           N  \nEND\n"
SDF = b"metan\n\n\n  1  0  0  0  0  0            999 V2000\n    0 0 0 C\nM  END\n"
MARKERS = [b"MARKER-EXIF", b"MARKER-COMMENT", b"MARKER-XMP", b"MARKER-ICC", b"MARKER-TAIL"]


def block_nodes(image, figure, file, file_format="pdb"):
    """One of each subject block: a board, a structure, a molecule and a labelled image."""
    point = {"id": "A", "kind": "point", "label": "A", "color": "ink", "x": 1, "y": 2}
    spec = {"box": [-5, 5, 5, -5], "axis": True, "grid": False, "elements": [point]}
    methane = {"type": "molecule", "atoms": [{"label": "C", "location": [0, 0, 0]}]}
    ket = {"root": {"nodes": [{"$ref": "mol0"}]}, "mol0": methane}
    look = {"format": file_format, "style": "stick", "spin": False}
    labels = [{"x": 0.5, "y": 0.5, "text": "Nhân"}]
    attributes = {
        "board": {"spec": spec, "snapshot": figure},
        "molecule": {"ket": ket, "molfile": SDF.decode(), "snapshot": image},
        "molecule3d": {"file": file, **look, "snapshot": image},
        "labelledImage": {"image": image, "labels": labels},
    }
    return [
        {"type": kind, "attrs": {"v": 1, "alt": "Hình", **attrs}}
        for kind, attrs in attributes.items()
    ]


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


def webp_claiming(width, height, form="animated"):
    """A WebP of a few bytes whose header says its canvas is this large, in each of the three forms
    a header takes."""
    first, second = (Image.new("RGB", (16, 16), colour) for colour in ("red", "blue"))
    if form == "animated":
        data = bytearray(encoded(first, "WEBP", save_all=True, append_images=[second]))
        assert data[12:16] == b"VP8X"
        data[24:30] = (width - 1).to_bytes(3, "little") + (height - 1).to_bytes(3, "little")
    elif form == "lossless":
        data = bytearray(encoded(first, "WEBP", lossless=True))
        assert data[12:16] == b"VP8L"
        data[21:25] = ((width - 1) | (height - 1) << 14).to_bytes(4, "little")
    else:
        data = bytearray(encoded(first, "WEBP"))
        assert data[12:16] == b"VP8 "
        data[26:30] = struct.pack("<HH", width, height)
    return bytes(data)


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
