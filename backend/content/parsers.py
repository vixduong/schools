import io

from rest_framework.exceptions import ParseError, ValidationError
from rest_framework.parsers import JSONParser

# Every document of a question at its limit (content, six options, a solution) is 800 kB.
MAX_BODY_BYTES = 1024 * 1024


class ContentJSONParser(JSONParser):
    """JSON that carries rich content: read up to a limit, and one nested deeper than Python
    follows is a bad request, not a server error."""

    def parse(self, stream, media_type=None, parser_context=None):
        body = stream.read(MAX_BODY_BYTES + 1)
        if len(body) > MAX_BODY_BYTES:
            raise ValidationError({"content": ["too_large"]})
        try:
            return super().parse(io.BytesIO(body), media_type, parser_context)
        except RecursionError as error:
            raise ParseError from error
