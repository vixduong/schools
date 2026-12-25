"""Asking for an export, following it and downloading it (docs/slices/4-slice-4.md, Part A): who
may, one build at a time, what a lost right, a dead worker and a week do. The files here are stubs;
`test_pdf.py` and `test_word.py` have the real ones."""

import json
import logging
import os
import tempfile
import time
from datetime import timedelta
from pathlib import Path

import pytest
from django.core.files.storage import FileSystemStorage
from django.core.management import CommandError, call_command
from django.utils import timezone
from django_tasks_db.models import DBTaskResult

from accounts.models import Membership
from audit.models import AuditEvent
from exports import programs, sources, tasks, word
from exports.models import Export
from grades.tests.conftest import behind, lock_wait, second_conn  # noqa: F401
from online_tests.models import KeyCorrection
from online_tests.tests.conftest import CHOICE, KINDS, add_item, as_if, item_of, step
from permissions.actor import Actor
from testing import B, owner_role

from .conftest import SECRET, body_of, end_teaching, work


@pytest.fixture(autouse=True)
def builders(monkeypatch):
    """What a builder is given is what is in the file."""
    made = {name: lambda paper, name=name: f"{name} {paper}".encode() for name in ("pdf", "docx")}
    monkeypatch.setattr(tasks, "BUILDERS", made)
    monkeypatch.setattr(word, "available", lambda: True)
    return made


@pytest.fixture
def get(call):
    return lambda who, pk, what="", **query: call(who, "get", f"exports/{pk}/{what}", **query)


@pytest.fixture
def ready(ask):
    """`ready("chem", "lesson", 1)`: the id of an export the worker has built."""

    def make(*asked, **fields):
        response = ask(*asked, **fields)
        assert response.status_code == 201, response.content
        work()
        return response.json()["id"]

    return make


def files(settings):
    root = Path(settings.MEDIA_ROOT)
    return [
        str(p.relative_to(root)) for p in root.rglob("*") if p.is_file() and "exports" in p.parts
    ]


def age(row, **by):
    """That export, so much older."""
    by = timedelta(**by)
    started = row.started_at and row.started_at - by
    as_if(row, asked_at=row.asked_at - by, started_at=started, expires_at=row.expires_at - by)


# --- asking and following -------------------------------------------------------------------------


def test_an_export_is_queued_built_and_downloaded(as_app_role, written, ask, get, settings):
    lesson = written(title="Axit và bazơ")
    asked = ask("chem", "lesson", lesson["id"])
    assert asked.status_code == 201, asked.content
    said = asked.json()
    assert {k: said[k] for k in ("kind", "format", "status", "error")} == {
        "kind": "lesson",
        "format": "pdf",
        "status": "queued",
        "error": "",
    }
    assert get("chem", said["id"], "file/").status_code == 404
    work()
    assert get("chem", said["id"]).json() == {**said, "status": "ready"}
    file = get("chem", said["id"], "file/")
    assert file.status_code == 200
    assert file["Content-Type"] == "application/pdf"
    assert file["Content-Disposition"] == f'attachment; filename="lesson-{lesson["id"]}-v1.pdf"'
    assert file["X-Content-Type-Options"] == "nosniff"
    assert file["Content-Security-Policy"] == "sandbox"
    assert file["Cache-Control"] == "no-store"
    assert "Axit làm quỳ tím hoá đỏ." in body_of(file).decode()
    assert len(files(settings)) == 1


def test_a_test_is_two_exports_of_two_names(ready, get, marked_test):
    for kind, name in (("test", "test-{}.docx"), ("test_with_answers", "test-{}-answers.docx")):
        file = get("chem", ready("chem", kind, marked_test.pk, "docx"), "file/")
        assert name.format(marked_test.pk) in file["Content-Disposition"]
        assert (SECRET in body_of(file).decode()) == (kind == "test_with_answers")


def test_the_same_again_is_the_one_in_progress(written, ask):
    lesson = written()["id"]
    first = ask("chem", "lesson", lesson)
    again = ask("chem", "lesson", lesson)
    assert (first.status_code, again.status_code) == (201, 200)
    assert again.json() == first.json()
    assert ask("chem", "lesson", lesson, "docx").json()["id"] != first.json()["id"]
    work()
    assert ask("chem", "lesson", lesson).status_code == 201


