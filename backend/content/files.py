"""An uploaded molecule: a PDB or an SDF file, kept as it was sent. It is text for 3Dmol.js to read,
served as a download and never as a page. Pure."""

import re

FORMATS = ["pdb", "sdf"]
MAX_FILE_BYTES = 1024 * 1024
TEXT = re.compile(rb"[\t\n\r -~]*")
# The records that the first lines of a PDB file are.
RECORDS = set(
    "HEADER OBSLTE TITLE SPLIT CAVEAT COMPND SOURCE KEYWDS EXPDTA NUMMDL MDLTYP AUTHOR REVDAT"
    " SPRSDE JRNL REMARK DBREF SEQRES MODRES HET HETNAM FORMUL HELIX SHEET SSBOND LINK CRYST1"
    " ORIGX1 SCALE1 MODEL ATOM HETATM ANISOU TER CONECT ENDMDL END".split()
)
FIRST_LINES = 3
ATOM = re.compile(r"(?:ATOM  |HETATM).{24}(?:[ 0-9.-]{8}){3}.*")
COUNTS = re.compile(r"[ 0-9]{6}.*V(?:2000|3000) *")


class RefusedFile(Exception):
    def __init__(self, code: str):
        super().__init__(code)
        self.code = code


def is_molfile(lines: list[str]) -> bool:
    """Three lines of heading, the counts, and an end."""
    return len(lines) > 4 and bool(COUNTS.fullmatch(lines[3])) and "M  END" in lines


def _is_pdb(lines: list[str]) -> bool:
    first = {line[:6].rstrip() for line in lines[:FIRST_LINES]}
    return first <= RECORDS and any(ATOM.fullmatch(line) for line in lines)


def format_of(data: bytes) -> str:
    """`pdb` or `sdf`, by what the text is and never by a name the client gives; `RefusedFile` for
    anything else."""
    if len(data) > MAX_FILE_BYTES:
        raise RefusedFile("too_large")
    if TEXT.fullmatch(data):
        lines = data.decode("ascii").splitlines()
        if is_molfile(lines):
            return "sdf"
        if _is_pdb(lines):
            return "pdb"
    raise RefusedFile("unsupported_type")
