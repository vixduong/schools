#!/bin/sh
# usage: with-lock.sh <name> <command...>
# Runs the command while holding a machine-wide lock, so a second caller waits instead of sharing
# a resource with the first: two pytest runs on one test database deadlock. The kernel owns the
# lock (flock on Linux, lockf on macOS) on file descriptor 9, so a dead owner frees it and nothing
# can steal it. INT and TERM go on to the command.
lock="/tmp/schools-$1.lock"
shift
exec 9>"$lock"
if command -v flock >/dev/null 2>&1; then
	flock 9
elif command -v lockf >/dev/null 2>&1; then
	lockf 9
else
	echo "with-lock: needs flock or lockf" >&2
	exit 1
fi
"$@" &
child=$!
trap 'kill -INT "$child" 2>/dev/null' INT
trap 'kill -TERM "$child" 2>/dev/null' TERM
wait "$child"
status=$?
while kill -0 "$child" 2>/dev/null; do # a trapped signal cut the wait short
	wait "$child"
	status=$?
done
exit "$status"
