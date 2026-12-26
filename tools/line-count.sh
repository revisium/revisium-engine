#!/usr/bin/env bash
# Usage: line-count.sh   — report only, never a gate: the non-blank, non-comment lines of the TypeScript and SQL files
# of each area (the base, the plugins, the builder, the audit module, the suite, the benches, the tools), the total, and
# the suite's regression and feature tests counted apart (after the marker).
# Structure is checked by the lint limits and the module gate, not by line totals.
set -euo pipefail
cd "$(dirname "$0")/.."
total=0
for area in src/engine src/plugins src/schema src/audit src/index.ts test bench tools; do
  n=$(find "$area" -type f \( -name '*.ts' -o -name '*.sql' \) ! -path '*/random/failures/*' -print0 |
    xargs -0 cat | { grep -cvE '^[[:space:]]*($|//|--|\*|/\*)' || true; })
  total=$((total + n))
  printf '%-12s %6d\n' "$area" "$n"
done
printf '%-12s %6d\n' total "$total"
# The suite's regression and feature tests, after the marker in each test file (part of `test` above).
after=$(find test -type f -name '*.ts' ! -path '*/random/failures/*' -print0 |
  xargs -0 awk 'FNR == 1 { on = 0 } /Regression and feature tests \(counted apart\)/ { on = 1; next }
    on && !/^[[:space:]]*($|\/\/|\*|\/\*)/ { n++ } END { print n + 0 }' | awk '{ s += $1 } END { print s + 0 }')
printf '%-12s %6d\n' 'test, after' "$after"
