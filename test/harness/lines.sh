#!/usr/bin/env bash
# Usage: test/harness/lines.sh [file…]   — code lines of the suite per layer against its budget, counted like
# tools/lines.sh: a scratch copy formatted by oxfmt (width 120), non-blank, non-comment lines. With files: their counts
# only. Exit 1 when the total is above 6,500. Regression and feature tests count apart: from a
# `// Regression and feature tests` comment to the file's end.
set -euo pipefail
here=$(cd "$(dirname "$0")/.." && pwd)
work=$(mktemp -d); trap 'rm -rf "$work"' EXIT
cp -r "$here" "$work/test" && rm -rf "$work/test/random/failures"
(cd "$work" && "$here/../node_modules/.bin/oxfmt" -c "$here/../.oxfmtrc.json" 'test/**/*.ts' >/dev/null)
part() { awk -v want="$1" 'FNR == 1 { apart = 0 } /^[[:space:]]*\/\/ Regression and feature tests/ { apart = 1 } (apart ? "apart" : "own") == want' "${@:2}"; }
count() { [ $# -eq 0 ] && { echo 0; return; }; cat "$@" | grep -vE '^[[:space:]]*($|//|--|\*|/\*)' | wc -l; }
counted() { [ $# -eq 1 ] && { echo 0; return; }; part "$@" | { grep -vE '^[[:space:]]*($|//|--|\*|/\*)' || true; } | wc -l; }
if [ $# -gt 0 ]; then for f in "$@"; do echo "$(count "$work/test/${f#*test/}") $f"; done; exit 0; fi
total=0 apart=0
for layer in dsl:786 model:680 invariants:132 random:330 chains:3495 unit:300 special:687 harness:90; do
  files=$(find "$work/test/${layer%%:*}" -name '*.ts' 2>/dev/null)
  n=$(counted own $files); total=$((total + n)) apart=$((apart + $(counted apart $files)))
  printf '%-11s %5d / %5d\n' "${layer%%:*}" "$n" "${layer##*:}"
done
printf '%-11s %5d / %5d\n' total "$total" 6500
printf '%s %d (counted apart)\n' 'regression and feature tests' "$apart"
[ "$total" -le 6500 ]
