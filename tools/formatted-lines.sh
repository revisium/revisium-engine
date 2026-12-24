#!/usr/bin/env bash
# Usage: formatted-lines.sh <area-dir> [extra .ts file...]   — report only: the lines.sh count of <area-dir> (such as
# src/engine; and the extra files) after formatting a scratch copy with oxfmt (print width 120, single quotes). The
# sources are not changed.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
dir=${1:?area dir}; shift
work=$(mktemp -d); trap 'rm -rf "$work"' EXIT
cp -r "$dir" "$work/src"
for f in "$@"; do cp "$f" "$work/src/extra-$(basename "$f")"; done
echo '{ "printWidth": 120, "singleQuote": true }' > "$work/.oxfmtrc.json"
(cd "$work" && "$root/node_modules/.bin/oxfmt" -c .oxfmtrc.json src >/dev/null)
count() { find "$1" -type f \( -name '*.ts' -o -name '*.sql' -o -name '*.js' \) -print0 | xargs -0 cat | grep -vE '^[[:space:]]*($|//|--|\*|/\*)' | wc -l; }
echo "formatted(120)=$(count "$work/src")"
