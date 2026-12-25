"""What the root conftest does after each transactional test, in place of Django's flush."""

from django.db import connection
from django.test import TransactionTestCase

from testing import make_account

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
    make_account("after@example.com")  # and the database still works
