import re

from rest_framework.exceptions import NotFound
from rest_framework.pagination import CursorPagination


class NewestFirst(CursorPagination):
    """Pages of rows ordered by a falling id; the view names `ordering` and `page_size`."""

    def decode_cursor(self, request):
        cursor = super().decode_cursor(request)
        # DRF puts the position into the filter as it was sent; an id has at most 19 digits.
        if cursor and cursor.position and not re.fullmatch("[0-9]{1,19}", cursor.position):
            raise NotFound(self.invalid_cursor_message)
        return cursor
