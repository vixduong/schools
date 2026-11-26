#!/bin/sh
# Self-check for with-lock.sh: two callers run one after the other, a dead owner's lock is
# taken over, and the command's exit status passes through. Run by `make lock-test`.
set -u
dir=$(cd "$(dirname "$0")" && pwd)
name="selftest-$$"
lock="/tmp/schools-$name.lock"
export LOCK_POLL=0.2
log=$(mktemp)
trap 'rm -f "$log" "$lock"' EXIT
fail() { echo "FAIL: $1" >&2; exit 1; }

sh "$dir/with-lock.sh" "$name" sh -c 'echo a-start >>"$0"; sleep 1; echo a-end >>"$0"' "$log" &
i=0 # A holds the lock before B starts; bounded, so a broken lock fails instead of hanging
while [ ! -L "$lock" ]; do
	sleep 0.05
	i=$((i + 1))
	[ "$i" -lt 100 ] || fail "the first caller never took the lock"
done
sh "$dir/with-lock.sh" "$name" sh -c 'echo b-start >>"$0"; echo b-end >>"$0"' "$log" 2>/dev/null
wait
[ "$(tr '\n' ' ' <"$log")" = "a-start a-end b-start b-end " ] || fail "runs overlapped: $(tr '\n' ' ' <"$log")"
[ ! -L "$lock" ] || fail "lock left behind"

ln -s 999999 "$lock"
sh "$dir/with-lock.sh" "$name" true || fail "a dead owner's lock was not taken over"

sh "$dir/with-lock.sh" "$name" sh -c 'exit 7'
[ $? -eq 7 ] || fail "exit status lost"
[ ! -L "$lock" ] || fail "lock left behind"
echo "with-lock: ok"
