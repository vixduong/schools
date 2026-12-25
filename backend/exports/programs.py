"""The other programs of a build (Node, Pandoc, poppler, WeasyPrint in a process of its own), all
run here: no shell, limits on time, output and memory, an environment without our secrets, and a
folder of the caller's own as the place where they stand and call home."""

import os
import shutil
import signal
import subprocess
import sys
import tempfile
from contextlib import suppress
from pathlib import Path

LAUNCH = Path(__file__).parent / "launch.py"
TIME_LIMIT = 60  # seconds
CPU_LIMIT = 60  # holds also when nobody waits any more
MAX_OUTPUT = 100 * 1024 * 1024  # bytes of any one file, what is said on stdout among them
FOLDER = "school-export-"  # every temporary folder of a build begins so, for `tend_exports`


class Failed(Exception):
    """Why there is no file, as a code of ours: `too_long`, `too_large`, `unavailable` (a program
    or library is not installed), `letters_not_printed` with those `letters`, `failed`. Never what a
    program said: that may quote the source."""

    def __init__(self, code: str, letters: str = ""):
        super().__init__(code)
        self.letters = letters


def folder() -> tempfile.TemporaryDirectory:
    return tempfile.TemporaryDirectory(prefix=FOLDER)


def run(command: list[str], given: bytes, folder: str, memory: int = 0) -> bytes:
    """What the program answers to `given`, or `Failed`. `memory` in bytes, held on Linux only; 0
    for one that is told its limit in its own way."""
    program = shutil.which(command[0])
    if program is None:
        raise Failed("unavailable")
    if len(given) > MAX_OUTPUT:
        raise Failed("too_large")
    environment = {"HOME": folder, "TMPDIR": folder, "LANG": "C.UTF-8", "PATH": os.defpath}
    if libraries := os.environ.get("DYLD_FALLBACK_LIBRARY_PATH"):  # Pango on macOS (README.md)
        environment["DYLD_FALLBACK_LIBRARY_PATH"] = libraries
    limits = [str(limit) for limit in (CPU_LIMIT, MAX_OUTPUT, memory)]
    # Files and not pipes: the limit on a file's size then holds for what is said too.
    with tempfile.TemporaryFile() as asked, tempfile.TemporaryFile() as said:
        asked.write(given)
        asked.seek(0)
        process = subprocess.Popen(
            [sys.executable, "-I", "-S", str(LAUNCH), *limits, program, *command[1:]],
            stdin=asked,
            stdout=said,
            stderr=subprocess.DEVNULL,
            cwd=folder,
            env=environment,
            start_new_session=True,
        )
        try:
            code = process.wait(TIME_LIMIT)
        except subprocess.TimeoutExpired:
            raise Failed("too_long") from None
        finally:
            with suppress(ProcessLookupError, PermissionError):  # whatever it started, too
                os.killpg(process.pid, signal.SIGKILL)
            process.wait()
        if code:
            raise Failed("too_long" if code == -signal.SIGXCPU else "failed")
        said.seek(0)
        return said.read()
