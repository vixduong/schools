"""The function of a board's graph: text of a small grammar of our own, never JavaScript and never
JSXGraph's JessieCode. The browser has the same parser (docs/slices/4-slice-2.md); both are tested
against `tests/expression_cases.json`. Pure.

    sum      = product { ("+" | "-") product }
    product  = signed { ("*" | "/") signed }
    signed   = "-" signed | power
    power    = atom [ "^" signed ]
    atom     = number | "x" | slider | function "(" sum ")" | "(" sum ")"

`log` is of base 10, `ln` the natural one."""

import re

from .checks import InvalidDocument, check_string

FUNCTIONS = {"sin", "cos", "tan", "sqrt", "abs", "ln", "log", "exp"}
RESERVED = {"x", *FUNCTIONS}  # no element has one of these as its id
MAX_LENGTH = 200
MAX_DEPTH = 20  # a bracket, a minus sign and an exponent each go one deeper
# ASCII only: \d and \w would take other scripts' digits and letters.
TOKEN = re.compile(r" *(?:([0-9]+(?:\.[0-9]+)?)|([A-Za-z][A-Za-z0-9]*|[-+*/^()]))")

type Tree = float | str | tuple[str, *tuple[Tree, ...]]


class _Parser:
    def __init__(self, text: str, names: set[str]):
        self.names = names
        self.tokens: list[float | str] = []
        at, text = 0, text.rstrip(" ")
        while at < len(text):
            found = TOKEN.match(text, at)
            if not found:
                raise InvalidDocument("bad_expression")
            self.tokens.append(float(found[1]) if found[1] else found[2])
            at = found.end()
        self.tokens.reverse()  # the next one is the last

    def next_is(self, *symbols: str) -> bool:
        return bool(self.tokens) and self.tokens[-1] in symbols

    def expect(self, symbol: str) -> None:
        if not self.next_is(symbol):
            raise InvalidDocument("bad_expression")
        self.tokens.pop()

    def sum(self, depth: int) -> Tree:
        if depth > MAX_DEPTH:
            raise InvalidDocument("bad_expression")
        left = self.product(depth)
        while self.next_is("+", "-"):
            left = (self.tokens.pop(), left, self.product(depth))
        return left

    def product(self, depth: int) -> Tree:
        left = self.signed(depth)
        while self.next_is("*", "/"):
            left = (self.tokens.pop(), left, self.signed(depth))
        return left

    def signed(self, depth: int) -> Tree:
        if depth > MAX_DEPTH:
            raise InvalidDocument("bad_expression")
        if self.next_is("-"):
            return (self.tokens.pop(), self.signed(depth + 1))
        left = self.atom(depth)
        if self.next_is("^"):
            return (self.tokens.pop(), left, self.signed(depth + 1))
        return left

    def atom(self, depth: int) -> Tree:
        token = self.tokens.pop() if self.tokens else ""
        if isinstance(token, float) or token in self.names:
            return token
        if token in FUNCTIONS:
            self.expect("(")
        elif token != "(":
            raise InvalidDocument("bad_expression")
        inner = self.sum(depth + 1)
        self.expect(")")
        return inner if token == "(" else (token, inner)


def parse(text, sliders: set[str]) -> Tree:
    """What the text says, or `InvalidDocument`; `sliders` are the ids it may name beside `x`."""
    if len(check_string(text)) > MAX_LENGTH:
        raise InvalidDocument("bad_expression")
    parser = _Parser(text, {"x", *sliders})
    tree = parser.sum(0)
    if parser.tokens:
        raise InvalidDocument("bad_expression")
    return tree
