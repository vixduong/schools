#!/bin/sh
# ci-parts.sh lets a whole run through, and stops one with a part missing or a test run twice.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
printf 'check: one two\n' >"$work/Makefile"
whole() {
  rm -rf "$work/ran" && mkdir "$work/ran"
  for n in 1 2; do printf 'a\nb\nc\n' >"$work/ran/all-$n.ids"; done
  printf 'a\nc\n' >"$work/ran/ran-1.ids"
  printf 'b\n' >"$work/ran/ran-2.ids"
  echo one >"$work/ran/one.targets"
  echo two >"$work/ran/two.targets"
}
run() { (cd "$work" && sh "$here/ci-parts.sh" ran >/dev/null 2>&1); }
fail() { echo "ci-parts-test FAILED: $1" >&2; exit 1; }

whole && run || fail "a whole run is refused"
whole && rm "$work"/ran/*-2.ids && ! run || fail "a shard is missing"
whole && echo c >>"$work/ran/ran-2.ids" && ! run || fail "a test ran twice"
whole && echo d >>"$work/ran/all-2.ids" && ! run || fail "the shards collected different tests"
whole && rm "$work/ran/two.targets" && ! run || fail "a target is missing"
whole && rm "$work"/ran/*.ids && ! run || fail "no shard at all"
echo "ci-parts-test OK"
