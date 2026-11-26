#!/bin/sh
# usage: with-lock.sh <name> <command...>
# Runs the command while holding a machine-wide lock (a symlink in /tmp whose target is the
# owner's pid), so a second caller waits instead of sharing a resource with the first: two pytest
# runs on one test database deadlock. `ln -s` is atomic and has no empty-owner state; a lock whose
# owner died is taken over. macOS has no flock.
# shortcut: two waiters taking over the same dead lock can both win, and a bare `kill -TERM` of
# this wrapper waits for the command; fine for one developer's machine, move to flock on CI hosts.
lock="/tmp/schools-$1.lock"
shift
while ! ln -s "$$" "$lock" 2>/dev/null; do
	pid=$(readlink "$lock" 2>/dev/null)
	[ -n "$pid" ] || { echo "cannot take $lock" >&2; exit 1; }
	if ! kill -0 "$pid" 2>/dev/null; then
		rm -f "$lock"
		continue
	fi
	echo "waiting for another run to finish (pid $pid)..." >&2
	sleep "${LOCK_POLL:-3}"
done
trap 'rm -f "$lock"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
"$@"
