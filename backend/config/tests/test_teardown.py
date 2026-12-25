"""What one transactional test leaves to the next: no rows (the root conftest's teardown, in place
of Django's flush) and no connection (testing.db_role)."""

import pytest
from django.db import connection, transaction
from django.test import TransactionTestCase

from accounts.models import Account
from testing import make_account, owner_role

KEPT = {"django_content_type", "auth_permission"}


def rows():
    """Every table and how many rows it holds, row-level security or not."""
    with connection.cursor() as cursor:
        cursor.execute("ANALYZE")  # sees every row: the tests have no superuser to count them
        cursor.execute(
            "SELECT relname, reltuples::int FROM pg_class"
            " WHERE relkind = 'r' AND relnamespace = 'public'::regnamespace"
        )
        return dict(cursor.fetchall())


def sizes():
    """The sizes of the emptied tables."""
    with connection.cursor() as cursor:
        cursor.execute(
            "SELECT DISTINCT pg_relation_size(oid) FROM pg_class WHERE relkind = 'r'"
            " AND relnamespace = 'public'::regnamespace AND relname <> ALL (%s)",
            [[*KEPT, "django_migrations"]],
        )
        return {size for (size,) in cursor.fetchall()}


def content_types():
    with connection.cursor() as cursor:
        cursor.execute("SELECT id, app_label, model FROM django_content_type ORDER BY id")
        return cursor.fetchall()


def test_every_table_is_emptied_but_what_migrate_makes_from_the_models(schools, admin_a):
    filled = {table for table, count in rows().items() if count > 0}
    assert {"tenancy_school", "accounts_membership", "audit_auditevent"} <= filled
    before = content_types()

    TransactionTestCase()._fixture_teardown()

    assert {table for table, count in rows().items() if count > 0} == KEPT | {"django_migrations"}
    assert content_types() == before  # kept, not made again
    assert sizes() == {0}  # as new: rows in space freed by others would come back in any order
    make_account("after@example.com")  # and the database still works


def test_a_row_that_was_rolled_back_leaves_no_space_either(transactional_db):
    with pytest.raises(ZeroDivisionError), transaction.atomic():
        Account.objects.create(email="never@example.com", display_name="Never")
        assert sizes() != {0}
        raise ZeroDivisionError

    TransactionTestCase()._fixture_teardown()

    assert sizes() == {0}


def ask(sql):
    with connection.cursor() as cursor:
        cursor.execute(sql)
        return cursor.fetchone()


@pytest.mark.parametrize("time", ["first", "second"])
def test_a_role_keeps_its_connection_within_a_test_and_not_beyond(time, as_app_role):
    app = ask("SELECT current_user, pg_backend_pid()")
    assert ask("SHOW lock_timeout") == ("0",)  # what the first time set is gone the second
    connection.cursor().execute("SET lock_timeout = '7s'")
    with owner_role():
        owner = ask("SELECT current_user, pg_backend_pid()")
        assert ask("SHOW lock_timeout") == ("0",)
        connection.cursor().execute("SET lock_timeout = '9s'")
    assert ask("SELECT current_user, pg_backend_pid()") == app
    with owner_role():
        assert ask("SELECT current_user, pg_backend_pid()") == owner != app


def test_a_connection_left_in_a_transaction_is_not_kept(as_app_role):
    before = ask("SELECT pg_backend_pid()")
    connection.connection.autocommit = False
    ask("SELECT 1")
    with owner_role():
        pass
    assert ask("SELECT pg_backend_pid()") != before
