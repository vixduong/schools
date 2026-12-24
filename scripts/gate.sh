#!/bin/sh
# gate.sh PORT [path...]: the whole `make check` on a clean copy of HEAD, with the working tree's
# version of the given paths laid over it (none: HEAD alone), on a database of its own on PORT
# (5441 to 5499, not one in use). For several agents at work at once: another's unfinished files
# and test database stay out of it. Removes what it made.
#   GATE_TARGETS="frontend-check smoke"  only these targets
#   TREE=<tree or commit>                in place of HEAD
#   gate.sh PORT -C <dir> path...        the paths from another directory
set -eu
[ $# -ge 1 ] || { sed -n '2,8s/^# \{0,1\}//p' "$0" >&2; exit 2; }
port=$1; shift
repo=$(cd "$(dirname "$0")/.." && pwd)
tmp=${TMPDIR:-/tmp}
dir=$(mktemp -d "${tmp%/}/schools-gate.XXXXXX")
export COMPOSE_PROJECT_NAME="gate$port" DB_PORT="$port"
slot=
cleanup() {
  [ -z "$slot" ] || rm -rf "$slot"
  (cd "$dir" && [ ! -f compose.override.yaml ] || docker compose down -v >/dev/null 2>&1) || true
  rm -rf "$dir"
}
trap cleanup EXIT
trap 'exit 130' INT TERM
# At most two gates on the machine at once: more only slows them all down.
while [ -z "$slot" ]; do
  for n in 1 2; do
    lock="/tmp/schools-gate-slot-$n"
    if mkdir "$lock" 2>/dev/null; then echo $$ >"$lock/pid"; slot=$lock; break; fi
    pid=$(cat "$lock/pid" 2>/dev/null || true)
    [ -z "$pid" ] || kill -0 "$pid" 2>/dev/null || rm -rf "$lock"
  done
  [ -n "$slot" ] || sleep 10
done
cd "$repo"
echo "gate on $(git rev-parse --short "${TREE:-HEAD}") + $*"
git archive "${TREE:-HEAD}" | tar -x -C "$dir"
[ $# -eq 0 ] || tar -cf - "$@" | tar -x -C "$dir"
cd "$dir"
# A throwaway database: durability only costs time.
cat >compose.override.yaml <<'YAML'
services:
  db:
    command: postgres -c fsync=off -c synchronous_commit=off -c full_page_writes=off
YAML
for target in ${GATE_TARGETS:-lock-test backend-check frontend-check smoke}; do
  # smoke has fixed ports and one compose project: one at a time
  if [ "$target" = smoke ]; then lock="sh scripts/with-lock.sh smoke"; else lock=; fi
  $lock make DB_PORT="$port" COMPOSE_PROJECT_NAME="gate$port" LOCK= "$target"
done
