#!/bin/sh
# Self-check for with-lock.sh: two callers run one after the other, a stale lock file does not
# block, the command's exit status passes through, and TERM sent to the wrapper stops the command.
# Run by `make lock-test`.
set -u
dir=$(cd "$(dirname "$0")" && pwd)
name="selftest-$$"
lock="/tmp/schools-$name.lock"
export LOCK_POLL=0.2
log=$(mktemp)
pidfile=$(mktemp)
trap 'rm -f "$log" "$pidfile" "$lock"' EXIT
fail() { echo "FAIL: $1" >&2; exit 1; }
# until <what> <test command...>: poll up to 5s, so a broken lock fails instead of hanging.
until_true() {
	what=$1
	shift
	i=0
	until "$@"; do
		sleep 0.05
		i=$((i + 1))
		[ "$i" -lt 100 ] || fail "$what"
	done
}

sh "$dir/with-lock.sh" "$name" sh -c 'echo a-start >>"$0"; sleep 1; echo a-end >>"$0"' "$log" &
until_true "the first caller never started" grep -q a-start "$log"
sh "$dir/with-lock.sh" "$name" sh -c 'echo b-start >>"$0"; echo b-end >>"$0"' "$log" 2>/dev/null
wait
[ "$(tr '\n' ' ' <"$log")" = "a-start a-end b-start b-end " ] || fail "runs overlapped: $(tr '\n' ' ' <"$log")"

echo 999999 >"$lock" # left behind by a dead run: only a held lock blocks
sh "$dir/with-lock.sh" "$name" true || fail "a stale lock file blocked the run"

sh "$dir/with-lock.sh" "$name" sh -c 'exit 7'
[ $? -eq 7 ] || fail "exit status lost"

sh "$dir/with-lock.sh" "$name" sh -c 'echo $$ >"$0"; exec sleep 30' "$pidfile" &
wrapper=$!
until_true "the command never started" test -s "$pidfile"
kill -TERM "$wrapper"
until_true "TERM did not stop the command" sh -c '! kill -0 "$(cat "$0")" 2>/dev/null' "$pidfile"
wait "$wrapper" 2>/dev/null
echo "with-lock: ok"