def test_the_worker_of_the_other_tasks_builds_none(written, ask, row):
    """A long build keeps no notice waiting."""
    export = ask("chem", "lesson", written()["id"]).json()["id"]
    call_command("db_worker", batch=True, reload=False, startup_delay=False, interval=0)
    assert row(export).status == "queued"


@pytest.fixture
def pressed_twice(
    as_app_role,
    world,
    ask,
    client_of,
    app_conn,
    lock_wait,  # noqa: F811
):
    """`pressed_twice(1, 2)`: the answer to asking for lesson 2 while the member's other request,
    for lesson 1, is not done."""

    def press(theirs, ours):
        client_of("chem")
        return behind(
            app_conn,
            lock_wait,
            world["school"],
            "SELECT id FROM accounts_membership WHERE id = %s FOR NO KEY UPDATE",
            [world["chem"].pk],
            lambda: ask("chem", "lesson", ours),
            then=(
                "INSERT INTO exports_export (school_id, kind, format, lesson_version_id,"
                " asked_by_id, status, error, file)"
                " SELECT school_id, 'lesson', 'pdf', id, made_by_id, 'queued', '', ''"
                " FROM lessons_lessonversion WHERE lesson_id = %s",
                [theirs],
            ),
        )

    return press


def test_two_presses_at_once_are_one_build(written, pressed_twice):
    lesson = written()["id"]
    response = pressed_twice(lesson, lesson)
    assert response.status_code == 200, response.content
    assert DBTaskResult.objects.count() == 0  # the other press queues its own


def test_a_member_has_three_in_progress(as_app_role, written, ask):
    lessons = [written(title=f"Bài {n}")["id"] for n in range(4)]
    for lesson in lessons[:3]:
        assert ask("chem", "lesson", lesson).status_code == 201
    refused = ask("chem", "lesson", lessons[3])
    assert (refused.status_code, refused.json()) == (409, {"status": ["too_many_exports"]})
    assert ask("chem", "lesson", lessons[0]).status_code == 200  # the one already on its way
    assert ask("board", "lesson", lessons[3]).status_code == 201
    work()
    assert ask("chem", "lesson", lessons[3]).status_code == 201


def test_two_presses_at_once_are_both_counted(written, ask, pressed_twice):
    first, second, theirs, ours = (written(title=f"Bài {n}")["id"] for n in range(4))
    for lesson in (first, second):
        assert ask("chem", "lesson", lesson).status_code == 201
    response = pressed_twice(theirs, ours)
    assert (response.status_code, response.json()) == (409, {"status": ["too_many_exports"]})


def test_what_a_dead_worker_left_is_not_counted(as_app_role, written, ask, row):
    lessons = [written(title=f"Bài {n}")["id"] for n in range(4)]
    exports = [row(ask("chem", "lesson", lesson).json()["id"]) for lesson in lessons[:3]]
    with owner_role():
        DBTaskResult.objects.all().delete()
        for export in exports:
            age(export, hours=3)
    assert ask("chem", "lesson", lessons[3]).status_code == 201


@pytest.mark.parametrize(
    ("fields", "wrong"),
    [
        ({"kind": "report"}, "kind"),
        ({"format": "odt"}, "format"),
        ({"id": "../1"}, "id"),
        ({"version": 0}, "version"),
    ],
)
def test_what_is_asked_is_checked(call, written, fields, wrong):
    sent = {"kind": "lesson", "format": "pdf", "id": written()["id"], **fields}
    response = call("chem", "post", "exports/", sent)
    assert response.status_code == 400 and list(response.json()) == [wrong]


def test_a_version_is_asked_for_by_its_number(written, saved, ask, row):
    lesson = written(title="Một")
    saved(lesson, title="Hai")
    of = {n: ask("chem", "lesson", lesson["id"], version=n) for n in (1, 2)}
    latest = ask("chem", "lesson", lesson["id"])
    assert row(of[1].json()["id"]).lesson_version_id != row(of[2].json()["id"]).lesson_version_id
    assert latest.json()["id"] == of[2].json()["id"]
    assert ask("chem", "lesson", lesson["id"], version=3).status_code == 404


