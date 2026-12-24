#!/usr/bin/env bash
# Usage: lines.sh [area...]   — counts non-blank, non-comment lines of each area (default: every area in budgets.json,
# such as src/engine or src/plugins/links) after formatting (a scratch copy run through oxfmt with the engine's config:
# width 120, single quotes) against its budget in budgets.json. The sources are not changed, so the count is the same
# whether or not they are formatted. Exit 1 when an area is over its budget.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
cd "$root"
if [ $# -eq 0 ]; then
  mapfile -t areas < <(node -e 'for (const a of Object.keys(require("./budgets.json"))) console.log(a)')
else
  areas=("$@")
fi
over=0
for dir in "${areas[@]}"; do
  dir=${dir%/}
  budget=$(node -e 'const b = require("./budgets.json")[process.argv[1]]; if (b === undefined) process.exit(1); console.log(b)' "$dir") ||
    { echo "$dir: no budget in budgets.json"; exit 1; }
  work=$(mktemp -d)
  cp -r "$dir" "$work/src"
  (cd "$work" && "$root/node_modules/.bin/oxfmt" -c "$root/.oxfmtrc.json" 'src/**/*.ts' >/dev/null)
  lines=$(find "$work/src" -type f \( -name '*.ts' -o -name '*.sql' -o -name '*.js' \) -print0 \
    | xargs -0 cat | grep -vE '^[[:space:]]*($|//|--|\*|/\*)' | wc -l)
  rm -rf "$work"
  echo "$dir lines=$lines budget=$budget"
  [ "$lines" -le "$budget" ] || { echo "$dir: OVER BUDGET"; over=1; }
done
exit "$over"
