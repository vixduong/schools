#!/bin/sh
# ci-parts.sh DIR: the parts of a CI run were the whole of `make check`. DIR holds what each part
# left: all-N.ids (every backend test shard N collected), ran-N.ids (those it ran; both from
# backend/shard.py) and NAME.targets (the make targets that passed). Fails when a test is missing or
# ran twice, or a target of `check` is missing.
set -eu
want=$(sed -n 's/^check: //p' Makefile | tr ' ' '\n' | sort)
cd "$1"
cat ./*.targets | tr ' ' '\n' | sort -u >targets
echo "$want" | diff - targets || { echo "ci-parts: the targets above are not those of make check" >&2; exit 1; }
sort -u all-*.ids >all
sort ran-*.ids >ran # not -u: a test that ran twice must show
diff all ran || { echo "ci-parts: the tests above are missing (<) or ran twice (>)" >&2; exit 1; }
[ -s all ] || { echo "ci-parts: no tests" >&2; exit 1; }
echo "ci-parts: $(ls ran-*.ids | wc -l | tr -d ' ') shards ran each of the $(wc -l <all | tr -d ' ') backend tests once"
