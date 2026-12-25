"""Measurement only, not in the repository: where a backend run's time goes, by test file."""
import atexit, collections, functools, json, os, time
T = collections.defaultdict(lambda: [0.0, 0])
cur = ["(session)"]
def add(label, dt):
    r = T[(cur[0], label)]; r[0] += dt; r[1] += 1
def wrap(obj, name, label):
    f = getattr(obj, name)
    @functools.wraps(f)
    def g(*a, **k):
        t = time.perf_counter()
        try: return f(*a, **k)
        finally: add(label, time.perf_counter() - t)
    setattr(obj, name, g)
def pytest_sessionstart(session):
    from django.contrib.auth.hashers import PBKDF2PasswordHasher
    from django.core.management.commands import flush, migrate
    from django.db.backends.base.base import BaseDatabaseWrapper
    from django.db.backends.base.creation import BaseDatabaseCreation
    from django.db.backends.postgresql.operations import DatabaseOperations
    from django.db.backends.utils import CursorWrapper
    from django.test import TransactionTestCase
    wrap(PBKDF2PasswordHasher, "encode", "hash")
    wrap(TransactionTestCase, "_fixture_teardown", "teardown")
    wrap(DatabaseOperations, "execute_sql_flush", "truncate")
    wrap(flush, "emit_post_migrate_signal", "post_migrate")
    wrap(migrate.Command, "handle", "migrate")
    wrap(BaseDatabaseCreation, "create_test_db", "create_db")
    wrap(BaseDatabaseWrapper, "connect", "connect")
    wrap(CursorWrapper, "_execute", "sql")
def pytest_runtest_logstart(nodeid, location):
    cur[0] = nodeid.split("::")[0]
def pytest_runtest_logreport(report):
    r = T[(report.nodeid.split("::")[0], "phase_" + report.when)]; r[0] += report.duration; r[1] += 1
def pytest_unconfigure(config):
    w = getattr(config, "workerinput", {}).get("workerid", "main")
    d = os.environ.get("SLOWSPY_DIR")
    if d and w != "main" or d and not config.pluginmanager.hasplugin("dsession"):
        os.makedirs(d, exist_ok=True)
        json.dump([[f, l, s, n] for (f, l), (s, n) in T.items()], open(f"{d}/{w}.json", "w"))