def test_without_pandoc_there_is_no_word_file(monkeypatch, settings, written, ask):
    monkeypatch.undo()
    settings.PANDOC_PATH = ""
    lesson = written()["id"]
    response = ask("chem", "lesson", lesson, "docx")
    assert (response.status_code, response.json()) == (409, {"status": ["no_word_export"]})
    assert ask("chem", "lesson", lesson, "pdf").status_code == 201


# --- who may --------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("who", "code"),
    [("chem", 201), ("gl_science", 201), ("board", 201), ("chem2", 404), ("maths", 404)]
    + [("admin", 404), ("homeroom", 404), ("nobody", 404)],
)
def test_who_exports_a_lesson(written, ask, who, code):
    assert ask(who, "lesson", written()["id"]).status_code == code


def test_a_student_and_a_guardian_print_from_the_browser(pupils, written, publish, ask):
    lesson = written()
    assert publish(lesson).status_code == 200
    for who in ("student", "guardian"):
        assert ask(who, "lesson", lesson["id"]).status_code == 404


def test_a_colleague_exports_the_version_that_is_shared(call, written, saved, ask, row):
    lesson = written(title="Chung")
    call("chem", "post", f"lessons/{lesson['id']}/share/", {"version": 1})
    saved(lesson, title="Riêng")
    asked = ask("chem2", "lesson", lesson["id"])
    assert asked.status_code == 201
    assert row(asked.json()["id"]).lesson_version.number == 1
    assert ask("chem2", "lesson", lesson["id"], version=2).status_code == 404


@pytest.mark.parametrize("kind", ["test", "test_with_answers"])
@pytest.mark.parametrize(
    ("who", "code"),
    [("chem", 201), ("gl_science", 201), ("board", 201), ("maths", 404), ("student", 404)]
    + [("admin", 404), ("homeroom", 404)],
)
def test_who_exports_a_test(marked_test, ask, kind, who, code):
    assert ask(who, kind, marked_test.pk).status_code == code


@pytest.mark.parametrize("kind", ["test", "test_with_answers"])
def test_an_author_who_may_no_longer_read_the_answers_exports_neither(
    world, call, marked_test, ask, kind
):
    end_teaching(world)
    assert call("chem", "get", f"online-tests/tests/{marked_test.pk}/").status_code == 200
    assert ask("chem", kind, marked_test.pk).status_code == 404


def test_nobody_else_has_an_export(written, ready, get, call):
    export = ready("chem", "lesson", written()["id"])
    for who in ("board", "gl_science", "student"):
        assert get(who, export).status_code == 404
        assert get(who, export, "file/").status_code == 404
    assert call("chem", "get", f"exports/{export}/file/", host=B).status_code == 404


def test_another_schools_lesson_is_not_there(as_app_role, call, written):
    sent = {"kind": "lesson", "format": "pdf", "id": written()["id"]}
    assert call("chem", "post", "exports/", sent, host=B).status_code == 404


# --- a right or a source lost ---------------------------------------------------------------------


def test_the_file_goes_with_the_right_to_read_a_test(world, marked_test, ready, get):
    export = ready("chem", "test_with_answers", marked_test.pk)
    assert get("chem", export, "file/").status_code == 200
    end_teaching(world)
    assert get("chem", export).status_code == 404
    assert get("chem", export, "file/").status_code == 404


def test_the_file_goes_with_the_sharing(call, written, ready, get):
    lesson = written()["id"]
    call("chem", "post", f"lessons/{lesson}/share/", {"version": 1})
    export = ready("chem2", "lesson", lesson)
    assert get("chem2", export, "file/").status_code == 200
    call("chem", "post", f"lessons/{lesson}/unshare/")
    assert get("chem2", export).status_code == 404
    assert get("chem2", export, "file/").status_code == 404


@pytest.fixture
def leave(world, scope):
    """The end of the Membership of who asked."""

    def end():
        with scope():
            Membership.objects.filter(pk=world["chem"].pk).update(status="inactive")

    return end


