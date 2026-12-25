#!/bin/sh
# A DB_PORT set in the environment wins over .env: otherwise a worker's `make backend-migrate`
# reaches the shared database.
set -eu
unset MAKEFLAGS MFLAGS MAKEOVERRIDES # the gate's own DB_PORT
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
cp "$(dirname "$0")/../Makefile" "$dir"
echo DB_PORT=5432 >"$dir/.env"
port() { (cd "$dir" && "$@" -pn lock-test 2>/dev/null | sed -n 's/^DB_PORT :\{0,1\}= //p'); }
[ "$(port env DB_PORT=5999 make)" = 5999 ] || { echo "env-port: .env won over the environment"; exit 1; }
[ "$(port env DB_PORT=5999 make DB_PORT=6000)" = 6000 ] || { echo "env-port: the command line lost"; exit 1; }
[ "$(port env -u DB_PORT make)" = 5432 ] || { echo "env-port: .env not read"; exit 1; }
echo "env-port: ok"
