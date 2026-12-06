#!/bin/sh
set -eu
base=${BASE_REF:-origin/develop}
command -v oasdiff >/dev/null || { echo 'Install oasdiff first.' >&2; exit 1; }
tempdir=$(mktemp -d)
trap 'rm -rf "$tempdir"' EXIT HUP INT TERM
previous="$tempdir/openapi.json"
git show "$base:src/config/openapi.json" > "$previous"
oasdiff breaking "$previous" src/config/openapi.json --fail-on ERR