def test_nothing_is_built_for_who_has_left(written, ask, row, leave, settings):
    asked = ask("chem", "lesson", written()["id"]).json()["id"]
    leave()
    work()
    assert (row(asked).status, row(asked).error) == ("failed", "source_not_found")
    assert files(settings) == []


def test_who_has_left_downloads_nothing(world, scope, written, ready, get, leave):
    export = ready("chem", "lesson", written()["id"])
    assert get("chem", export, "file/").status_code == 200
    leave()
    assert get("chem", export, "file/").status_code in (401, 403)
    with scope():  # and the export itself is theirs no more, whoever let them in
        me = Membership.objects.get(pk=world["chem"].pk)
        assert not sources.exports_of(Actor(me)).exists()


@pytest.fixture
def corrected(scope):
    """`corrected(test, by)`: a correction of its key, of now."""

    def correct(test, by):
        with scope():
            correction = KeyCorrection.objects.create(
                school=test.school,
                item=item_of(test, "single_choice"),
                answer={"option": CHOICE[1]},
                reason="Đáp án in sai",
                by=by,
            )
        as_if(correction, at=timezone.now())

    return correct


def test_answers_from_before_a_correction_are_no_longer_given(
    world, marked_test, ready, get, corrected
):
    alone, answers = (ready("chem", kind, marked_test.pk) for kind in ("test", "test_with_answers"))
    assert get("chem", answers, "file/").status_code == 200
    corrected(marked_test, world["chem"])
    refused = get("chem", answers, "file/")
    assert (refused.status_code, refused.json()) == (409, {"status": ["key_corrected"]})
    assert get("chem", alone, "file/").status_code == 200
    again = ready("chem", "test_with_answers", marked_test.pk)
    assert get("chem", again, "file/").status_code == 200


def test_a_file_from_before_the_correction_was_kept_goes_by_the_times(
    world, marked_test, ready, get, row, corrected
):
    """As a worker of before still builds them while this is deployed."""
    export = ready("chem", "test_with_answers", marked_test.pk)
    as_if(row(export), correction_read=None)
    assert get("chem", export, "file/").status_code == 200  # corrected before it was built
    corrected(marked_test, world["chem"])
    assert get("chem", export, "file/").status_code == 409


def test_the_migration_reverses_and_the_files_stay(schools, marked_test, ready, get, row):
    export = ready("chem", "test_with_answers", marked_test.pk)
    assert row(export).correction_read
    with owner_role():
        try:
            call_command("migrate", "exports", "0002", verbosity=0)
        finally:
            call_command("migrate", verbosity=0)
    assert row(export).correction_read is None
    assert get("chem", export, "file/").status_code == 200


@pytest.mark.parametrize("corrected_before", [True, False])
def test_answers_read_while_a_correction_was_being_saved_are_not_given(
    as_app_role,
    world,
    scope,
    marked_test,
    raw_test,
    raw_question,
    raw_version,
    app_conn,
    ready,
    get,
    corrected_before,
):
    """Its time is from before the build, which could not see it."""
    test = marked_test
    if not corrected_before:
        with scope():
            test = raw_test(items=0)
            question = raw_version(raw_question(), kind="single_choice", **KINDS["single_choice"])
            add_item(test, question)
            step(test, "published", world["chem"])
    with scope():
        item = item_of(test, "single_choice")
    app_conn.execute("BEGIN")
    app_conn.execute("SELECT set_config('app.school_id', %s, true)", [str(test.school_id)])
    app_conn.execute(
        "INSERT INTO online_tests_keycorrection (school_id, item_id, answer, reason, by_id)"
        " VALUES (%s, %s, %s, 'Đáp án in sai', %s)",
        [test.school_id, item.pk, json.dumps({"option": CHOICE[1]}), world["chem"].pk],
    )
    export = ready("chem", "test_with_answers", test.pk)
    assert get("chem", export, "file/").status_code == 200  # the correction is not there yet
    app_conn.execute("COMMIT")
    refused = get("chem", export, "file/")
    assert refused.status_code == 409
    assert refused.json() == {"status": ["key_corrected"]}
    again = ready("chem", "test_with_answers", test.pk)
    assert get("chem", again, "file/").status_code == 200


