"""One part of the backend tests, for CI (.github/workflows/check.yml): SHARD=2/3 runs every third
test, from the second. Writes to SHARD_DIR the ids it collected and the ids it ran, which
scripts/ci-parts.sh compares."""

import os
from pathlib import Path

import pytest

part, of = map(int, os.environ["SHARD"].split("/"))
ran = []


def _write(name, ids):
    folder = Path(os.environ["SHARD_DIR"])
    folder.mkdir(parents=True, exist_ok=True)
    (folder / f"{name}-{part}.ids").write_text("".join(f"{i}\n" for i in sorted(ids)))


@pytest.hookimpl(tryfirst=True)  # before -k and -m leave any out
def pytest_collection_modifyitems(config, items):
    ids = sorted(item.nodeid for item in items)
    if getattr(config, "workerinput", {"workerid": "gw0"})["workerid"] == "gw0":
        _write("all", ids)
    mine = set(ids[part - 1 :: of])
    items[:] = [item for item in items if item.nodeid in mine]


def pytest_runtest_logreport(report):
    if report.when == "setup":
        ran.append(report.nodeid)


def pytest_sessionfinish(session):
    if not hasattr(session.config, "workerinput"):  # the one that hears of every worker's tests
        _write("ran", ran)
