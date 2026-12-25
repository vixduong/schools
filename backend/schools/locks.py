"""The first rows of the lock order (CODING_STANDARDS.md, "Invariants"), for a write whose triggers
and foreign keys would take them after an enrollment."""

from .models import SchoolYear, Student


def hold_year(pk):
    """Closing the year waits: it takes the year FOR UPDATE, then its enrollments."""
    list(SchoolYear.objects.raw("SELECT * FROM schools_schoolyear WHERE id = %s FOR SHARE", [pk]))


def hold_students(pks):
    """In the order of their ids, as the student import takes them, which waits; a leave does not:
    it takes its student FOR NO KEY UPDATE."""
    rows = "SELECT * FROM schools_student WHERE id = ANY(%s) ORDER BY id FOR KEY SHARE"
    list(Student.objects.raw(rows, [list(pks)]))