def test_nothing_is_built_once_the_right_is_lost(world, marked_test, ask, row, settings):
    asked = ask("chem", "test_with_answers", marked_test.pk).json()["id"]
    end_teaching(world)
    work()
    assert (row(asked).status, row(asked).error) == ("failed", "source_not_found")
    assert files(settings) == []


# --- failures -------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("error", "code"),
    [
        (programs.Failed("too_long"), "too_long"),
        (programs.Failed("too_large"), "too_large"),
        (ValueError("Bí mật của bài"), "failed"),
    ],
)
def test_a_failed_build_says_so_and_leaves_nothing(
    builders, written, ask, get, settings, caplog, error, code
):
    def fail(paper):
        raise error

    builders["pdf"] = fail
    caplog.set_level(logging.INFO)
    lesson = written()["id"]
    export = ask("chem", "lesson", lesson).json()["id"]
    work()
    said = get("chem", export).json()
    assert (said["status"], said["error"]) == ("failed", code)
    assert get("chem", export, "file/").status_code == 404
    assert files(settings) == []
    task = DBTaskResult.objects.get()
    assert "Bí mật" not in f"{caplog.text} {task.exception_class_path} {task.traceback}"
    assert ask("chem", "lesson", lesson).status_code == 201


def test_letters_that_are_not_printed_are_named(
    as_app_role, builders, scope, written, ask, get, caplog
):
    """To who asked, and to nobody else: the log and the audit log are no places for them."""

    def fail(paper):
        raise programs.Failed("letters_not_printed", "✅水")

    lesson = written()["id"]
    ready, builders["pdf"] = ask("chem", "lesson", lesson).json(), fail
    assert ready["letters"] == ""
    caplog.set_level(logging.INFO)
    work()
    said = get("chem", ready["id"]).json()
    assert said == {
        **ready,
        "status": "failed",
        "error": "letters_not_printed",
        "letters": "✅水",
    }
    with scope():
        events = AuditEvent.objects.filter(target_table="exports_export")
        told = f"{caplog.text} {[event.details for event in events]}"
    assert "letters_not_printed" in told and "水" not in told


def test_a_file_that_cannot_be_kept_is_a_failure(monkeypatch, written, ask, get):
    def full(*args, **kwargs):
        raise OSError("No space left on device")

    monkeypatch.setattr(FileSystemStorage, "_save", full)
    export = ask("chem", "lesson", written()["id"]).json()["id"]
    work()
    assert get("chem", export).json()["status"] == "failed"


# --- a worker that died ---------------------------------------------------------------------------


@pytest.fixture
def dead(monkeypatch, written, ask, row, builders):
    """The export a worker was at when it died, its file written, the end not said."""

    def die(paper):
        raise SystemExit

    lesson = written()["id"]
    export = ask("chem", "lesson", lesson).json()["id"]
    kept = builders["pdf"]
    builders["pdf"] = die
    with pytest.raises(SystemExit):
        tasks.build_export.func(school_id=row(export).school_id, export_id=export)
    builders["pdf"] = kept
    found = row(export)
    assert found.status == "building" and found.file.name
    found.file.storage.save(found.file.name, open(__file__, "rb"))
    found.lesson = lesson
    return found


def test_a_dead_build_does_not_stand_in_the_way(as_app_role, dead, ask, row):
    assert ask("chem", "lesson", dead.lesson).json()["id"] == dead.pk  # it may still be at work
    with owner_role():
        age(dead, minutes=16)
    again = ask("chem", "lesson", dead.lesson)
    assert again.status_code == 201 and again.json()["id"] != dead.pk
    assert (row(dead.pk).status, row(dead.pk).error) == ("failed", "interrupted")


def test_the_file_of_a_build_that_goes_on_is_not_given(dead, get, settings):
    assert len(files(settings)) == 1
    assert get("chem", dead.pk, "file/").status_code == 404


def test_the_command_ends_a_dead_build(as_app_role, dead, row):
    call_command("tend_exports")
    assert row(dead.pk).status == "building"
    with owner_role():
        age(dead, minutes=16)
    call_command("tend_exports")
    assert (row(dead.pk).status, row(dead.pk).error) == ("failed", "interrupted")


