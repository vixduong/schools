"""What one transactional test leaves to the next: no rows (the root conftest's teardown, in place
of Django's flush) and no connection (testing.db_role)."""

import time

import pytest
from django.db import ProgrammingError, connection, transaction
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


def tear_down_to_no_space():
    """Autovacuum at work holds dead rows for a moment; the teardown after it frees their space."""
    for _ in range(20):
        TransactionTestCase()._fixture_teardown()
        if sizes() == {0}:
            return True
        time.sleep(0.1)
    return False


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

    # As new: in space that others freed, the next rows would come back in any order.
    assert tear_down_to_no_space()

    assert {table for table, count in rows().items() if count > 0} == KEPT | {"django_migrations"}
    assert content_types() == before  # kept, not made again
    make_account("after@example.com")  # and the database still works


def test_a_row_that_was_rolled_back_leaves_no_space_either(transactional_db):
    with pytest.raises(ZeroDivisionError), transaction.atomic():
        Account.objects.create(email="never@example.com", display_name="Never")
        assert sizes() != {0}
        raise ZeroDivisionError

    assert tear_down_to_no_space()


def ask(sql):
    with connection.cursor() as cursor:
        cursor.execute(sql)
        return cursor.fetchone()


def test_a_role_keeps_its_connection_within_a_test_and_not_beyond(as_app_role):
    app = ask("SELECT current_user, pg_backend_pid()")
    connection.cursor().execute("SET lock_timeout = '7s'")
    with owner_role():
        owner = ask("SELECT current_user, pg_backend_pid()")
        assert ask("SHOW lock_timeout") == ("0",)
        connection.cursor().execute("SET lock_timeout = '9s'")
    assert ask("SELECT current_user, pg_backend_pid()") == app
    with owner_role():
        assert ask("SELECT current_user, pg_backend_pid()") == owner != app

    TransactionTestCase()._fixture_teardown()

    assert ask("SHOW lock_timeout") == ("0",)
    with owner_role():
        assert ask("SHOW lock_timeout") == ("0",)


def test_a_role_switch_at_the_start_of_a_transaction_is_refused(as_app_role):
    """Else what the other role writes would stay when the block rolls back."""
    refused = (ProgrammingError, transaction.TransactionManagementError)
    with pytest.raises(refused), transaction.atomic(), owner_role():
        ask("SELECT 1")
    assert ask("SELECT 1") == (1,)


def test_a_connection_left_in_a_transaction_is_not_kept(as_app_role):
    before = ask("SELECT pg_backend_pid()")
    connection.connection.autocommit = False
    ask("SELECT 1")
    with owner_role():
        pass
    assert ask("SELECT pg_backend_pid()") != before
