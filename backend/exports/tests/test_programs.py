"""Running another program: it ends, it cannot fill the disk or the memory, it is told nothing of
ours, and no shell reads what it is given."""

import os
import sys
import time
from pathlib import Path

import pytest

from exports import formulas, pdf, programs, word
from report_cards import pdf as card_pdf


@pytest.fixture
def run(tmp_path):
    def python(code, *args, given=b"", **options):
        command = [sys.executable, "-c", code, *args]
        return programs.run(command, given, str(tmp_path), **options)

    return python


def test_it_gives_what_the_program_wrote(run):
    code = "import sys; sys.stdout.buffer.write(sys.stdin.buffer.read()[::-1])"
    assert run(code, given="ngữ".encode()[::-1]) == "ngữ".encode()


def test_one_that_runs_on_is_stopped_with_what_it_started(monkeypatch, run, tmp_path):
    monkeypatch.setattr(programs, "TIME_LIMIT", 1)
    code = (
        "import subprocess, sys, time;"
        "subprocess.Popen([sys.executable, '-c',"
        ' \'import time; time.sleep(3); open("alive", "w")\']);'
        "time.sleep(60)"
    )
    started = time.monotonic()
    with pytest.raises(programs.Failed, match="too_long"):
        run(code)
    assert time.monotonic() - started < 3
    time.sleep(3)
    assert not (tmp_path / "alive").exists()


def test_a_busy_one_outlives_its_worker_by_no_more_than_its_time(monkeypatch, run):
    """The limit of the processor's time holds also when nobody is left to stop it."""
    monkeypatch.setattr(programs, "CPU_LIMIT", 1)
    started = time.monotonic()
    with pytest.raises(programs.Failed):
        run("while True: pass")
    assert time.monotonic() - started < 20


@pytest.mark.parametrize("into", ["sys.stdout.buffer", "open('big', 'wb')"])
def test_it_cannot_fill_the_disk(monkeypatch, run, tmp_path, into):
    monkeypatch.setattr(programs, "MAX_OUTPUT", 100_000)
    code = f"import sys; f = {into}\nwhile True: f.write(bytes(10_000)); f.flush()"
    with pytest.raises(programs.Failed):
        run(code)
    assert sum(p.stat().st_size for p in tmp_path.iterdir()) <= 100_000


def test_it_is_not_given_more_than_a_file_may_hold(monkeypatch, run):
    monkeypatch.setattr(programs, "MAX_OUTPUT", 1000)
    with pytest.raises(programs.Failed, match="too_large"):
        run("pass", given=bytes(1001))


@pytest.mark.skipif(sys.platform != "linux", reason="only Linux holds a process to its memory")
def test_it_cannot_fill_the_memory(run):
    with pytest.raises(programs.Failed):
        run("bytearray(400_000_000)", memory=200_000_000)
    run("bytearray(400_000_000)", memory=2_000_000_000)


def test_it_is_told_nothing_of_ours(monkeypatch, run, tmp_path):
    monkeypatch.setenv("DB_APP_PASSWORD", "secret")
    told = run("import os; print(dict(os.environ), os.getcwd())").decode()
    assert "secret" not in told and "DJANGO" not in told and "DB_" not in told
    assert os.path.realpath(tmp_path) in told


def test_no_shell_reads_the_arguments(run):
    hostile = "$(id); `id`; 'x' && id"
    assert run("import sys; print(sys.argv[1])", hostile).decode().strip() == hostile


def test_a_failure_is_a_code_and_says_nothing_of_the_program(run):
    with pytest.raises(programs.Failed) as failed:
        run("raise SystemExit('Bí mật')")
    assert str(failed.value) == "failed"


def test_a_missing_program_is_said(tmp_path):
    with pytest.raises(programs.Failed, match="unavailable"):
        programs.run(["/nowhere/pandoc"], b"", str(tmp_path))


@pytest.mark.parametrize(
    "build",
    [
        lambda: formulas.read([("x", False)]),
        lambda: pdf.render("x", {}),
        lambda: word.convert({}),
        lambda: word._as_pixels([word.Picture(b"", "image/svg+xml", 1, 1)]),
    ],
)
def test_every_folder_of_ours_is_known_by_its_name(monkeypatch, build):
    """So that `tend_exports` finds what a dead worker left."""
    stood = []

    def run(command, given, folder, memory=0):
        stood.append(Path(folder).name)
        raise programs.Failed("failed")

    monkeypatch.setattr(formulas, "node", lambda: "node")
    monkeypatch.setattr(card_pdf, "available", lambda: True)
    monkeypatch.setattr(word, "render", lambda page, files: b"")
    monkeypatch.setattr(programs, "run", run)
    with pytest.raises(programs.Failed):
        build()
    assert stood[0].startswith(programs.FOLDER)
