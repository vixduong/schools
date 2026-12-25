"""Formulas on the server, by the KaTeX of the screen run in Node (docs/slices/4-slice-4.md, "The
spike"). Its files are in `katex/`, copied from the package."""

import json
import shutil
import tempfile
from pathlib import Path
from typing import NamedTuple

from . import programs

KATEX = Path(__file__).parent / "katex"
MEMORY = "--max-old-space-size=512"  # MB


class Formula(NamedTuple):
    html: str
    # For Pandoc: \ce, \pu and \tag spelled out. None when it would leave out lines of an array.
    tex: str | None


def node() -> str | None:
    return shutil.which("node")


def read(formulas: list[tuple[str, bool]]) -> list[Formula | None]:
    """Each (LaTeX, whether it stands on a line of its own), read; None for one the screen would not
    show: its source is printed instead."""
    if not formulas:
        return []
    program = node()
    if program is None:
        raise programs.Failed("unavailable")
    folder = KATEX.resolve()
    command = [program, MEMORY, "--permission", f"--allow-fs-read={folder}"]
    with tempfile.TemporaryDirectory() as here:
        said = programs.run(
            [*command, str(folder / "formulas.cjs")], json.dumps(formulas).encode(), here
        )
    return [found and Formula(**found) for found in json.loads(said)]
