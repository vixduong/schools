#!/bin/sh
# Self-check for `make red`: the run sees the changed file, and the file comes back as it was, also
# when it was never committed, when OLD is not in it and when the run is stopped. Run by `make lock-test`.
set -u
cd "$(dirname "$0")/.." || exit 1
file=$(mktemp)
trap 'rm -f "$file" "$file.out"' EXIT
fail() { echo "FAIL: $1" >&2; exit 1; }
text='guard "on": 1 passed'
printf '%s\n' "$text" >"$file"
same() { [ "$(cat "$file")" = "$text" ]; }

out=$(make -s red FILE="$file" OLD='"on": 1 passed' NEW='"off": 1 failed' RUN='cat "$$FILE"' 2>&1)
[ "$out" = 'guard "off": 1 failed' ] || fail "the run did not see the change: $out"
same || fail "the file was not restored"

make -s red FILE="$file" OLD='not there' NEW='' RUN='echo 1 passed' >"$file.out" 2>&1 && fail "a missing OLD passed"
grep -q '1 passed' "$file.out" && fail "a missing OLD still ran the tests"
same || fail "a missing OLD changed the file"

make -s red FILE="$file" OLD=on NEW=off RUN='kill -TERM $$PPID; sleep 1' >/dev/null 2>&1
same || fail "a stopped run left the change in the file"
echo "red: ok"
