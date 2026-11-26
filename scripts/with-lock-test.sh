#!/bin/sh
# Self-check for with-lock.sh: two callers run one after the other, a dead owner's lock is
# taken over, and the command's exit status passes through. Run by `make lock-test`.
set -u
dir=$(cd "$(dirname "$0")" && pwd)
name="selftest-$$"
export TMPDIR=${TMPDIR:-/tmp} LOCK_POLL=0.2
log=$(mktemp)
fail() { echo "FAIL: $1" >&2; exit 1; }

sh "$dir/with-lock.sh" "$name" sh -c 'echo a-start >>"$0"; sleep 1; echo a-end >>"$0"' "$log" &
sleep 0.3
sh "$dir/with-lock.sh" "$name" sh -c 'echo b-start >>"$0"; echo b-end >>"$0"' "$log" 2>/dev/null
wait
[ "$(tr '\n' ' ' <"$log")" = "a-start a-end b-start b-end " ] || fail "runs overlapped: $(tr '\n' ' ' <"$log")"

mkdir "$TMPDIR/schools-$name.lock"
echo 999999 >"$TMPDIR/schools-$name.lock/pid"
sh "$dir/with-lock.sh" "$name" true || fail "a dead owner's lock was not taken over"

sh "$dir/with-lock.sh" "$name" sh -c 'exit 7'
[ $? -eq 7 ] || fail "exit status lost"
[ ! -d "$TMPDIR/schools-$name.lock" ] || fail "lock left behind"
rm -f "$log"
echo "with-lock: ok"
