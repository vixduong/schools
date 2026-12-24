"""Which text is a PDB or an SDF file (content/files.py)."""

import pytest

from content import files
from content.files import RefusedFile, format_of

ATOM = "ATOM      1  N   GLY A   1      -0.966   0.493   1.500  1.00  0.00           N  "
PDB = f"HEADER    PEPTIDE\nTITLE     GLYXIN\nREMARK   1 <I/SIGMA(I)>\n{ATOM}\nTER\nEND\n"
SDF = """962
  -OEChem-12242611263D

  3  2  0     0  0  0  0  0  0999 V2000
    0.0000    0.0000    0.0000 O   0  0  0  0  0  0  0  0  0  0  0  0
    0.2774    0.8929    0.2544 H   0  0  0  0  0  0  0  0  0  0  0  0
    0.6068   -0.2383   -0.7169 H   0  0  0  0  0  0  0  0  0  0  0  0
  1  2  1  0  0  0  0
  1  3  1  0  0  0  0
M  END
> <PUBCHEM_COMPOUND_CID>
962

$$$$
"""


def code_of(text):
    with pytest.raises(RefusedFile) as refused:
        format_of(text if isinstance(text, bytes) else text.encode())
    return refused.value.code


def test_the_format_is_the_one_the_text_has():
    assert format_of(PDB.encode()) == "pdb"
    assert format_of(f"{ATOM}\n".encode()) == "pdb"
    assert format_of(PDB.replace("ATOM  ", "HETATM").replace("\n", "\r\n").encode()) == "pdb"
    assert format_of(SDF.encode()) == "sdf"
    assert format_of(SDF.replace("V2000", "V3000").encode()) == "sdf"


@pytest.mark.parametrize(
    "text",
    [
        "",
        "\n\n\n\n",
        "<html><script>alert(1)</script></html>",
        f"<script>alert(1)</script>\n{PDB}",
        f"HEADER\n<script>alert(1)</script>\n{ATOM}",
        "HEADER    PEPTIDE\nEND\n",  # no atom
        "ATOM\n",
        ATOM.replace("-0.966", "alert("),
        PDB.replace("HEADER", "header"),
        PDB.replace("GLYXIN", "GLYXÍN"),
        PDB.encode("utf-16"),
        PDB.replace("GLYXIN", "\x00"),
        PDB.replace("GLYXIN", "\x1b[0m"),
        "data_1ABC\n_entry.id 1ABC\n",  # mmCIF
        "%PDF-1.7\n",
        SDF.replace("V2000", "V9000"),
        SDF.replace("M  END", ""),
        SDF.replace("  3  2  0", "  a  b  0"),
        SDF.replace("  3  2  0", "\n  3  2  0"),  # the counts are the fourth line
        "\n".join(SDF.splitlines()[:3]),
    ],
    ids=lambda t: repr(t)[:40],
)
def test_what_is_neither_is_refused(text):
    assert code_of(text) == "unsupported_type"


def test_one_megabyte_is_accepted_and_one_more_byte_refused():
    room = files.MAX_FILE_BYTES - len(PDB)
    assert files.MAX_FILE_BYTES == 1024 * 1024
    assert format_of((PDB + " " * room).encode()) == "pdb"
    assert code_of(PDB + " " * (room + 1)) == "too_large"
