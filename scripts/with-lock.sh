#!/bin/sh
# usage: with-lock.sh <name> <command...>
# Runs the command while holding a machine-wide lock, so a second caller waits instead of
# sharing a resource with the first (two pytest runs on one test database deadlock).
# A lock whose owner died is taken over. mkdir is the atomic step (macOS has no flock).
lock="${TMPDIR:-/tmp}/schools-$1.lock"
shift
while ! mkdir "$lock" 2>/dev/null; do
	pid=$(cat "$lock/pid" 2>/dev/null)
	if [ -n "$pid" ] && ! kill -0 "$pid" 2>/dev/null; then
		rm -rf "$lock"
		continue
	fi
	echo "waiting for another run to finish (pid ${pid:-unknown})..." >&2
	sleep "${LOCK_POLL:-3}"
done
echo $$ >"$lock/pid"
trap 'rm -rf "$lock"' EXIT
trap 'exit 143' INT TERM
"$@"