def test_the_command_ends_an_export_whose_task_is_gone(as_app_role, written, ask, row):
    """A worker died between taking the task and the export; one whose task still waits is only
    late."""
    export = row(ask("chem", "lesson", written()["id"]).json()["id"])
    with owner_role():
        age(export, hours=3)
    call_command("tend_exports")
    assert row(export.pk).status == "queued"
    DBTaskResult.objects.update(status="RUNNING")
    call_command("tend_exports")
    assert (row(export.pk).status, row(export.pk).error) == ("failed", "interrupted")


def test_the_command_deletes_what_dead_programs_left(db, monkeypatch, tmp_path):
    monkeypatch.setattr(tempfile, "tempdir", str(tmp_path))
    at_work = programs.folder()
    old = Path(tempfile.mkdtemp(prefix=programs.FOLDER))
    another = Path(tempfile.mkdtemp())
    for path in (old, another):
        (path / "formulas").write_text(SECRET)
        os.utime(path, (time.time() - 16 * 60,) * 2)
    call_command("tend_exports")
    assert not old.exists() and another.exists() and Path(at_work.name).exists()


def test_a_folder_that_cannot_be_deleted_is_said(db, monkeypatch, tmp_path):
    monkeypatch.setattr(tempfile, "tempdir", str(tmp_path))
    left = tmp_path / f"{programs.FOLDER}x"
    left.symlink_to("/etc")
    os.utime(left, (0, 0), follow_symlinks=False)
    with pytest.raises(CommandError):
        call_command("tend_exports")


def test_a_worker_that_was_only_slow_leaves_no_file(builders, written, ask, row, scope, settings):
    export = ask("chem", "lesson", written()["id"]).json()["id"]

    def slow(paper):
        with scope():
            Export.objects.filter(pk=export).update(status="failed", error="interrupted")
        return b"late"

    builders["pdf"] = slow
    work()
    assert row(export).status == "failed"
    assert files(settings) == []


def test_the_audit_log_names_who_asked(as_app_role, world, scope, ready, written):
    """Also for what the worker does: nobody is signed in there."""
    export = ready("chem", "lesson", written()["id"])
    with scope():
        events = AuditEvent.objects.filter(target_table="exports_export", target_id=export)
        said = events.order_by("pk").values_list("action", "actor", "actor_membership")
        assert list(said) == [
            (action, "member", world["chem"].pk) for action in ("insert", "update", "update")
        ]


def test_a_task_run_twice_builds_once(builders, written, ask, row):
    made = []
    builders["pdf"] = lambda paper: made.append(paper) or b"x"
    export = row(ask("chem", "lesson", written()["id"]).json()["id"])
    for _ in range(2):
        tasks.build_export.func(school_id=export.school_id, export_id=export.pk)
    assert len(made) == 1


# --- a week ---------------------------------------------------------------------------------------


def test_a_file_is_gone_after_a_week(as_app_role, written, ready, get, row, settings):
    export = row(ready("chem", "lesson", written()["id"]))
    call_command("tend_exports")
    assert get("chem", export.pk, "file/").status_code == 200
    with owner_role():
        age(export, days=7)
    assert get("chem", export.pk).status_code == 404  # also when the command does not run
    assert get("chem", export.pk, "file/").status_code == 404
    call_command("tend_exports")
    assert files(settings) == [] and row(export.pk).file.name == ""


def test_what_a_dead_worker_wrote_is_gone_after_a_week(as_app_role, dead, row, settings):
    assert len(files(settings)) == 1
    with owner_role():
        age(dead, days=7)
    call_command("tend_exports")
    assert files(settings) == [] and row(dead.pk).status == "failed"


def test_a_file_that_cannot_be_deleted_is_tried_again(
    monkeypatch, as_app_role, written, ready, row, settings
):
    export = row(ready("chem", "lesson", written()["id"]))
    with owner_role():
        age(export, days=7)

    def refuse(self, name):
        raise OSError("storage is away")

    with monkeypatch.context() as patched, pytest.raises(CommandError):
        patched.setattr(FileSystemStorage, "delete", refuse)
        call_command("tend_exports")
    assert row(export.pk).file.name
    call_command("tend_exports")
    assert files(settings) == [] and row(export.pk).file.name == ""
