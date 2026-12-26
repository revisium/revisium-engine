#!/usr/bin/env bash
# Usage: line-count.sh   — report only, never a gate: the non-blank, non-comment lines of the TypeScript and SQL files
# of each area (the base, the plugins, the builder, the audit module, the suite, the benches, the tools) and the total.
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
